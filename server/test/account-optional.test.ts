import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { componentInfo, installLoginFile, readLoginFile, disableLogin } from '../src/ai/account-install.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { SettingsStore } from '../src/storage/settings-store.js';
import { AIProviderManager } from '../src/ai/provider.js';
import { selectedSearch } from '../src/ai/web-search.js';
import { createApp } from '../src/app.js';

let dir: string;
let settings: SettingsStore;
const encryption = {
  id: 'fixture',
  isAvailable: () => true,
  encrypt: (plain: string) => Buffer.from(plain).reverse(),
  decrypt: (data: Uint8Array) => Buffer.from(data).reverse().toString(),
};
const request = { instructions: '只回答问题', messages: [{ role: 'user' as const, content: '一加一' }] };
const keyConfig = { baseUrl: 'https://model.invalid/v1', apiKey: 'fixture', model: 'fixture' };
const upstream = vi.fn<typeof fetch>(async () => Response.json({ choices: [{ message: { content: '2' } }] }));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sb-optional-'));
  settings = new SettingsStore(dir, encryption);
  upstream.mockClear();
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

function withoutLogin() {
  return new AIProviderManager({
    secretDir: dir,
    encryption,
    settingsStore: settings,
    chatgptClient: null,
    fetchImpl: upstream,
  });
}

it('无登录组件时不使用已存的其他服务密钥，明确切换后才向目标发送请求', async () => {
  await settings.saveApiKeyConfig(keyConfig);
  await settings.updateSettings({ providerMode: 'chatgpt', chatgptModel: 'previous' });
  await settings.updateSearch({ provider: 'chatgpt' });
  const api = withoutLogin();
  const before = await readFile(join(dir, 'settings.json'));
  expect(await api.getPublicSettings()).toMatchObject({
    providerMode: 'api-key',
    chatgpt: { available: false, profiles: [] },
    apiKey: { configured: true, needsActivation: true },
  });
  expect(await selectedSearch(settings, api)).toBeUndefined();
  await expect(api.streamText(request)).rejects.toMatchObject({ code: 'login_unavailable' });
  expect(upstream).not.toHaveBeenCalled();
  expect(await readFile(join(dir, 'settings.json'))).toEqual(before);
  expect((await settings.getSearchConfig()).provider).toBe('chatgpt');
  await settings.updateSettings({ providerMode: 'api-key' });
  expect((await api.getPublicSettings()).apiKey.needsActivation).toBeFalsy();
  expect(await api.streamText(request)).toMatchObject({ text: '2', providerUsed: 'api-key' });
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(String(upstream.mock.calls[0]?.[0])).toBe(keyConfig.baseUrl + '/chat/completions');
});

