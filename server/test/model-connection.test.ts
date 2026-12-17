import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AIProviderManager, ProviderRequestError } from '../src/ai/provider.js';
import { accountModule, type ChatGPTClient } from '../src/ai/account.js';
import { SettingsStore } from '../src/storage/settings-store.js';
import { BookStore } from '../src/storage/book-store.js';
import { createApp } from '../src/app.js';
import { ProxyManager } from '../src/http/proxy.js';

const baseUrl = 'https://model.invalid/api/v1';
const model = 'example-model';
const apiKey = 'fixture-private-token';
const local = { baseUrl: 'http://127.0.0.1:11434/v1', model, localOllama: true };
const prompt = { instructions: 'test', messages: [{ role: 'user' as const, content: 'hello' }] };
const encryption = {
  id: 'fixture',
  isAvailable: () => true,
  encrypt: (plain: string) => Buffer.from(plain).reverse(),
  decrypt: vi.fn((data: Uint8Array) => Buffer.from(data).reverse().toString()),
};
const fetchImpl = vi.fn<typeof fetch>();
const reply = () => Response.json({ choices: [{ message: { content: 'OK' } }] });
let dir: string;
let store: SettingsStore;
let manager: AIProviderManager;

function provider(settingsStore: SettingsStore, chatgptClient: ChatGPTClient | null = null) {
  return new AIProviderManager({ settingsStore, secretDir: dir, encryption, chatgptClient, fetchImpl });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'study-book-model-'));
  store = new SettingsStore(dir, encryption);
  manager = provider(store);
  fetchImpl.mockReset().mockImplementation(async () => reply());
  encryption.decrypt.mockClear();
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

it('首次保存要求密钥，随后只允许复用同一地址且可解密的密钥', async () => {
  const before = await store.getSettings();
  for (const empty of [undefined, '', '  ']) {
    await expect(store.saveApiKeyConfig({ baseUrl, model, apiKey: empty })).rejects.toThrow(/API Key/);
  }
  expect(await store.getSettings()).toEqual(before);
  await store.saveApiKeyConfig({ baseUrl, model, apiKey });
  await expect(store.saveApiKeyConfig({ baseUrl: baseUrl + '/', model: 'second' })).resolves.toMatchObject({ model: 'second' });
  await expect(store.saveApiKeyConfig({ baseUrl: baseUrl + '/other', model })).rejects.toThrow(/地址/);
  const path = join(dir, 'api-key.enc.json');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...saved, ciphertext: 'bad' }));
  await expect(store.saveApiKeyConfig({ baseUrl, model })).rejects.toThrow(/解密/);
  expect((await store.getSettings()).apiKeyModel).toBe('second');
});

it.each([
  [baseUrl, '/'], ['https://model.invalid', ''], ['https://model.invalid/custom/v4', '///'],
  ['https://model.invalid/v1beta/openai', '/'],
])('完整对话地址只取基础路径 %s，列表、测试、保存、重启生成一致', async (baseUrl, tail) => {
  const input = { baseUrl: baseUrl + '/chat/completions' + tail, model, apiKey };
  fetchImpl.mockResolvedValueOnce(Response.json({ data: [{ id: model }] }));
  await manager.listApiKeyModels(input);
  expect(await manager.testApiKeyConnection(input)).toMatchObject({ baseUrl });
  expect(await store.saveApiKeyConfig(input)).toMatchObject({ boundBaseUrl: baseUrl, baseUrl });
  await store.updateSettings({ providerMode: 'api-key' });
  const reopened = provider(new SettingsStore(dir, encryption));
  expect((await reopened.getPublicSettings()).apiKey).toMatchObject({ baseUrl, boundBaseUrl: baseUrl, keyMatchesBaseUrl: true });
  await reopened.streamText(prompt);
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    baseUrl + '/models', baseUrl + '/chat/completions', baseUrl + '/chat/completions',
  ]);
  for (const [, init] of fetchImpl.mock.calls) {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + apiKey);
    expect(init?.redirect).toBe('error');
  }
});

