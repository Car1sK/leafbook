import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { readWindowsSystemProxy } from '../src/http/proxy.js';
import {
  createMacKeychainEncryption,
  createPlatformCredentialEncryption,
} from '../src/security/platform-crypto.js';
import { SettingsStore } from '../src/storage/settings-store.js';

const { spawn, execFile } = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn, execFile }));

function platform(name: NodeJS.Platform) {
  vi.stubGlobal('process', Object.create(process, { platform: { value: name } }));
}

const diagnostic = 'fixture-helper-private-output';
function helper(run: (command: string) => { code: number; stderr?: string; stdout?: string }) {
  const stdin = new PassThrough(),
    stdout = new PassThrough(),
    stderr = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr });
  let input = '';
  stdin.on('data', chunk => {
    input += chunk;
  });
  stdin.once('end', () => {
    const result = run(input);
    stdout.end(result.stdout);
    stderr.end(result.stderr);
    child.emit('close', result.code);
  });
  return child;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it('Windows 只启动系统路径下的 PowerShell 和注册表工具，错误不包含子进程输出', async () => {
  platform('win32');
  vi.stubEnv('SystemRoot', 'D:\\Windows');
  spawn.mockImplementation(() => helper(() => ({ code: 1, stderr: diagnostic })));
  execFile.mockImplementation((_exe, _args, _opts, callback) => callback(null, { stdout: '' }));
  await expect(createPlatformCredentialEncryption().encrypt('test')).rejects.toThrow(/^(?!.*fixture-helper)/);
  await readWindowsSystemProxy();
  expect(spawn.mock.calls[0]?.[0]).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  expect(execFile.mock.calls[0]?.[0]).toBe('D:\\Windows\\System32\\reg.exe');
  expect(spawn).toHaveBeenCalledTimes(1);
});

it('Linux 可以保存并重开本机 Ollama，模型、搜索、代理密钥均明确提示支持范围', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'study-linux-'));
  try {
    platform('linux');
    const encryption = createPlatformCredentialEncryption();
    const store = new SettingsStore(dir, encryption);
    const local = { baseUrl: 'http://localhost:11434/v1', model: 'local' };
    await store.saveApiKeyConfig({ ...local, localOllama: true });
    expect(await new SettingsStore(dir, encryption).resolveApiKeyCredentials()).toEqual(local);
    expect(encryption.id).not.toMatch(/win|dpapi/i);
    expect(await encryption.isAvailable()).toBe(false);
    const unavailable = /^(?!.*DPAPI).*Windows.*macOS.*Ollama/;
    await expect(encryption.encrypt('fixture')).rejects.toThrow(unavailable);
    await expect(encryption.decrypt(Buffer.from('fixture'))).rejects.toThrow(unavailable);
    await expect(store.saveApiKeyConfig({ ...local, apiKey: 'fixture' })).rejects.toThrow(unavailable);
    await expect(store.updateSearch({ provider: 'tavily', apiKey: 'fixture' })).rejects.toThrow(unavailable);
    await expect(store.updateSettings({ proxyUrl: 'http://test:fixture@localhost:7890' })).rejects.toThrow(
      unavailable,
    );
    expect(await readdir(dir)).toEqual(['settings.json']);
    expect(await store.resolveApiKeyCredentials()).toEqual(local);
    expect(spawn).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('模拟 Windows 保护和恢复，明文和密文只通过标准输入输出传递', async () => {
  platform('win32');
  const plain = Buffer.from('fixture-value').toString('base64');
  const cipher = Buffer.from('fixture-result').toString('base64');
  const sent: string[] = [];
  spawn.mockImplementation((_file, args) =>
    helper(input => {
      sent.push(input);
      const script = args.at(-1);
      return { code: 0, stdout: !input ? 'OK' : script.includes('::Unprotect') ? plain : cipher };
    }),
  );
  const provider = createPlatformCredentialEncryption();
  expect(await provider.isAvailable()).toBe(true);
  const encrypted = await provider.encrypt('fixture-value');
  expect(await createPlatformCredentialEncryption().decrypt(encrypted)).toBe('fixture-value');
  expect(sent).toEqual(['', plain, cipher]);
  for (const [, args] of spawn.mock.calls) {
    expect(args.join(' ')).not.toContain(plain);
    expect(args.join(' ')).not.toContain(cipher);
  }
});

it.each([0, 1])('两个实例同时首次加密时只创建一个钥匙串条目，竞争失败退出码 %i', async code => {
  platform('darwin');
  let persisted: string | undefined;
  let writes = 0;
  execFile.mockImplementation((_exe, _args, _opts, callback) => {
    if (persisted) callback(null, { stdout: persisted });
    else callback({ code: 44 });
  });
  spawn.mockImplementation(() =>
    helper(command => {
      const candidate = /-w ([a-f0-9]{64})/.exec(command)?.[1];
      if (persisted && !command.includes(' -U')) return { code, stderr: 'SecKeychain duplicate ' + diagnostic };
      writes++;
      persisted = candidate;
      return { code: 0 };
    }),
  );
  const ciphertexts = await Promise.all(
    ['first', 'second'].map(value => createMacKeychainEncryption().encrypt(value)),
  );
  expect(spawn).toHaveBeenCalledTimes(2);
  for (const [file, args] of spawn.mock.calls) {
    expect([file, args]).toEqual(['/usr/bin/security', ['-i']]);
  }
  expect(writes).toBe(1);
  const reopened = createMacKeychainEncryption();
  expect(await Promise.all(ciphertexts.map(data => reopened.decrypt(data)))).toEqual(['first', 'second']);
});

it('钥匙串读取失败不触发创建，写入失败和交互命令的错误不回显诊断', async () => {
  platform('darwin');
  const failure = (code: number) =>
    execFile.mockImplementation((_exe, _args, _opts, cb) => cb({ code, stderr: diagnostic }));
  failure(1);
  await expect(createMacKeychainEncryption().encrypt('fixture')).rejects.toThrow(/^(?!.*fixture-helper).*Keychain/);
  expect(spawn).not.toHaveBeenCalled();
  failure(44);
  for (const code of [0, 1]) {
    spawn.mockImplementation(() => helper(() => ({ code, stderr: 'denied ' + diagnostic })));
    await expect(createMacKeychainEncryption().encrypt('fixture')).rejects.toThrow(
      /^(?!.*fixture-helper).*Keychain/,
    );
  }
});
