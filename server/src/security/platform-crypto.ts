import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { uiText } from '../languages.js';
import type { CredentialEncryption } from '../shared/account.js';
import { runCredentialTool } from './system-tools.js';
import { createWindowsDpapiEncryption } from './dpapi.js';

const execFileAsync = promisify(execFile);

const MAC_KEYCHAIN_SERVICE = 'com.studybook.masterkey';
const MAC_KEYCHAIN_ACCOUNT = 'default';
const MAC_KEYCHAIN_LABEL = 'StudyBookMasterKey';
const CIPHER_VERSION = 0x01;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const MASTER_KEY_BYTES = 32;
const HEX_KEY_RE = /^[0-9a-f]{64}$/i;

export interface MacKeychainStore {
  isSupported(): Promise<boolean>;
  getMasterKeyHex(): Promise<string | null>;
  // Create only. A duplicate must fail, never replace another instance's key.
  setMasterKeyHex(hexKey: string): Promise<void>;
}

/**
 * Pure AES-256-GCM envelope encryption using a 32-byte master key.
 * Wire layout: [0x01 version][12-byte IV][16-byte GCM auth tag][ciphertext]
 * Version byte is bound as AAD so tampering with header bytes fails verification.
 */
export function encryptAesGcm(key: Buffer, plaintext: string): Uint8Array {
  if (key.byteLength !== MASTER_KEY_BYTES) {
    throw new Error(uiText('AES-256 主密钥长度无效。', 'Invalid AES-256 master key length.'));
  }
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new Error(uiText('凭据为空，无法加密。', 'Cannot encrypt empty credentials.'));
  }
  const iv = randomBytes(IV_BYTES);
  const versionByte = Buffer.from([CIPHER_VERSION]);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(versionByte);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const out = Buffer.concat([versionByte, iv, authTag, encrypted]);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

export function decryptAesGcm(key: Buffer, ciphertext: Uint8Array): string {
  if (key.byteLength !== MASTER_KEY_BYTES) {
    throw new Error(uiText('AES-256 主密钥长度无效。', 'Invalid AES-256 master key length.'));
  }
  if (!(ciphertext instanceof Uint8Array) || ciphertext.byteLength <= 1 + IV_BYTES + AUTH_TAG_BYTES) {
    throw new Error(uiText('加密凭据无效或不完整。', 'The encrypted credentials are invalid or incomplete.'));
  }
  if (ciphertext[0] !== CIPHER_VERSION) {
    throw new Error(uiText(`不支持此加密凭据版本（${ciphertext[0]}）。`,
      `Unsupported encrypted credential version (${ciphertext[0]}).`));
  }
  const versionByte = Buffer.from([ciphertext[0]]);
  const iv = Buffer.from(ciphertext.subarray(1, 1 + IV_BYTES));
  const authTag = Buffer.from(ciphertext.subarray(1 + IV_BYTES, 1 + IV_BYTES + AUTH_TAG_BYTES));
  const body = Buffer.from(ciphertext.subarray(1 + IV_BYTES + AUTH_TAG_BYTES));

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(versionByte);
  decipher.setAuthTag(authTag);
  const plain = Buffer.concat([decipher.update(body), decipher.final()]);
  return plain.toString('utf8');
}

function createNativeMacKeychainStore(): MacKeychainStore {
  return {
    async isSupported(): Promise<boolean> {
      if (process.platform !== 'darwin') return false;
      try {
        await execFileAsync('/usr/bin/security', ['default-keychain'], { timeout: 5_000 });
        return true;
      } catch {
        return false;
      }
    },

    async getMasterKeyHex(): Promise<string | null> {
      if (process.platform !== 'darwin') {
        throw new Error(uiText('macOS Keychain 仅限 macOS 使用。', 'macOS Keychain is only available on macOS.'));
      }
      try {
        const { stdout } = await execFileAsync(
          '/usr/bin/security',
          ['find-generic-password', '-a', MAC_KEYCHAIN_ACCOUNT, '-s', MAC_KEYCHAIN_SERVICE, '-w'],
          { timeout: 10_000 },
        );
        return stdout.trim();
      } catch (error) {
        // errSecItemNotFound. A locked or denied keychain isn't an empty one.
        if ((error as { code?: number }).code === 44) return null;
        throw new Error(uiText('无法读取 macOS Keychain 中的密钥。请检查钥匙串访问权限。', 'Cannot read the key from macOS Keychain. Check your keychain permissions.'));
      }
    },

    async setMasterKeyHex(hexKey: string): Promise<void> {
      if (process.platform !== 'darwin') {
        throw new Error(uiText('macOS Keychain 仅限 macOS 使用。', 'macOS Keychain is only available on macOS.'));
      }
      if (!HEX_KEY_RE.test(hexKey)) {
        throw new Error(uiText('主密钥格式无效。', 'Invalid master key format.'));
      }
      // Pass secret via `security -i` stdin so the master key never appears in process argv / `ps`.
      const commandLine = `add-generic-password -a ${MAC_KEYCHAIN_ACCOUNT} -s ${MAC_KEYCHAIN_SERVICE} -l ${MAC_KEYCHAIN_LABEL} -w ${hexKey}\n`;
      await runCredentialTool('/usr/bin/security', ['-i'], commandLine, 10_000, 'macOS Keychain');
      // Read back to verify persistence (`security -i` may return exit 0 even if an interactive line failed)
      const persisted = await this.getMasterKeyHex();
      if (persisted?.toLowerCase() !== hexKey.toLowerCase()) {
        throw new Error(uiText('无法确认主密钥已保存到 macOS Keychain。', 'Cannot verify that macOS Keychain saved the master key.'));
      }
    },
  };
}