it('不能把旧版按完整路径绑定的密钥悄悄迁移到上级地址', async () => {
  const full = 'https://model.invalid/v4/chat/completions';
  const saved = {version: 1, apiKey, boundBaseUrl: full};
  const ciphertext = encryption.encrypt(JSON.stringify(saved)).toString('base64');
  await writeFile(join(dir,'api-key.enc.json'), JSON.stringify({ version: 1, boundBaseUrl: full, provider: encryption.id, ciphertext }));
  await writeFile(join(dir,'settings.json'), JSON.stringify({providerMode:'api-key',apiBaseUrl:full,apiKeyModel:model}));
  const input = { baseUrl: full, model };
  expect((await manager.getPublicSettings()).apiKey.keyMatchesBaseUrl).toBe(false);
  await expect(manager.streamText(prompt)).rejects.toThrow(/地址/);
  await expect(manager.listApiKeyModels(input)).rejects.toThrow(/地址/);
  await expect(manager.testApiKeyConnection(input)).rejects.toThrow(/地址/);
  await expect(store.saveApiKeyConfig(input)).rejects.toThrow(/地址/);
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(encryption.decrypt).not.toHaveBeenCalled();
  expect(JSON.parse(await readFile(join(dir,'api-key.enc.json'),'utf8')).boundBaseUrl).toBe(full);
});

it('旧地址重复拼接时仍可打开设置纠正，不能逐次缩短路径后发送密钥', async () => {
  await store.saveApiKeyConfig({baseUrl, model, apiKey});
  const repeated = baseUrl + '/chat/completions/chat/completions';
  await writeFile(join(dir, 'settings.json'), JSON.stringify({providerMode:'api-key', apiBaseUrl:repeated, apiKeyModel:model}));
  expect((await manager.getPublicSettings()).apiKey.keyMatchesBaseUrl).toBe(false);
  await expect(manager.streamText(prompt)).rejects.toThrow(/地址/);
  await expect(store.saveApiKeyConfig({baseUrl:repeated, model})).rejects.toThrow(/地址/);
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(encryption.decrypt).not.toHaveBeenCalled();
});

it('重启后完整地址沿用同一基础路径的密钥，拒绝同域其他路径', async () => {
  const base = 'https://model.invalid/v4';
  await store.saveApiKeyConfig({baseUrl:base, model, apiKey});
  const reopened = provider(new SettingsStore(dir, encryption));
  for (const address of [base + '/other', 'https://model.invalid/v3', 'https://other.invalid/v4']) {
    const changed = {baseUrl:address + '/chat/completions/', model};
    await expect(reopened.listApiKeyModels(changed)).rejects.toThrow(/地址/);
    await expect(reopened.testApiKeyConnection(changed)).rejects.toThrow(/地址/);
    await expect(store.saveApiKeyConfig(changed)).rejects.toThrow(/地址/);
  }
  expect(encryption.decrypt).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
  const input = {baseUrl:base + '/chat/completions/', model};
  fetchImpl.mockResolvedValueOnce(Response.json({data:[{id:model},{id:model}]}));
  expect(await reopened.listApiKeyModels(input)).toEqual([{slug:model, displayName:model}]);
  await reopened.testApiKeyConnection(input);
  expect(await store.saveApiKeyConfig(input)).toMatchObject({baseUrl:base, boundBaseUrl:base, keyMatchesBaseUrl:true});
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([base + '/models', base + '/chat/completions']);
});

it.each(['127.0.0.1', 'localhost', '[::1]'])('只有明确免密才为 %s 的默认 Ollama 端口补全 /v1', async host => {
  const origin = 'http://' + host + ':11434';
  const input = { ...local, baseUrl: origin + '/' };
  await store.saveApiKeyConfig({ baseUrl: origin + '/v1', apiKey, model });
  await expect(manager.testApiKeyConnection({ baseUrl: origin, model })).rejects.toThrow(/地址/);
  fetchImpl.mockResolvedValueOnce(Response.json({ data: [{ id: model }] }));
  await manager.listApiKeyModels(input);
  await manager.testApiKeyConnection(input);
  expect(await store.saveApiKeyConfig(input)).toMatchObject({ baseUrl: origin + '/v1', localOllama: true });
  await store.updateSettings({ providerMode:'api-key' });
  await provider(new SettingsStore(dir, encryption)).streamText(prompt);
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    origin + '/v1/models', origin + '/v1/chat/completions', origin + '/v1/chat/completions',
  ]);
  expect(encryption.decrypt).not.toHaveBeenCalled();
  for (const [, init] of fetchImpl.mock.calls) expect(new Headers(init?.headers).has('authorization')).toBe(false);
});

