import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { accountModule } from '../src/ai/account.js';
import { createWindowsDpapiEncryption } from '../src/security/dpapi.js';
import {
  createMacKeychainEncryption,
  decryptAesGcm,
  encryptAesGcm,
  type MacKeychainStore,
} from '../src/security/platform-crypto.js';
import { SettingsStore } from '../src/storage/settings-store.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

// Concurrent Windows tests can spend over five seconds starting the OS credential helper.
const nativeCredentialTimeout = 20_000;

describe.runIf(process.platform === 'win32')('Windows DPAPI credential encryption & SettingsStore', () => {
  it('encrypts and decrypts UTF-8 payloads with real Windows DPAPI and rejects corrupted ciphertext', async () => {
    const dpapi = createWindowsDpapiEncryption();
    expect(await dpapi.isAvailable()).toBe(true);

    const payload = JSON.stringify({ secret: 'sk-test-1234567890-中文秘密', ts: Date.now() });
    const ciphertext = await dpapi.encrypt(payload);
    expect(ciphertext).toBeInstanceOf(Uint8Array);
    expect(ciphertext.byteLength).toBeGreaterThan(20);
    expect(Buffer.from(ciphertext).toString('utf8')).not.toContain('sk-test-1234567890');

    const decrypted = await createWindowsDpapiEncryption().decrypt(ciphertext);
    expect(decrypted).toBe(payload);

    // Flip bytes to verify tampered ciphertext fails cleanly
    const tampered = new Uint8Array(ciphertext);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1]! ^ 0xff) & 0xff;
    await expect(dpapi.decrypt(tampered)).rejects.toThrow();
  }, nativeCredentialTimeout);

  it.runIf(Boolean(accountModule))('integrates with @siwc/local ConnectionStore and preserves damaged credential files', async () => {
    const dir = await makeTempDir('study-book-siwc-');
    const dpapi = createWindowsDpapiEncryption();
    const chatgpt = accountModule!.createChatGPT({
      appName: 'Study Book',
      appId: 'study-book',
      redirectPort: 0,
      storageDir: dir,
      credentialEncryption: dpapi,
    });

    const initial = await chatgpt.getSession();
    expect(initial.status).toBe('disconnected');
    expect(initial.sharing).toBe(false);
    expect(await chatgpt.listProfiles()).toEqual([]);

    // Simulate a damaged v3 ciphertext file; SDK must report error AND preserve the file
    const damagedFile = join(dir, 'chatgpt-auth.json');
    const damagedBody = JSON.stringify({
      version: 3,
      provider: dpapi.id,
      ciphertext: Buffer.from('not-valid-dpapi-bytes').toString('base64'),
    });
    await writeFile(damagedFile, damagedBody, 'utf8');

    const failedSession = await chatgpt.getSession();
    expect(failedSession.status).toBe('reauth_required');
    expect(failedSession.error?.code).toBe('storage_decryption_failed');
    expect(await readFile(damagedFile, 'utf8')).toBe(damagedBody);
  }, nativeCredentialTimeout);

  it('encrypts API Key on disk, never leaks plaintext, and binds key strictly to baseUrl', async () => {
    const dir = await makeTempDir('study-book-settings-');
    const dpapi = createWindowsDpapiEncryption();
    const store = new SettingsStore(dir, dpapi);

    const saved = await store.saveApiKeyConfig({
      baseUrl: 'https://api.deepseek.com/v1/',
      model: 'deepseek-chat',
      apiKey: 'sk-super-secret-deepseek-9988',
    });

    expect(saved.configured).toBe(true);
    expect(saved.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(saved.boundBaseUrl).toBe('https://api.deepseek.com/v1');
    expect(saved.keyMatchesBaseUrl).toBe(true);
    expect(saved.keyHint).toBe('sk-s…9988');
    expect(JSON.stringify(saved)).not.toContain('sk-super-secret-deepseek-9988');

    // Disk file must not contain plaintext key
    const rawDisk = await readFile(join(dir, 'api-key.enc.json'), 'utf8');
    expect(rawDisk).not.toContain('sk-super-secret-deepseek-9988');

    // Updating only the model on the same baseUrl succeeds
    const updatedModel = await store.saveApiKeyConfig({
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-reasoner',
    });
    expect(updatedModel.model).toBe('deepseek-reasoner');
    expect(updatedModel.keyMatchesBaseUrl).toBe(true);

    // Changing baseUrl without supplying a new key MUST fail (no silent key leak to new endpoint)
    await expect(
      store.saveApiKeyConfig({
        baseUrl: 'https://evil.example.com/v1',
        model: 'gpt-4o-mini',
      }),
    ).rejects.toThrow(/重新输入/);

    // Directly resolving credentials with an overridden different baseUrl MUST also fail
    await expect(
      store.resolveApiKeyCredentials({
        baseUrl: 'https://other.example.com/v1',
      }),
    ).rejects.toThrow(/不一致/);

    // Resolving with the exact bound baseUrl returns the decrypted key
    const resolved = await store.resolveApiKeyCredentials();
    expect(resolved.apiKey).toBe('sk-super-secret-deepseek-9988');
    expect(resolved.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(resolved.model).toBe('deepseek-reasoner');
  }, nativeCredentialTimeout);
});

