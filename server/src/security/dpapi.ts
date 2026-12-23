import { runCredentialTool, windowsSystemTool } from './system-tools.js';
import { createHash } from 'node:crypto';
import { uiText } from '../languages.js';
import type { CredentialEncryption } from '../shared/account.js';

const PROTECT_SCRIPT = [
  'Add-Type -AssemblyName System.Security',
  '$inputB64 = [Console]::In.ReadToEnd().Trim()',
  'if ([string]::IsNullOrEmpty($inputB64)) { throw "Empty plaintext input" }',
  '$plainBytes = [Convert]::FromBase64String($inputB64)',
  '$encBytes = [System.Security.Cryptography.ProtectedData]::Protect($plainBytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($encBytes))',
].join('; ');

const UNPROTECT_SCRIPT = [
  'Add-Type -AssemblyName System.Security',
  '$inputB64 = [Console]::In.ReadToEnd().Trim()',
  'if ([string]::IsNullOrEmpty($inputB64)) { throw "Empty ciphertext input" }',
  '$encBytes = [Convert]::FromBase64String($inputB64)',
  '$plainBytes = [System.Security.Cryptography.ProtectedData]::Unprotect($encBytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($plainBytes))',
].join('; ');

const PROBE_SCRIPT = [
  'Add-Type -AssemblyName System.Security',
  '$b = [Text.Encoding]::UTF8.GetBytes("study-book-dpapi-probe")',
  '$e = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '$d = [System.Security.Cryptography.ProtectedData]::Unprotect($e, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  'if ([Text.Encoding]::UTF8.GetString($d) -ne "study-book-dpapi-probe") { throw "DPAPI probe mismatch" }',
  '[Console]::Out.Write("OK")',
].join('; ');

async function runPowerShell(command: string, stdinText: string) {
  if (process.platform !== 'win32') throw new Error(uiText('Windows DPAPI 仅限 Windows 使用。', 'Windows DPAPI is only available on Windows.'));
  return runCredentialTool(windowsSystemTool('powershell'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
    stdinText, 15_000, 'Windows DPAPI');
}

const MAX_DECRYPT_CACHE = 24;

function hashCiphertext(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('base64');
}

/**
 * OS-backed Windows DPAPI (CurrentUser) CredentialEncryption provider.
 * Secrets are passed solely over stdin/stdout (never CLI args or temp files).
 * Decrypted plaintexts are cached strictly by SHA-256 of the exact ciphertext bytes:
 * any token refresh, key rotation, or byte corruption produces a cache miss and hits real DPAPI.
 */
export function createWindowsDpapiEncryption(): CredentialEncryption {
  let availabilityCheck: Promise<boolean> | undefined;
  const decryptCache = new Map<string, string>();

  const rememberPlaintext = (bytes: Uint8Array, plaintext: string) => {
    const key = hashCiphertext(bytes);
    if (decryptCache.has(key)) decryptCache.delete(key);
    decryptCache.set(key, plaintext);
    if (decryptCache.size > MAX_DECRYPT_CACHE) {
      const oldest = decryptCache.keys().next().value;
      if (oldest !== undefined) decryptCache.delete(oldest);
    }
  };

  const isAvailable = async (): Promise<boolean> => {
    if (process.platform !== 'win32') return false;
    availabilityCheck ??= runPowerShell(PROBE_SCRIPT, '')
      .then((output) => output === 'OK')
      .catch(() => {
        availabilityCheck = undefined;
        return false;
      });
    return availabilityCheck;
  };

  return {
    id: 'win-dpapi-current-user-v1',
    isAvailable,
    async encrypt(plaintext: string): Promise<Uint8Array> {
      if (typeof plaintext !== 'string' || plaintext.length === 0) {
        throw new Error(uiText('凭据为空，无法加密。', 'Cannot encrypt empty credentials.'));
      }
      const inputB64 = Buffer.from(plaintext, 'utf8').toString('base64');
      const outputB64 = await runPowerShell(PROTECT_SCRIPT, inputB64);
      const bytes = Buffer.from(outputB64, 'base64');
      if (bytes.byteLength === 0 || bytes.toString('base64') !== outputB64) {
        throw new Error(uiText('Windows DPAPI 返回的加密数据无效。', 'Windows DPAPI returned invalid encrypted data.'));
      }
      const cipher = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      rememberPlaintext(cipher, plaintext);
      return cipher;
    },
    async decrypt(ciphertext: Uint8Array): Promise<string> {
      if (!(ciphertext instanceof Uint8Array) || ciphertext.byteLength === 0) {
        throw new Error(uiText('加密数据为空，无法解密。', 'Cannot decrypt empty data.'));
      }
      const cacheKey = hashCiphertext(ciphertext);
      const cached = decryptCache.get(cacheKey);
      if (cached !== undefined) {
        return cached;
      }
      const inputB64 = Buffer.from(ciphertext).toString('base64');
      const outputB64 = await runPowerShell(UNPROTECT_SCRIPT, inputB64);
      const bytes = Buffer.from(outputB64, 'base64');
      if (bytes.byteLength === 0 || bytes.toString('base64') !== outputB64) {
        throw new Error(uiText('Windows DPAPI 返回的解密数据无效。', 'Windows DPAPI returned invalid decrypted data.'));
      }
      const plaintext = bytes.toString('utf8');
      rememberPlaintext(ciphertext, plaintext);
      return plaintext;
    },
  };
}