it('本机 Ollama 只有明确选中后才可免密，保留原密钥且不解密、不携带认证头', async () => {
  await expect(manager.listApiKeyModels({ baseUrl: local.baseUrl })).rejects.toThrow(/API Key/);
  await store.saveApiKeyConfig({ baseUrl, model, apiKey });
  fetchImpl.mockResolvedValueOnce(Response.json({ data: [{ id: model }] }));
  expect(await manager.listApiKeyModels(local)).toEqual([{ slug: model, displayName: model }]);
  expect(await manager.testApiKeyConnection(local)).toMatchObject({ ok: true });
  await store.saveApiKeyConfig(local);
  expect((await manager.getPublicSettings()).apiKey).toMatchObject({ localOllama: true, needsActivation: true });
  await store.updateSettings({ providerMode: 'api-key', theme: 'swiss' });
  const reopened = provider(new SettingsStore(dir, encryption));
  expect((await reopened.getPublicSettings()).apiKey.localOllama).toBe(true);
  expect((await reopened.streamText(prompt)).text).toBe('OK');
  expect(encryption.decrypt).not.toHaveBeenCalled();
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  for (const [url, init] of fetchImpl.mock.calls) {
    expect(String(url).startsWith(local.baseUrl + '/')).toBe(true);
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    expect(init?.redirect).toBe('error');
  }
  await store.saveApiKeyConfig({ baseUrl, model });
  expect((await store.resolveApiKeyCredentials()).apiKey === apiKey).toBe(true);
  expect((await store.getApiKeyPublicConfig()).localOllama).toBeFalsy();
});

it('首次使用本机 Ollama 不依赖系统加密服务，旧本机地址不会自行改成免密', async () => {
  const offline = new SettingsStore(dir, { ...encryption, isAvailable: () => false });
  await offline.updateSettings({ apiBaseUrl: local.baseUrl, providerMode: 'api-key' });
  const ai = provider(offline);
  await expect(ai.streamText(prompt)).rejects.toThrow(/API Key/);
  expect(fetchImpl).not.toHaveBeenCalled();
  await offline.saveApiKeyConfig(local);
  expect((await ai.streamText(prompt)).text).toBe('OK');
  expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false);
});

it('本机地址已有真实密钥时，选择免密不能自动带上它', async () => {
  await store.saveApiKeyConfig({ baseUrl: local.baseUrl, model, apiKey });
  await store.updateSettings({ providerMode: 'api-key' });
  await manager.testApiKeyConnection(local);
  await store.saveApiKeyConfig(local);
  await manager.streamText(prompt);
  expect(encryption.decrypt).not.toHaveBeenCalled();
  for (const [, init] of fetchImpl.mock.calls) {
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
  }
});

it('免密不能用于远程、混淆地址、其他服务或带密钥的请求', async () => {
  for (const input of [
    { ...local, apiKey },
    ...[baseUrl, 'http://localhost.invalid:11434/v1', 'http://example@localhost:11434/v1',
      'http://127.0.0.1:4310/v1', local.baseUrl + '/other', local.baseUrl + '?key=x',
      'https://localhost:11434', 'http://127.0.0.2:11434', 'http://localhost:11434/v4',
      'http://127.1:11434', 'http://localhost:11434/other/../v1', 'http://localhost:11434/#x', 'http://localhost:11434/V1',
    ].map(url => ({ ...local, baseUrl: url })),
  ]) {
    await expect(store.saveApiKeyConfig(input)).rejects.toThrow();
    await expect(manager.testApiKeyConnection(input)).rejects.toThrow();
    await expect(manager.listApiKeyModels(input)).rejects.toThrow();
  }
  expect(fetchImpl).not.toHaveBeenCalled();
});

const echo = 'upstream-echo ' + apiKey + ' http://fixture:proxy-pass@proxy.invalid';
async function safeFailure(task: Promise<unknown>) {
  const error = await task.catch(e => e);
  expect(error).toBeInstanceOf(ProviderRequestError);
  expect(String(error.stack) + JSON.stringify(error)).not.toMatch(/upstream-echo|fixture-private|proxy-pass/);
  return error as ProviderRequestError;
}

it('区分本机 Ollama 不可达、暂无模型、拉取异常和测试模型不存在，不回显上游内容', async () => {
  for (const run of [() => manager.listApiKeyModels(local), () => manager.testApiKeyConnection(local)]) {
    fetchImpl.mockRejectedValueOnce(new Error(echo));
    const error = await safeFailure(run());
    expect(error.message).toMatch(/启动.*Ollama|Ollama.*启动/);
    expect(error.retryable).toBe(true);
  }
  fetchImpl.mockResolvedValueOnce(Response.json({ data: [] }));
  expect((await safeFailure(manager.listApiKeyModels(local))).message).toMatch(/下载.*模型/);
  for (const response of [Response.json({data:[{id:'  '}, null]}), new Response(echo),
    Response.json({error:echo},{status:503})]) {
    fetchImpl.mockResolvedValueOnce(response);
    const error = await safeFailure(manager.listApiKeyModels(local));
    expect(error.message).toMatch(/模型列表/);
    expect(error.message).not.toMatch(/下载|启动/);
  }
  fetchImpl.mockResolvedValueOnce(Response.json({error:echo},{status:404}));
  expect((await safeFailure(manager.testApiKeyConnection(local))).message).toMatch(/下载.*模型|模型.*下载/);
});

