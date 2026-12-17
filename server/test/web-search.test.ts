import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CredentialEncryption } from '../src/shared/account.js';
import { streamResponse, withAccount } from './account-fixture.js';
import { SettingsStore } from '../src/storage/settings-store.js';
import { requestSearchUrls, selectedSearch } from '../src/ai/web-search.js';
import { discoverAuthoritativeSources } from '../src/ai/source-discovery.js';

it('DeepSeek 只按前 128 个字符搜索，返回候选网址，不采用摘要或网页正文', async () => {
  const signal = new AbortController().signal;
  const title = '课'.repeat(127) + '📚';
  const url = 'https://docs.python.org/3/library/pathlib.html';
  const found = await requestSearchUrls('deepseek', 'fixture', title + ' · 书名', signal, async (address, init) => {
    expect(address).toBe('https://api.deepseek.com/v1/tools/search');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', signal });
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer fixture');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({ query: title, count: 8, need_content: false });
    return Response.json({ results: [{ url, summary: '不能作为引文', content: '需要另行核验的原文' }] });
  });
  expect(found).toEqual([url]);
  await expect(requestSearchUrls('deepseek', 'fixture', '无匹配', signal,
    async () => Response.json({ results: [] }))).resolves.toEqual([]);
});

it('搜索密钥分别绑定固定服务，关闭后不搜索，交换密文时拒绝错发', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'study-search-'));
  const encryption: CredentialEncryption = {
    id: 'test', isAvailable: () => true,
    encrypt: plain => Buffer.from(plain).reverse(),
    decrypt: cipher => Buffer.from(cipher).reverse().toString('utf8'),
  };
  try {
    const settings = new SettingsStore(directory, encryption);
    const ai = { searchWeb: vi.fn().mockResolvedValue([]) };
    expect(await selectedSearch(settings, ai)).toBeUndefined();
    const url = 'https://docs.python.org/3/library/pathlib.html';
    const requests: string[] = [];
    const fake: typeof fetch = async (address, init) => {
      const service = new URL(String(address)).hostname.split('.')[1];
      requests.push(String(address));
      const body = JSON.parse(String(init?.body));
      expect(body.query).toEqual('pathlib');
      expect(body.count ?? body.max_results).toBe(8);
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).get('Authorization')).toEqual('Bearer fixture-' + service);
      return Response.json(service === 'bocha' ? { code: 200, data: { webPages: { value: [{ url }] } } } : { results: [{ url }] });
    };
    for (const provider of ['tavily', 'deepseek', 'bocha'] as const) {
      await expect(settings.updateSearch({ provider })).rejects.toThrow(/密钥/);
      const info = await settings.updateSearch({ provider, apiKey: 'fixture-' + provider });
      expect(JSON.stringify(info)).not.toContain('fixture-');
      expect(info.configured[provider]).toBe(true);
      const search = (await selectedSearch(settings, ai, fake))!;
      expect(await search('pathlib', new AbortController().signal)).toEqual([url]);
    }
    expect(requests).toEqual(['https://api.tavily.com/search', 'https://api.deepseek.com/v1/tools/search', 'https://api.bocha.cn/v1/web-search']);
    const path = join(directory, 'search.enc.json');
    const file = await readFile(path, 'utf8');
    expect(file).not.toContain('fixture-');
    const state = JSON.parse(file);
    state.keys.bocha = state.keys.tavily;
    await writeFile(path, JSON.stringify(state));
    await expect(settings.resolveSearchKey('bocha')).rejects.toThrow(/不匹配/);
    await settings.deleteSearchKey('bocha');
    expect(await settings.getSearchConfig()).toEqual({ provider: 'off', configured: { deepseek: true, tavily: true, bocha: false } });
    await settings.updateSearch({ provider: 'chatgpt' });
    const search = (await selectedSearch(settings, ai))!;
    await search('pathlib', new AbortController().signal);
    expect(ai.searchWeb).toHaveBeenCalledTimes(1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('搜索只交出主题，下载核实后才纳入资料，失败时保留已有渠道并隐藏供应方响应', async () => {
  const signal = new AbortController().signal;
  await expect(requestSearchUrls('bocha', 'fixture', 'query', signal,
    async () => new Response('provider private details', { status: 401 }))).rejects.toThrow(/搜索服务/);
  const fetched: string[] = [];
  const query = vi.fn().mockResolvedValue([
    'https://unknown.example/missing', 'https://docs.python.org/one', 'https://docs.python.org/one#dupe',
    'https://docs.python.org/short',
  ]);
  const fields = { title: 'pathlib', goal: 'private intention', background: 'private local material' };
  const result = await discoverAuthoritativeSources({
    ...fields, primaryOnly: true,
    supplementalSearch: query, fetchImpl: async () => { throw new Error('no network'); },
    webFetcher: async url => {
      fetched.push(url);
      return { title: 'pathlib', content: url.endsWith('/short') ? 'short' : 'lesson '.repeat(100), origin: url };
    },
  });
  expect(query.mock.calls[0]![0]).toBe('pathlib');
  expect(fetched.filter(x => x.endsWith('/one'))).toHaveLength(1);
  expect(fetched.every(s => !s.includes('unknown.example'))).toBe(true);
  expect(result.candidates.map(c => c.url)).toContain('https://docs.python.org/one');
  expect(result.candidates.every(c => !c.url.endsWith('/short'))).toBe(true);
  const failure = await discoverAuthoritativeSources({
    title: 'Python', primaryOnly: true,
    supplementalSearch: async () => { throw new Error('provider private details'); },
    fetchImpl: async () => { throw new Error('no network'); },
    webFetcher: async url => ({ title: 'Python', content: 'Python tutorial '.repeat(100), origin: url }),
  });
  expect(failure.notice).toContain('搜索服务');
  expect(failure.notice).not.toContain('private');
  expect(failure.candidates.length).toBeGreaterThan(0);
});

withAccount('账号通道仅在主动搜索时传入工具，从独立完成事件中提取网址，拒绝模型正文中的虚构网址', async () => {
  const source = 'https://docs.python.org/3/';
  const bodies: Array<Record<string, unknown>> = [];
  const events = [
    { type: 'response.output_item.done', item: { type: 'web_search_call', status: 'completed',
      action: { type: 'search', sources: [{ type: 'url', url: source }] } } },
    { type: 'response.output_text.delta', delta: 'https://example.invalid/invented' },
    { type: 'response.completed', response: { output: [] } },
  ];
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  try {
    const signal = new AbortController().signal;
    const options = { input: 'public', model: 'test' };
    expect((await streamResponse('test', options, signal)).webSources).toBeUndefined();
    expect((await streamResponse('test', { ...options, webSearch: true }, signal)).webSources).toEqual([source]);
    expect(bodies[0]?.tools).toBeUndefined();
    expect(bodies[1]?.tools).toEqual([{ type: 'web_search' }]);
  } finally { vi.unstubAllGlobals(); }
});
