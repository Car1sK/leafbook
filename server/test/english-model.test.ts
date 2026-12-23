import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatGPTClient } from '../src/ai/account.js';
import { verifyLoginBytes } from '../src/ai/account-install.js';
import { AIProviderManager } from '../src/ai/provider.js';
import { requestSearchUrls, searchUpdateSchema } from '../src/ai/web-search.js';
import { normalizeProxyUrl, ProxyManager } from '../src/http/proxy.js';
import { uiText, withUiLanguage } from '../src/languages.js';
import { isPlanLimit } from '../src/shared/model-connection.js';
import { normalizeBaseUrl, SettingsStore } from '../src/storage/settings-store.js';

const privateText = 'fixture-private-diagnostic';
const encryption = {
  id: 'fixture',
  isAvailable: () => true,
  encrypt: (value: string) => Buffer.from(value).reverse(),
  decrypt: (value: Uint8Array) => Buffer.from(value).reverse().toString(),
};
const local = { baseUrl: 'http://localhost:11434/v1', localOllama: true, model: 'fixture' };
const english = <T>(run: () => T) => withUiLanguage('en', run);
let secretDir: string;
let settingsStore: SettingsStore;
const fetchImpl = vi.fn<typeof fetch>();

beforeEach(async () => {
  secretDir = await mkdtemp(join(tmpdir(), 'leafbook-english-model-'));
  settingsStore = new SettingsStore(secretDir, encryption);
  fetchImpl.mockReset();
});
afterEach(() => rm(secretDir, { recursive: true, force: true }));

function provider(chatgptClient: Partial<ChatGPTClient> | null = null) {
  return new AIProviderManager({
    secretDir, settingsStore, encryption, fetchImpl, chatgptClient: chatgptClient as ChatGPTClient | null,
  });
}

it('switching language during a response leaves the prompt and destination intact', async () => {
  const ai = provider();
  await settingsStore.saveApiKeyConfig(local);
  await settingsStore.updateSettings({ providerMode: 'api-key' });
  const before = await ai.describeDestination();
  const prompt = { instructions: '保留原文', messages: [{ role: 'user' as const, content: '原题 [S1]' }] };
  const checkDestination = vi.fn();
  fetchImpl.mockImplementationOnce(async () => {
    await english(() => settingsStore.updateSettings({ uiLanguage: 'en', defaultExplanationLanguage: 'en' }));
    return Response.json({ choices: [{ message: { content: '原文 [S1]' } }] });
  });
  await expect(ai.streamText({ ...prompt, checkDestination })).resolves.toMatchObject({ text: '原文 [S1]' });
  expect(checkDestination).toHaveBeenCalledWith(before.id);
  expect(await ai.describeDestination()).toEqual(before);
  const init = fetchImpl.mock.calls[0]![1]!;
  expect(init.signal?.aborted).toBe(false);
  expect(JSON.parse(String(init.body)).messages).toEqual([{ role: 'system', content: prompt.instructions }, ...prompt.messages]);
  expect(new Headers(init.headers).has('authorization')).toBe(false);
  await settingsStore.updateSettings({ apiKeyModel: 'different' });
  expect((await ai.describeDestination()).id).not.toBe(before.id);
});

it('localizes concurrent failures independently and hides gateway diagnostics on failure and success', async () => {
  const ai = provider();
  const api = { baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture', model: 'example' };
  fetchImpl.mockImplementation(async () => Response.json({ error: { code: privateText, message: privateText } }, { status: 401 }));
  const [en, zh] = await Promise.allSettled([english(() => ai.listApiKeyModels(api)), ai.listApiKeyModels(api)]);
  for (const result of [en, zh]) {
    expect(result).toMatchObject({ status: 'rejected', reason: { code: 'api_models_failed', retryable: false, status: 401 } });
    expect(JSON.stringify(result)).not.toContain(privateText);
  }
  expect(en).toMatchObject({ reason: { message: expect.stringMatching(/Authentication.*\(401\)/) } });
  expect(zh).toMatchObject({ reason: { message: expect.stringMatching(/认证.*（401）/) } });
  fetchImpl.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: privateText } }] }));
  expect((await english(() => ai.testApiKeyConnection(api))).sampleReply).not.toContain(privateText);
  fetchImpl.mockResolvedValueOnce(Response.json({ data: [] }));
  await expect(english(() => ai.listApiKeyModels(local))).rejects.toThrow(/Download a model/);
});