it.each([401, 403, 407, 429, 503])('列表、连接测试和生成隔离 %i 错误原文，保留状态与重试语义', async status => {
  await store.saveApiKeyConfig({ baseUrl, model, apiKey });
  await store.updateSettings({ providerMode: 'api-key' });
  fetchImpl.mockImplementation(async () => Response.json({ error: { code: apiKey, message: echo } }, { status }));
  const delta = vi.fn();
  for (const request of [() => manager.listApiKeyModels(), () => manager.testApiKeyConnection(),
    () => manager.streamText({ ...prompt, onDelta: delta })]) {
    const error = await safeFailure(request());
    expect(error).toMatchObject({ status, retryable: status === 429 || status >= 500 });
    if (status === 401) expect(error.message).toMatch(/密钥|API Key/);
    if (status === 407) expect(error.message).toContain('代理');
  }
  expect(delta).not.toHaveBeenCalled();
});

it('正常状态中的错误也不会当作正文、样例或模型列表，流式错误只保留已有正文', async () => {
  await store.saveApiKeyConfig({ baseUrl, model, apiKey });
  await store.updateSettings({ providerMode: 'api-key' });
  const bad = { error: { code: 'invalid_api_key', message: echo } };
  fetchImpl.mockImplementation(async () => Response.json(bad));
  for (const request of [() => manager.listApiKeyModels(), () => manager.testApiKeyConnection()]) {
    expect(await safeFailure(request())).toMatchObject({ code: 'invalid_api_key', retryable: false, status: 401 });
  }
  const seen: string[] = [];
  const chunk = (obj: unknown) => 'data: ' + JSON.stringify(obj) + '\n\n';
  fetchImpl.mockResolvedValueOnce(new Response(chunk({ choices: [{ delta: { content: '前文' } }] }) + chunk(bad)));
  expect(await safeFailure(manager.streamText({ ...prompt, onDelta: d => seen.push(d) })))
    .toMatchObject({ code: 'invalid_api_key', retryable: false, status: 401 });
  expect(seen).toEqual(['前文']);
});

it('选项内嵌错误先于同帧正文处理，保留额度和限流的不同重试语义', async () => {
  await store.saveApiKeyConfig({ baseUrl, model, apiKey });
  await store.updateSettings({ providerMode: 'api-key' });
  const delta = vi.fn();
  for (const code of ['insufficient_quota', 'rate_limit_exceeded']) {
    const choice = { finish_reason: 'error', error: { code, message: echo }, message: { content: echo }, delta: { content: echo } };
    const body = { choices: [choice] };
    fetchImpl.mockResolvedValueOnce(Response.json(body))
      .mockResolvedValueOnce(new Response('data: ' + JSON.stringify(body) + '\n\n'));
    for (const request of [() => manager.testApiKeyConnection(), () => manager.streamText({ ...prompt, onDelta: delta })]) {
      expect(await safeFailure(request())).toMatchObject({ code, status: 429, retryable: code === 'rate_limit_exceeded' });
    }
  }
  expect(delta).not.toHaveBeenCalled();
});

it('网络、代理异常和损坏的 JSON 不回传请求信息', async () => {
  const input = { baseUrl, model, apiKey };
  for (const request of [() => manager.listApiKeyModels(input), () => manager.testApiKeyConnection(input)]) {
    fetchImpl.mockRejectedValueOnce(new Error(echo));
    expect(await safeFailure(request())).toMatchObject({ code: 'network_error', retryable: true });
    fetchImpl.mockResolvedValueOnce(new Response(echo, { headers: { 'content-type': 'application/json' } }));
    expect((await safeFailure(request())).retryable).toBe(true);
  }
});

