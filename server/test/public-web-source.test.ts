import { once } from 'node:events';
import { smallPdf } from './pdf-fixture.js';
import { createServer } from 'node:http';
import net, { type AddressInfo, type TcpNetConnectOpts } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { assertSafePublicUrl, fetchWebSource, isPrivateOrLoopbackIp } from '../src/ai/source-context.js';
import { discoverAuthoritativeSources } from '../src/ai/source-discovery.js';
import { requestSearchUrls } from '../src/ai/web-search.js';
import { ProxyManager } from '../src/http/proxy.js';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ lookup }));
const ipv4 = { address: '93.184.216.34', family: 4 };
const ipv6 = { address: '2606:4700:4700::1111', family: 6 };
const local = { address: '127.0.0.1', family: 4 };
const page = '<title>讲义</title><p>这是一份公开的课程资料，包含足够长的正文内容。</p>';
const html = () => new Response(page, { headers: { 'Content-Type': 'text/html' } });
const get = vi.fn<typeof fetch>();
const entry = 'https://course.example.org/notes';
const redirect = (location: string) => new Response('moving', { status: 302, headers: { location } });

beforeEach(() => {
  lookup.mockReset().mockResolvedValue([ipv4, ipv6]);
  get.mockReset().mockImplementation(async () => html());
  vi.stubGlobal('fetch', get);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('只允许公网单播地址，区分完整和压缩的 IPv6，特殊地址不进入连接层', async () => {
  for (const ip of [
    '0.1.2.3',
    '10.1.1.1',
    '100.64.1.2',
    '127.0.0.1',
    '169.254.1.1',
    '172.31.0.2',
    '192.0.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.0.1',
    '198.18.0.1',
    '198.19.255.255',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '0:0:0:0:0:0:0:1',
    '::ffff:127.0.0.1',
    '0:0:0:0:0:ffff:7f00:1',
    '::7f00:1',
    '64:ff9b::7f00:1',
    '100::1',
    'fc00::a',
    'fe80::1',
    'febf::1',
    'fec0::1',
    'ff02::1',
    '2001::1',
    '2001:db8::1',
    '2002:7f00:1::1',
    '3fff::1',
  ]) {
    expect(isPrivateOrLoopbackIp(ip), ip).toBe(true);
    await expect(fetchWebSource('http://' + (net.isIPv6(ip) ? '[' + ip + ']' : ip))).rejects.toThrow();
  }
  expect(get).not.toHaveBeenCalled();
  for (const ip of [ipv4.address, ipv6.address, '172.32.0.1', '2001:4860:4860::8888']) {
    expect(isPrivateOrLoopbackIp(ip), ip).toBe(false);
    const url = 'https://' + (net.isIPv6(ip) ? '[' + ip + ']' : ip) + '/';
    expect((await assertSafePublicUrl(url)).href).toBe(url);
  }
  expect(lookup).not.toHaveBeenCalled();
});

it('拒绝带凭据的网址、内部名称、混合解析与解析失败，不回显凭据或系统错误', async () => {
  for (const address of [
    'file:///private',
    'http://localhost.',
    'https://a.localhost',
    'http://printer',
    'http://server.internal.',
    'http://service.local',
    'https://office.lan',
    'https://home.arpa',
    'https://router.home.arpa',
    'http://127.1',
    'http://2130706433',
    'https://reader:private-marker@course.example.org/',
    'https://reader@course.example.org/',
  ]) {
    await expect(fetchWebSource(address)).rejects.toThrow(/^(?!.*private-marker)/);
  }
  expect(lookup).not.toHaveBeenCalled();
  lookup
    .mockResolvedValueOnce([ipv4, local])
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error('private-marker'));
  for (let index = 0; index < 3; index++) {
    await expect(fetchWebSource(entry)).rejects.toThrow(/^(?!.*private-marker)/);
  }
  expect(get).not.toHaveBeenCalled();
});

it('网页 PDF 的名称允许普通百分号和加号，异常字符不会混入标题', async () => {
  const doc=smallPdf('BT /F1 12 Tf 40 600 Td (A short lesson with enough text to check a PDF filename) Tj ET');
  for (const [path, title] of [['lesson%00A.pdf','lessonA.pdf'],['Part+100%.pdf','Part+100%.pdf'],['%2500.pdf','%00.pdf']]) {
    get.mockResolvedValueOnce(new Response(new Uint8Array(doc),{headers:{'content-type':'application/pdf'}}));
    expect(await fetchWebSource(entry + '/' + path)).toMatchObject({title,pageCount:1});
  }
});

it('每次跳转重新验证地址、解析和权威来源，丢弃中间响应，最后一页才可入书', async () => {
  const accept = vi.fn((url: string) => new URL(url).hostname === 'course.example.org');
  const first = redirect('/lesson');
  get.mockResolvedValueOnce(first);
  expect(await fetchWebSource(entry, undefined, undefined, accept)).toMatchObject({
    title: '讲义',
    origin: 'https://course.example.org/lesson',
    content: expect.stringContaining('公开的课程资料'),
  });
  expect(first.bodyUsed).toBe(true);
  expect(accept).toHaveBeenCalledTimes(2);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(get.mock.calls.every(([, init]) => init?.redirect === 'manual')).toBe(true);
  get.mockClear();
  for (const location of [
    'http://[::1]/',
    '//reader:private-marker@course.example.org/',
    'file:///local',
    'http://[bad',
  ]) {
    get.mockResolvedValueOnce(redirect(location));
    await expect(fetchWebSource(entry)).rejects.toThrow(/^(?!.*private-marker)/);
  }
  get.mockResolvedValueOnce(redirect('https://other.example.org/'));
  await expect(fetchWebSource(entry, undefined, undefined, accept)).rejects.toThrow(/来源/);
  lookup.mockResolvedValueOnce([ipv4]).mockResolvedValueOnce([local]);
  get.mockResolvedValueOnce(redirect('/other'));
  await expect(fetchWebSource(entry)).rejects.toThrow();
  expect(get).toHaveBeenCalledTimes(6);
});

it('重定向次数受限，缺少地址、远端错误和取消均有明确反馈', async () => {
  get.mockImplementation(async () => redirect('/loop'));
  await expect(fetchWebSource(entry)).rejects.toThrow(/跳转|重定向/);
  expect(get).toHaveBeenCalledTimes(4);
  get.mockResolvedValueOnce(new Response(null, { status: 302 }));
  await expect(fetchWebSource(entry)).rejects.toThrow(/跳转|重定向/);
  get.mockResolvedValueOnce(new Response('private-marker', { status: 404 }));
  await expect(fetchWebSource(entry)).rejects.toThrow(/HTTP 404/);
  get.mockRejectedValueOnce(new Error('private-marker'));
  await expect(fetchWebSource(entry)).rejects.toThrow(/^无法连接目标网页/);
  get.mockClear();
  await expect(fetchWebSource(entry, undefined, AbortSignal.abort())).rejects.toThrow(/取消/);
  const controller = new AbortController();
  const pending = Promise.withResolvers<(typeof ipv4)[]>();
  lookup.mockReturnValueOnce(pending.promise);
  const request = fetchWebSource(entry, undefined, controller.signal);
  controller.abort();
  await expect(request).rejects.toThrow(/取消/);
  pending.resolve([ipv4]);
  await pending.promise;
  expect(get).not.toHaveBeenCalled();
});

it('资料发现与付费搜索保留各自的请求入口，只有公开候选网页经过抓取验证', async () => {
  const doc = 'https://docs.python.org/3/library/pathlib.html';
  const api = vi.fn<typeof fetch>(async () => Response.json({}));
  const search = vi.fn<typeof fetch>(async () =>
    Response.json({ results: [{ url: doc }, { url: doc + '?redirect' }] }),
  );
  get.mockImplementation(async url =>
    String(url) === doc ? new Response('Pathlib lesson. '.repeat(30)) : redirect('http://localhost/'),
  );
  const result = await discoverAuthoritativeSources({
    title: 'pathlib',
    fetchImpl: api,
    supplementalSearch: (query, signal) => requestSearchUrls('deepseek', 'fixture', query, signal, search),
  });
  expect(result.candidates.map(c => c.url)).toEqual([doc]);
  expect(api).toHaveBeenCalledTimes(2);
  expect(search).toHaveBeenCalledTimes(1);
  for (const [, options] of [...api.mock.calls, ...search.mock.calls]) {
    expect(options?.redirect).toBe('error');
    expect(options).not.toHaveProperty('dispatcher');
  }
  expect(get).toHaveBeenCalledTimes(2);
  for (const [, options] of get.mock.calls) {
    expect(options).toHaveProperty('dispatcher');
    expect(new Headers(options?.headers).has('authorization')).toBe(false);
  }
});

it('直连与系统代理例外只连接本次验证的地址，代理接收原始目标，抓取不改全局代理', async () => {
  const seen: Array<[string | undefined, string | undefined]> = [];
  const server = createServer((req, res) => {
    seen.push([req.headers.host, req.url]);
    res.end(page);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const manager = new ProxyManager({
    readSystemProxy: async () => ({
      enabled: true,
      httpProxy: 'http://127.0.0.1:' + port,
      noProxy: 'direct.example.org',
    }),
  });
  // 在创建套接字前截获所有连接，记录真正传给 Node 的解析函数。流量全部留在本地。
  const connect = net.connect;
  const attempts: TcpNetConnectOpts[] = [];
  const sockets = vi.spyOn(net, 'connect').mockImplementation(((opts: TcpNetConnectOpts) => {
    attempts.push(opts);
    return connect({ host: '127.0.0.1', port });
  }) as typeof net.connect);
  vi.unstubAllGlobals();
  try {
    await manager.configure('direct');
    await fetchWebSource('http://direct.example.org/first');
    await manager.configure('system');
    await fetchWebSource('http://direct.example.org/second');
    await fetchWebSource('http://course.example.org/proxied');
    await fetch('http://course.example.org/still-proxied').then(r => r.text());
    expect(seen).toEqual([
      ['direct.example.org', '/first'],
      ['direct.example.org', '/second'],
      ['course.example.org', 'http://course.example.org/proxied'],
      ['course.example.org', 'http://course.example.org/still-proxied'],
    ]);
    expect(lookup).toHaveBeenCalledTimes(3);
    for (const opts of attempts.slice(0, 2)) {
      expect(opts.host).toBe('direct.example.org');
      expect(opts.lookup).toBeTypeOf('function');
      for (const all of [true, false]) {
        const result = await new Promise((resolve, reject) =>
          opts.lookup!(opts.host!, { all }, (err, value, family) => {
            if (err) reject(err);
            else resolve(all ? value : { address: value, family });
          }),
        );
        expect(result).toEqual(all ? [ipv4, ipv6] : ipv4);
      }
    }
    expect(lookup).toHaveBeenCalledTimes(3);
  } finally {
    sockets.mockRestore();
    server.closeAllConnections();
    server.close();
    await manager.close();
  }
});