it('缺少登录组件时所有账号入口、旧模式和关联搜索都受同一约束，普通模型和其他搜索保持可用', async () => {
  await settings.updateSettings({ providerMode: 'api-key' });
  await settings.updateSearch({ provider: 'chatgpt' });
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as { port: number };
    server.on(
      'request',
      createApp({ port, settingsStore: settings, aiProvider: withoutLogin() } as Parameters<typeof createApp>[0]),
    );
    const origin = 'http://127.0.0.1:' + port;
    const api = (path: string, method = 'GET', body?: unknown) =>
      fetch(origin + '/api/' + path, {
        method,
        headers: { 'content-type': 'application/json', origin },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const install = (type: string, body = 'not a component') =>
      fetch(origin + '/api/components/chatgpt', {
        method: 'POST',
        headers: { origin, 'content-type': type, 'x-study-book-install': 'chatgpt' },
        body,
      });
    expect((await install('text/plain')).status).toBe(415);
    const invalid = await install('application/octet-stream');
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.message).toContain('版本');
    const webpage = await install('application/octet-stream', '\uFEFF  <!DOCTYPE html><html lang="zh">已保存的页面</html>');
    expect(webpage.status).toBe(400);
    expect((await webpage.json()).error.message).toMatch(/网页.*Download raw file/);
    const oversized = await install('application/octet-stream', 'x'.repeat(componentInfo.size + 1));
    expect(oversized.status).toBe(413);
    const hint = await oversized.json();
    expect(hint.error.message).toMatch(/组件.*Download raw file/);
    expect(hint.error.message).not.toContain('缩小');
    expect((await api('settings')).status).toBe(200);
    for (const [path, method] of [
      ['signin', 'POST'],
      ['cancel', 'POST'],
      ['disconnect', 'POST'],
      ['profile', 'POST'],
      ['models', 'GET'],
    ] as const) {
      const reply = await api('auth/chatgpt/' + path, method);
      expect(reply.status, path).toBe(409);
      expect((await reply.json()).error.code).toBe('login_unavailable');
    }
    for (const patch of [{ providerMode: 'chatgpt' }, { chatgptModel: 'other' }]) {
      expect((await api('settings/provider', 'PUT', patch)).status).toBe(409);
    }
    expect((await settings.getSettings()).providerMode).toBe('api-key');
    expect((await (await api('settings/search')).json()).provider).toBe('off');
    expect((await api('settings/search', 'PUT', { provider: 'chatgpt' })).ok).toBe(false);
    expect((await settings.getSearchConfig()).provider).toBe('chatgpt');
    expect((await api('settings/search', 'PUT', { provider: 'deepseek', apiKey: 'fixture' })).ok).toBe(true);
    expect((await (await api('settings/search')).json()).provider).toBe('deepseek');
    expect((await api('settings/provider', 'PUT', { providerMode: 'api-key' })).ok).toBe(true);
    expect(upstream).not.toHaveBeenCalled();
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

it('安装前无需组件仓库权限就能获得上游固定版本的许可链接', () => {
  expect(componentInfo.licenseUrl).toMatch(/^https:\/\/github\.com\/openai\/sign-in-with-chatgpt-devkit\/blob\/[0-9a-f]{40}\/LICENSE$/);
});

it('声明、下载地址与主程序指定的兼容组件版本绑定', async () => {
  const atRoot = (file: string) => readFile(new URL('../../' + file, import.meta.url), 'utf8');
  const { chatgptComponentVersion: version } = JSON.parse(await atRoot('package.json'));
  expect(componentInfo.filename).toBe('sign-in-chatgpt-leafbook-' + version + '.sb-login');
  const notices = await atRoot('THIRD_PARTY_NOTICES.md');
  const releases = [...notices.matchAll(/\]\((https:\/\/github\.com\/[^)]+\/tree\/[a-f0-9]{40})\)/g)]
    .map(match => match[1]).filter(url => url.includes(componentInfo.repository));
  expect(releases.length).toBeGreaterThan(0);
  expect(new Set(releases)).toEqual(new Set(['https://github.com/' + componentInfo.repository + '/tree/' + componentInfo.revision]));
  expect(notices).toContain(componentInfo.licenseUrl);
  expect(await atRoot('docs/guide.md')).toContain(componentInfo.filename);
});

it('主程序忽略旧构建，损坏的组件不加载，错误文件不改动已有安装', async () => {
  const old = join(dir, 'vendor', 'siwc', 'packages', 'local', 'dist');
  await mkdir(old, { recursive: true });
  await writeFile(join(old, 'index.js'), 'throw new Error("old")');
  expect(readLoginFile(dir).state).toBe('absent');
  const location = join(dir, '.study-book-components');
  await mkdir(location);
  const file = join(location, 'chatgpt.sb-login');
  await writeFile(file, 'damaged');
  expect(readLoginFile(dir).state).toBe('invalid');
  expect(() => installLoginFile(Buffer.alloc(componentInfo.size), dir)).toThrow(/校验/);
  expect(() => installLoginFile(Buffer.from('wrong'), dir)).toThrow(/版本|大小/);
  expect(await readFile(file, 'utf8')).toBe('damaged');
  await writeFile(join(dir, 'settings.json'), 'unchanged');
  disableLogin(dir);
  expect(readLoginFile(dir).state).toBe('disabled');
  expect(readLoginFile(dir, 'activate').state).toBe('invalid');
  expect(await readFile(join(dir, 'settings.json'), 'utf8')).toBe('unchanged');
});

it.runIf(Boolean(process.env.STUDY_BOOK_COMPONENT_FILE))(
  '真实下载包按摘要安装和停用，不写入账号或书库',
  async () => {
    const bytes = await readFile(process.env.STUDY_BOOK_COMPONENT_FILE!);
    if (!['darwin', 'win32'].includes(process.platform)) {
      expect(() => installLoginFile(bytes, dir)).toThrow(/Windows.*macOS/);
      return;
    }
    const collision = join(dir, 'collision');
    await mkdir(collision);
    const existing = join(collision, '.study-book-components');
    await writeFile(existing, 'unchanged');
    expect(() => installLoginFile(bytes, collision)).toThrow(/^组件目录异常，请使用项目内的普通文件夹。$/);
    expect(await readFile(existing, 'utf8')).toBe('unchanged');

    installLoginFile(bytes, dir);
    const saved = readLoginFile(dir);
    expect(saved.state).toBe('installed');
    expect(saved.bytes?.equals(bytes)).toBe(true);
    // Only the pinned release digest is accepted; older or modified builds must be rejected.
    const older = Buffer.from(bytes.toString().replace('ChatGPT component 0.3.4', 'ChatGPT component 0.3.3'));
    expect(older.equals(bytes)).toBe(false);
    expect(() => installLoginFile(older, dir)).toThrow(/校验/);
    expect(readLoginFile(dir).bytes?.equals(bytes)).toBe(true);
    const damaged = Buffer.from(bytes);
    damaged[102] ^= 1;
    expect(() => installLoginFile(damaged, dir)).toThrow(/校验/);
    expect(readLoginFile(dir).bytes?.equals(bytes)).toBe(true);
    disableLogin(dir);
    expect(readLoginFile(dir).state).toBe('disabled');
    expect(readLoginFile(dir).bytes).toBeUndefined();
    const local = readLoginFile(dir, 'activate');
    expect(local.bytes?.equals(bytes)).toBe(true);
    expect(readLoginFile(dir).state).toBe('disabled');
    installLoginFile(local.bytes!, dir);
    expect(readLoginFile(dir).state).toBe('installed');
  },
);

it('选择 API Key 后，迟到的登录回调不能把下一次提问改发 ChatGPT', async () => {
  await settings.saveApiKeyConfig(keyConfig);
  await settings.updateSettings({ providerMode: 'chatgpt' });
  let finish!: () => void;
  let notify!: () => void;
  const requested = new Promise<void>(r => {
    notify = r;
  });
  const wait = new Promise<void>(r => {
    finish = r;
  });
  const account = {
    signIn: async () => {
      notify();
      await wait;
      return { status: 'connected', sharing: true };
    },
  };
  const manager = new AIProviderManager({
    secretDir: dir,
    encryption,
    settingsStore: settings,
    chatgptClient: account as import('../src/ai/account.js').ChatGPTClient,
    fetchImpl: upstream,
  });
  const pending = manager.signInChatGPT();
  await requested;
  await settings.updateSettings({ providerMode: 'api-key' });
  finish();
  await pending;
  expect((await settings.getSettings()).providerMode).toBe('api-key');
  expect(await manager.streamText(request)).toMatchObject({ providerUsed: 'api-key' });
  expect(upstream).toHaveBeenCalledTimes(1);
});