it('代理配置失败不暴露认证信息，也不继续用原连接发送请求', async () => {
  const proxyManager = new ProxyManager({
    applyDispatcher: false, readSystemProxy: async () => { throw new Error(echo); },
  });
  const ai = new AIProviderManager({ settingsStore: store, secretDir: dir, encryption, chatgptClient: null, fetchImpl, proxyManager });
  const input = { baseUrl, model, apiKey };
  for (const request of [() => ai.listApiKeyModels(input), () => ai.testApiKeyConnection(input), () => ai.streamText(prompt)]) {
    expect(await safeFailure(request())).toMatchObject({ code: 'proxy_error', retryable: true });
  }
  expect(fetchImpl).not.toHaveBeenCalled();
});

// Exercise Express and SQLite without listening on a port or making any network requests.
function call(app: ReturnType<typeof createApp>, method: string, path: string, body: unknown) {
  const req = new IncomingMessage(new Socket());
  const payload = Buffer.from(JSON.stringify(body));
  req.method = method;
  req.url = '/api/' + path;
  req.headers = {
    host: '127.0.0.1:4310', origin: 'http://127.0.0.1:4310',
    'content-type': 'application/json', 'content-length': String(payload.length),
  };
  req.push(payload);
  req.push(null);
  const res = new ServerResponse(req);
  return new Promise<{ status: number; text: string }>(resolve => {
    let text = '';
    res.write = chunk => { text += String(chunk); return true; };
    res.end = (chunk?: unknown) => {
      if (chunk) text += String(chunk);
      resolve({ status: res.statusCode, text });
      return res;
    };
    app(req, res);
  });
}

it('保存、测试和列表接口保留本机选择，生成失败不污染前端事件、重开的书和后续请求', async () => {
  let books = new BookStore(dir);
  const app = () => createApp({ port: 4310, bookStore: books, settingsStore: store, aiProvider: manager });
  try {
    const save = (body: unknown) => call(app(), 'PUT', 'settings/apikey', body);
    expect((await save({ baseUrl, model })).status).toBe(400);
    fetchImpl.mockResolvedValueOnce(Response.json({ data: [{ id: model }] }));
    for (const action of ['models', 'test']) {
      expect((await call(app(), 'POST', 'settings/apikey/' + action, local)).status).toBe(200);
    }
    expect(JSON.parse((await save(local)).text).apiKey.localOllama).toBe(true);
    expect((await call(app(), 'PUT', 'settings/provider', { providerMode: 'api-key' })).status).toBe(200);
    expect((await manager.streamText(prompt)).text).toBe('OK');
    for (const [, init] of fetchImpl.mock.calls) expect(new Headers(init?.headers).has('authorization')).toBe(false);
    expect((await save({ baseUrl, model, apiKey })).status).toBe(200);
    const book = await books.createBook({ title: '演示', overview: '示例', chapters: [{ title: '第一章', summary: '示例', keyConcepts: [] }] });
    const path = 'books/' + book.id + '/chapters/' + book.chapters[0]!.id + '/generate';
    fetchImpl.mockClear().mockImplementation(async () => Response.json({ error: { message: echo } }, { status: 401 }));
    const first = await call(app(), 'POST', path, {});
    expect(first.text).toContain('invalid_api_key');
    books.close();
    books = new BookStore(dir);
    const reopened = await books.getBook(book.id);
    expect(reopened?.chapters[0]?.errorMessage).toContain('认证');
    const second = await call(app(), 'POST', path, { regenerate: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const bodies = fetchImpl.mock.calls.map(([, init]) => init?.body);
    expect(JSON.stringify([first, reopened, second, bodies])).not.toMatch(/upstream-echo|fixture-private|proxy-pass/);
  } finally {
    books.close();
  }
});

it('刷新 ChatGPT 模型列表时不替换暂时缺失的原选择', async () => {
  const account = {
    getSession: async () => ({status:'connected', sharing:true}),
    listModels: async () => [{slug:'another', displayName:'Another'}],
  } as ChatGPTClient;
  await store.updateSettings({chatgptModel:model});
  await provider(store, account).listChatGPTModels();
  expect((await store.getSettings()).chatgptModel).toBe(model);
});

it.runIf(Boolean(accountModule))('ChatGPT 套餐额度不足提示管理入口，保留原错误码', async () => {
  const code = 'subscription_sharing_usage_limit_exceeded';
  const failure = Reflect.construct(accountModule!.ChatGPTError, [code, 'limit', false, 429]);
  const account = { streamResponse: async () => { throw failure; } } as ChatGPTClient;
  await store.updateSettings({ chatgptModel: model });
  const error = await safeFailure(provider(store, account).streamText(prompt));
  expect(error).toMatchObject({ code, retryable: false, status: 429 });
  expect(error.message).toMatch(/ChatGPT.*额度.*管理/);
});
