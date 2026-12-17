import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatGPTClient } from '../src/ai/account.js';
import { AIProviderManager } from '../src/ai/provider.js';
import { ProxyManager } from '../src/http/proxy.js';
import { createMacKeychainEncryption } from '../src/security/platform-crypto.js';
import { SettingsStore } from '../src/storage/settings-store.js';

const origin = 'http://proxy.invalid:7890';
const authenticated = 'http://fixture-user:fixture%40password@proxy.invalid:7890';
const leaksAuth = (value: unknown) => /fixture-user|password/i.test(JSON.stringify(value));

describe('credential boundaries', () => {
  let dir: string;
  let settingsFile: string;
  let encryption: ReturnType<typeof createMacKeychainEncryption>;
  let store: SettingsStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'study-book-credentials-'));
    settingsFile = join(dir, 'settings.json');
    const key = randomBytes(32).toString('hex');
    encryption = createMacKeychainEncryption({
      isSupported: async () => true,
      getMasterKeyHex: async () => key,
      setMasterKeyHex: async () => { throw new Error('Unexpected key creation'); },
    });
    store = new SettingsStore(dir, encryption);
    for (const name of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy']) {
      vi.stubEnv(name, '');
    }
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it.each(['new', 'legacy'])('protects %s proxy credentials across restarts, mode switches and unrelated writes', async kind => {
    if (kind === 'legacy') {
      await writeFile(settingsFile, JSON.stringify({ proxyMode: 'direct', proxyUrl: authenticated, theme: 'folio' }));
      expect((await store.getSettings()).theme).toBe('folio');
    } else {
      await store.updateSettings({ proxyMode: 'custom', proxyUrl: authenticated });
    }
    const readDisk = async () => Promise.all((await readdir(dir)).map(file => readFile(join(dir, file), 'utf8')));
    expect(leaksAuth(await readDisk())).toBe(false);
    expect(JSON.parse(await readFile(settingsFile, 'utf8')).proxyUrl).toBe(origin);
    await store.updateSettings({ proxyMode: 'system', proxyUrl: ' ' });
    await store.updateSettings({ proxyMode: 'direct', proxyUrl: origin });
    store = new SettingsStore(dir, encryption);
    const restored = await store.updateSettings({ proxyMode: 'custom', proxyUrl: '' });
    expect(restored.proxyUrl).toBe(origin);
    expect((await store.resolveProxy()).proxyUrl === authenticated).toBe(true);
    expect(leaksAuth(restored)).toBe(false);
    await store.saveApiKeyConfig({ baseUrl: 'https://model.invalid', model: 'a', apiKey: 'fixture' });
    await store.updateSettings({ theme: 'swiss' });
    expect(leaksAuth(await readDisk())).toBe(false);
    expect((await new SettingsStore(dir, encryption).resolveProxy()).proxyUrl === authenticated).toBe(true);
    await store.updateSettings({ proxyUrl: '127.0.0.1:8080' });
    expect((await store.getSettings()).proxyUrl).toBe('http://127.0.0.1:8080');
    expect((await store.updateSettings({ proxyUrl: origin })).proxyUrl === origin).toBe(true);
  });

  it('does not replace a working proxy or persist credentials when encryption fails', async () => {
    await store.updateSettings({ proxyMode: 'custom', proxyUrl: '127.0.0.1:7890' });
    const before = await readFile(settingsFile, 'utf8');
    encryption.encrypt = () => { throw new Error(authenticated); };
    const failure = await store.updateSettings({ proxyUrl: authenticated }).catch(error => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toMatch(/加密/);
    expect(leaksAuth(failure.message)).toBe(false);
    expect((await readFile(settingsFile, 'utf8')) === before).toBe(true);
  });

  it('preserves the original legacy file until native encryption is available for migration', async () => {
    const original = JSON.stringify({ proxyMode: 'custom', proxyUrl: authenticated });
    await writeFile(settingsFile, original);
    const unavailable = new SettingsStore(dir, { ...encryption, isAvailable: () => false });
    expect((await unavailable.getSettings()).proxyUrl).toBe(origin);
    expect((await unavailable.resolveProxy()).warning).toMatch(/加密/);
    await expect(unavailable.updateSettings({theme:'swiss'})).rejects.toThrow(/加密/);
    expect((await readFile(settingsFile, 'utf8')) === original).toBe(true);
    expect((await store.resolveProxy()).proxyUrl === authenticated).toBe(true);
    expect(leaksAuth(await readFile(settingsFile, 'utf8'))).toBe(false);
  });

  it('keeps a mismatched encrypted proxy from being used at another origin', async () => {
    await store.updateSettings({ proxyMode: 'custom', proxyUrl: authenticated });
    const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
    await writeFile(settingsFile, JSON.stringify({ ...settings, proxyUrl: 'http://other.invalid:7890' }));
    expect((await store.getSettings()).proxyUrl).toBe('http://other.invalid:7890');
    expect((await store.resolveProxy()).warning).toMatch(/代理认证/);
    const direct = await store.updateSettings({ proxyMode: 'direct' });
    expect(direct.proxyUrl).toBe('http://other.invalid:7890');
  });

  it('代理密文无法解密时仍能打开设置，更换认证或同地址明确移除后恢复', async () => {
    await store.updateSettings({ proxyMode:'custom', proxyUrl:authenticated });
    const different = new SettingsStore(dir, { ...encryption, decrypt: () => { throw new Error('unreadable'); } });
    const manager = new ProxyManager({applyDispatcher:false});
    const settings = await different.getSettings();
    expect(settings.proxyUrl).toBe(origin);
    const config = await different.resolveProxy();
    expect(config.warning).toMatch(/代理认证/);
    await manager.configure(config.proxyMode, config.proxyUrl, {warning: config.warning});
    const provider = new AIProviderManager({ settingsStore: different, secretDir: dir, encryption, proxyManager: manager });
    const publicSettings = await provider.getPublicSettings();
    expect(publicSettings.proxy?.warning).toMatch(/代理认证/);
    expect(leaksAuth(publicSettings)).toBe(false);
    expect((await different.updateSettings({theme:'folio'})).theme).toBe('folio');
    await different.updateSettings({ proxyMode: 'custom', proxyUrl:origin });
    expect(await different.resolveProxy()).toEqual({ proxyMode:'custom', proxyUrl:origin });
    expect((await store.resolveProxy()).proxyUrl === origin).toBe(true);
  });

  it('does not echo malformed legacy settings into startup errors', async () => {
    await writeFile(settingsFile, '{"proxyUrl":fixture-user:password}');
    await expect(store.getSettings()).rejects.toThrow(/设置/);
  });

  it('authenticates to the local proxy after migration without sending proxy credentials on direct requests', async () => {
    const received: boolean[] = [];
    const expected = 'Basic ' + Buffer.from('fixture-user:fixture@password').toString('base64');
    const server = createServer((req, res) => {
      received.push(req.headers['proxy-authorization'] === expected);
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const manager = new ProxyManager();
    try {
      const url = authenticated.replace('proxy.invalid:7890', '127.0.0.1:' + port);
      await writeFile(settingsFile, JSON.stringify({ proxyMode: 'custom', proxyUrl: url }));
      const initial = await store.resolveProxy();
      const startup = await manager.configure(initial.proxyMode!, initial.proxyUrl);
      expect(leaksAuth(startup)).toBe(false);
      await fetch('http://127.0.0.2/through-proxy');
      await fetch(`http://127.0.0.1:${port}/direct`);
      expect(received).toEqual([true, false]);
    } finally {
      await manager.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns only origins from startup, refresh and public settings for all proxy sources', async () => {
    const detected = { enabled: true, httpsProxy: authenticated, noProxy: '', rawServer: 'https=' + authenticated };
    const manager = new ProxyManager({ applyDispatcher: false, readSystemProxy: async () => detected });
    const ai = new AIProviderManager({ settingsStore: store, secretDir: dir, encryption, proxyManager: manager });
    for (const mode of ['custom', 'direct', 'system'] as const) {
      const status = await manager.configure(mode, authenticated);
      expect(leaksAuth([status, manager.getStatus(), await manager.refresh(), await ai.getPublicSettings()])).toBe(false);
      expect(status.customUrl).toBe(origin);
      expect(status.effectiveUrl).toBe(mode === 'direct' ? undefined : origin);
    }
    detected.enabled = false;
    Object.assign(detected, { unsupportedProtocol: 'socks=' + authenticated });
    expect(leaksAuth(await manager.refresh({ force: true }))).toBe(false);
    expect(manager.getStatus().warning).toBeTruthy();
    vi.stubEnv('HTTPS_PROXY', authenticated);
    const fallback = await manager.refresh({ force: true });
    expect(leaksAuth(fallback)).toBe(false);
    expect(fallback.source).toBe('env');
    expect(fallback.effectiveUrl).toBe(origin);
  });

  it('does not let a delayed system proxy read override a later switch to direct', async () => {
    const system = Promise.withResolvers<{ enabled: boolean; httpProxy: string; noProxy: string }>();
    const manager = new ProxyManager({ applyDispatcher: false, readSystemProxy: () => system.promise });
    const previous = manager.configure('system');
    const direct = await manager.configure('direct');
    system.resolve({ enabled: true, httpProxy: authenticated, noProxy: '' });
    expect(await previous).toEqual(direct);
    expect(manager.getStatus()).toEqual(direct);
  });

  it('refuses pending and disconnected profiles before selecting an account', async () => {
    const select = vi.fn().mockResolvedValue({ status: 'connected', sharing: true });
    const client = {
      selectProfile: select,
      listProfiles: async () => [
        { id: 'a', label: 'A', pending: true, status: 'disconnected', sharing: false },
        { id: 'b', label: 'B', status: 'reauth_required', sharing: false },
        { id: 'c', label: 'C', status: 'connected', sharing: true },
      ],
    } as ChatGPTClient;
    const ai = new AIProviderManager({ settingsStore: store, secretDir: dir, encryption, chatgptClient: client });
    for (const id of ['a', 'b']) {
      await expect(ai.selectChatGPTProfile(id)).rejects.toMatchObject({ code: 'sign_in_required' });
    }
    expect(select).not.toHaveBeenCalled();
    await ai.selectChatGPTProfile('c');
    expect(select).toHaveBeenCalledWith('c');
  });

  it('blocks requests to changed or empty addresses with a saved key and refuses redirects during discovery', async () => {
    await store.saveApiKeyConfig({ baseUrl: 'https://model.invalid/v1', model: 'test', apiKey: 'fixture' });
    const request = vi.fn(async () => Response.json({ data: [] }));
    const ai = new AIProviderManager({ settingsStore: store, secretDir: dir, encryption, fetchImpl: request });
    for (const baseUrl of ['https://other.invalid', '']) {
      await expect(ai.listApiKeyModels({ baseUrl })).rejects.toThrow(/地址/);
      await expect(ai.testApiKeyConnection({ baseUrl })).rejects.toThrow(/地址/);
    }
    expect(request).not.toHaveBeenCalled();
    await ai.listApiKeyModels();
    expect(request).toHaveBeenCalledWith('https://model.invalid/v1/models', expect.objectContaining({ redirect: 'error' }));
  });
});