describe('macOS Keychain credential encryption & SettingsStore', () => {
  it.runIf(process.platform === 'darwin')('detects the native Keychain without reading personal keys', async () => {
    expect(await createMacKeychainEncryption().isAvailable()).toBe(true);
  });

  it('supports macOS Keychain AES-256-GCM encryption: generates/caches master key, rejects tampering/wrong key, and works with SettingsStore', async () => {
    let storedHex: string | null = null;
    let getCalls = 0;
    let setCalls = 0;
    const fakeKeychain: MacKeychainStore = {
      async isSupported() {
        return true;
      },
      async getMasterKeyHex() {
        getCalls += 1;
        return storedHex;
      },
      async setMasterKeyHex(hex) {
        setCalls += 1;
        storedHex = hex;
      },
    };

    const macEnc = createMacKeychainEncryption(fakeKeychain);
    expect(macEnc.id).toBe('macos-keychain-aes256gcm-v1');
    expect(await macEnc.isAvailable()).toBe(true);

    const secret = JSON.stringify({ apiKey: 'sk-mac-secret-中文测试-42', boundBaseUrl: 'https://api.openai.com/v1' });
    const c1 = await macEnc.encrypt(secret);
    const c2 = await macEnc.encrypt(secret);

    // Master key created once and cached across subsequent operations
    expect(setCalls).toBe(1);
    expect(getCalls).toBe(1);
    expect(storedHex).toMatch(/^[0-9a-f]{64}$/i);
    // Fresh 12-byte IV guarantees distinct ciphertexts for the same plaintext
    expect(Buffer.from(c1).equals(Buffer.from(c2))).toBe(false);
    expect(Buffer.from(c1).toString('utf8')).not.toContain('sk-mac-secret');
    expect(await macEnc.decrypt(c1)).toBe(secret);
    expect(await macEnc.decrypt(c2)).toBe(secret);

    // Simulating a fresh process restart reading the same Keychain master key
    const macEncAfterRestart = createMacKeychainEncryption(fakeKeychain);
    expect(await macEncAfterRestart.decrypt(c1)).toBe(secret);

    // Tampered ciphertext body or version header MUST fail GCM auth verification
    const tamperedBody = new Uint8Array(c1);
    tamperedBody[tamperedBody.length - 1] = (tamperedBody[tamperedBody.length - 1]! ^ 0xff) & 0xff;
    await expect(macEnc.decrypt(tamperedBody)).rejects.toThrow();

    const tamperedVersion = new Uint8Array(c1);
    tamperedVersion[0] = 0x02;
    await expect(macEnc.decrypt(tamperedVersion)).rejects.toThrow();

    // Pure AES-GCM with a different key MUST fail cleanly
    const otherKey = Buffer.alloc(32, 0xab);
    const rawEnc = encryptAesGcm(Buffer.from(storedHex!, 'hex'), 'hello-mac');
    expect(decryptAesGcm(Buffer.from(storedHex!, 'hex'), rawEnc)).toBe('hello-mac');
    expect(() => decryptAesGcm(otherKey, rawEnc)).toThrow();

    // End-to-end SettingsStore round-trip using macOS Keychain encryption provider
    const dir = await makeTempDir('study-book-mac-settings-');
    const store = new SettingsStore(dir, macEnc);
    await store.saveApiKeyConfig({
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-mac-end2end-key-7788',
    });
    const rawDisk = await readFile(join(dir, 'api-key.enc.json'), 'utf8');
    expect(rawDisk).toContain('macos-keychain-aes256gcm-v1');
    expect(rawDisk).not.toContain('sk-mac-end2end-key-7788');
    const resolved = await store.resolveApiKeyCredentials();
    expect(resolved.apiKey).toBe('sk-mac-end2end-key-7788');
  });
});