/**
 * OS-backed macOS Login Keychain + AES-256-GCM CredentialEncryption provider.
 * A random 256-bit master key is stored in the current user's macOS Login Keychain
 * (written via `/usr/bin/security -i` stdin so the key never enters CLI argv),
 * and credentials are encrypted locally with authenticated AES-256-GCM.
 */
export function createMacKeychainEncryption(store: MacKeychainStore = createNativeMacKeychainStore()): CredentialEncryption {
  let availabilityCheck: Promise<boolean> | undefined;
  let cachedMasterKey: Buffer | undefined;
  let pendingKeyLoad: Promise<Buffer> | undefined;

  const loadMasterKey = async (createIfMissing: boolean): Promise<Buffer> => {
    if (cachedMasterKey) return cachedMasterKey;
    if (pendingKeyLoad) {
      try {
        return await pendingKeyLoad;
      } catch (err) {
        if (!createIfMissing) throw err;
      }
    }

    const loadTask = (async () => {
      let hex = await store.getMasterKeyHex();
      if (hex === null) {
        if (!createIfMissing) throw new Error(uiText('macOS Keychain 中未找到主密钥。', 'Master key not found in macOS Keychain.'));
        const candidate = randomBytes(MASTER_KEY_BYTES).toString('hex');
        try {
          await store.setMasterKeyHex(candidate);
          hex = candidate;
        } catch {
          // Another process can win after our first read. Only the persistent
          // key can be used, including when security -i reports a duplicate.
          hex = await store.getMasterKeyHex();
          if (hex === null) throw new Error(uiText('无法在 macOS Keychain 中保存密钥。请检查钥匙串访问权限。', 'Cannot save the key in macOS Keychain. Check your keychain permissions.'));
        }
      }
      if (!HEX_KEY_RE.test(hex)) throw new Error(uiText('macOS Keychain 中的主密钥已损坏。', 'The master key in macOS Keychain is damaged.'));
      cachedMasterKey = Buffer.from(hex, 'hex');
      return cachedMasterKey;
    })();

    pendingKeyLoad = loadTask;
    try {
      return await loadTask;
    } finally {
      pendingKeyLoad = undefined;
    }
  };

  return {
    id: 'macos-keychain-aes256gcm-v1',
    async isAvailable(): Promise<boolean> {
      availabilityCheck ??= store.isSupported().catch(() => {
        availabilityCheck = undefined;
        return false;
      });
      return availabilityCheck;
    },
    async encrypt(plaintext: string): Promise<Uint8Array> {
      const key = await loadMasterKey(true);
      return encryptAesGcm(key, plaintext);
    },
    async decrypt(ciphertext: Uint8Array): Promise<string> {
      const key = await loadMasterKey(false);
      return decryptAesGcm(key, ciphertext);
    },
  };
}

export const UNSUPPORTED_CREDENTIALS = 'unsupported';
export const CREDENTIAL_SUPPORT_MESSAGE =
  '当前系统暂不支持安全保存密钥。此功能仅支持 Windows 和 macOS。可以继续阅读或使用无需密钥的本机 Ollama。';

export function credentialSupportMessage() {
  return uiText(CREDENTIAL_SUPPORT_MESSAGE,
    'Secure credential storage is available only on Windows and macOS. You can still read or use local Ollama without an API key.');
}

export function createPlatformCredentialEncryption(): CredentialEncryption {
  if (process.platform === 'darwin') return createMacKeychainEncryption();
  if (process.platform === 'win32') return createWindowsDpapiEncryption();
  const unavailable = async (): Promise<never> => { throw new Error(credentialSupportMessage()); };
  return { id: UNSUPPORTED_CREDENTIALS, isAvailable: () => false, encrypt: unavailable, decrypt: unavailable };
}