it('reformats sign-in failures and component session errors without forwarding diagnostic fields', async () => {
  const account = {
    getSession: vi.fn<ChatGPTClient['getSession']>().mockResolvedValue({ status: 'disconnected', sharing: false }),
    listProfiles: async () => [],
    signIn: async () => { throw Error(privateText); },
  };
  const ai = provider(account);
  await expect(ai.signInChatGPT()).rejects.toThrow(/无法连接/);
  const session = async () => (await ai.getPublicSettings()).chatgpt.session;
  expect((await english(session)).error?.message).toMatch(/ChatGPT.*proxy/);
  for (const code of ['subscription_sharing_usage_limit_exceeded', privateText]) {
    const error = { code, message: privateText, requestId: privateText, retryable: false, status: 429 };
    account.getSession.mockResolvedValue({ status: 'reauth_required', sharing: false, error, profileLabel: '原账号' });
    const state = await english(session);
    expect(state.profileLabel).toBe('原账号');
    expect(state.error).toMatchObject({ code: code === privateText ? 'api_error' : code, retryable: false, status: 429 });
    expect(state.error?.message).toMatch(/ChatGPT/);
    expect(isPlanLimit(state.error?.message)).toBe(code !== privateText);
    expect(state.error?.message).not.toMatch(/\p{Script=Han}/u);
    expect(JSON.stringify(state)).not.toContain(privateText);
    expect((await session()).error?.message).toMatch(/\p{Script=Han}/u);
  }
});

it('renders a stored proxy warning in either language without exposing credentials', async () => {
  await settingsStore.updateSettings({ proxyMode: 'custom', proxyUrl: 'http://fixture:' + privateText + '@proxy.invalid:7890' });
  const locked = new SettingsStore(secretDir, { ...encryption, decrypt: () => { throw Error(privateText); } });
  const config = await locked.resolveProxy();
  const proxy = new ProxyManager({ applyDispatcher: false });
  await proxy.configure(config.proxyMode, config.proxyUrl, { warning: config.warning });
  expect(english(() => proxy.getStatus()).warning).toMatch(/proxy credentials/);
  expect(proxy.getStatus().warning).toMatch(/代理认证/);
  expect(JSON.stringify(await english(() => proxy.refresh()))).not.toContain(privateText);
});

it('validates component files, URLs and search keys in the request language', async () => {
  const invalid = () => searchUpdateSchema.parse({ provider: 'bocha', apiKey: 'a b' });
  await english(async () => {
    expect(() => verifyLoginBytes(Buffer.from('<html>'), uiText)).toThrow(/web page.*Download raw file/);
    expect(() => normalizeProxyUrl('socks5://proxy.invalid')).toThrow(/SOCKS.*mixed port/);
    expect(() => normalizeBaseUrl('https://fixture.invalid/?key=' + privateText)).toThrow(/query/);
    expect(invalid).toThrow(/API key/);
    expect(() => searchUpdateSchema.parse({ provider: 'bocha', apiKey: '  ' })).toThrow(/Enter the search API key/);
    const extra = searchUpdateSchema.safeParse({ provider: 'bocha', [privateText]: true });
    expect(extra.success).toBe(false);
    expect(extra.error?.issues[0]?.message).toMatch(/^(?!.*fixture).*search service/);
    await expect(settingsStore.saveApiKeyConfig({ ...local, apiKey: privateText })).rejects.toThrow(/Ollama/);
    await expect(requestSearchUrls('bocha', 'fixture', '原题', new AbortController().signal,
      async () => new Response(privateText))).rejects.toThrow(/^(?!.*fixture).*search/);
    await writeFile(join(secretDir, 'api-key.enc.json'), privateText);
    await expect(settingsStore.getApiKeyPublicConfig()).rejects.toThrow(/^(?!.*fixture).*damaged/);
  });
  expect(invalid).toThrow(/密钥/);
  expect(fetchImpl).not.toHaveBeenCalled();
});
