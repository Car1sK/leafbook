import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import express from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiRequestError, buildLoopbackAllowlist, createLocalApiGuard } from '../src/http/security.js';
import { mountUpdates, type UpdateOptions } from '../src/http/updates.js';
import type { UpdateStatus } from '../src/shared/updates.js';

const api = 'https://api.github.com/repos/Car1sK/leafbook/releases/latest';
const releases = 'https://github.com/Car1sK/leafbook/releases';
const version = '0.10.0';
const filename = 'LeafBook-' + version + '-Windows-x64-Setup.exe';
const url = releases + '/download/v' + version + '/' + filename;
const bytes = Buffer.from('模拟安装文件');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const asset = {
  name: filename,
  size: bytes.length,
  digest: 'sha256:' + sha256,
  browser_download_url: url,
  state: 'uploaded',
};
const release = {
  tag_name: 'v' + version,
  draft: false,
  prerelease: false,
  assets: [asset],
  body: '## 新版\n\n修复**阅读**问题。[详情](https://example.invalid)\n\n<script>ignore()</script>',
};

const servers: ReturnType<typeof createServer>[] = [];
const expectClean = () =>
  vi.waitFor(() => {
    expect(readdirSync('.').filter((name) => name.startsWith('leafbook-update-'))).toEqual([]);
  });

beforeEach(() => {
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, process.cwd());
});
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await expectClean();
});

async function setup(options: UpdateOptions = {}) {
  const upstream = vi.fn<typeof fetch>(async () => Response.json(release));
  const app = express();
  const server = createServer(app);
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  app.use('/api', createLocalApiGuard(buildLoopbackAllowlist(port, [5173])));
  mountUpdates(app, { fetch: upstream, platform: 'win32', arch: 'x64', version: '0.9.9', ...options });
  app.use('/api', apiRequestError);
  const origin = 'http://127.0.0.1:' + port;
  function send(action = '', data?: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) {
    const path = '/api/updates' + (action ? '/' + action : '');
    const req = request(origin + path, {
      method: action ? 'POST' : 'GET',
      signal,
      headers: {
        ...(action && { origin, 'x-leafbook-update': action }),
        ...(data !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
    });
    req.end(JSON.stringify(data));
    return once(req, 'response').then(async ([res]) => {
      const body = await buffer(res);
      return { status: res.statusCode, headers: res.headers, body, json: () => JSON.parse(body.toString()) };
    });
  }
  const check = () => send('check');
  const state = async (): Promise<UpdateStatus> => (await send()).json();
  return { upstream, send, check, state, origin };
}

it('本机读取安装版本，不会触发网络请求', async () => {
  const { state, upstream } = await setup({ version: undefined });
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  expect(await state()).toMatchObject({
    currentVersion: pkg.version,
    latestVersion: null,
    checkedAt: null,
    updateAvailable: false,
    assets: [],
    githubReleaseUrl: releases + '/latest',
  });
  expect(upstream).not.toHaveBeenCalled();
});

it('本机同源请求须带对应动作，支持保留原始 Host 的 Vite 代理；对外只发固定公开信息', async () => {
  const { send, upstream, origin, state } = await setup();
  const blocked: Record<string, string>[] = [
    { origin: '' },
    { origin: 'http://localhost:5173' },
    { origin: 'https://example.invalid' },
    { 'x-leafbook-update': 'other' },
    { 'sec-fetch-site': 'cross-site' },
    { host: 'example.invalid', origin: 'http://example.invalid' },
    { referer: 'https://example.invalid/' },
  ];
  for (const action of ['check', 'download']) {
    for (const headers of blocked) expect((await send(action, {}, headers)).status).toBe(403);
  }
  expect((await send('', undefined, { origin: origin + '.invalid' })).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
  const response = await send('check', undefined, {
    host: 'localhost:5173',
    origin: 'http://localhost:5173',
    referer: 'http://localhost:5173/private-book',
    authorization: 'Bearer private-token',
    cookie: 'private-id',
    'user-agent': 'private-computer',
  });
  expect(response.status).toBe(200);
  expect(response.json()).toMatchObject({
    currentVersion: '0.9.9',
    platform: 'win32',
    arch: 'x64',
    latestVersion: version,
    checkedAt: expect.any(String),
    updateAvailable: true,
    githubReleaseUrl: releases + '/tag/v' + version,
    summary: '新版\n修复阅读问题。详情',
    assets: [{ filename, size: bytes.length, sha256, format: 'exe' }],
  });
  expect(await state()).toEqual(response.json());
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(upstream.mock.calls[0]?.[0]).toBe(api);
  const init = upstream.mock.calls[0]?.[1];
  expect(init).toMatchObject({ credentials: 'omit', redirect: 'manual' });
  expect(init?.body).toBeUndefined();
  expect(JSON.stringify([...new Headers(init?.headers)])).not.toMatch(
    /private|0\.9\.9|win32|x64|cookie|authorization/i,
  );
});

const windows = 'Windows-x64-Setup.exe';
const mac = 'macOS-universal.pkg';
const linuxX64 = ['Linux-amd64.deb', 'Linux-x86_64.rpm'];
const linuxArm = ['Linux-arm64.deb', 'Linux-aarch64.rpm'];

it.each([
  ['win32', 'x64', [windows]],
  ['win32', 'arm64', []],
  ['darwin', 'x64', [mac]],
  ['darwin', 'arm64', [mac]],
  ['linux', 'x64', linuxX64],
  ['linux', 'arm64', linuxArm],
  ['linux', 'ia32', []],
] as const)('%s %s 只给出本机安装包', async (platform, arch, suffixes) => {
  const { upstream, check } = await setup({ platform, arch });
  const prefix = 'LeafBook-' + version + '-';
  const assets = [windows, mac, ...linuxX64, ...linuxArm, 'Linux.exe', 'SHA256SUMS.txt'].map((suffix) => ({
    ...asset,
    name: prefix + suffix,
    browser_download_url: url.replace(windows, suffix),
  }));
  upstream.mockResolvedValueOnce(Response.json({ ...release, assets }));
  const result: UpdateStatus = (await check()).json();
  expect(result.updateAvailable).toBe(true);
  expect(result.assets.map((a) => a.filename)).toEqual(suffixes.map((s) => prefix + s));
  expect(result.assets.map((a) => a.format)).toEqual(suffixes.map((s) => s.split('.').pop()));
});

it.each(['0.10.0', '0.10.1', '1.0.0'])('GitHub 最新版不高于本机 %s 时不提供降级', async (current) => {
  const { check } = await setup({ version: current });
  expect((await check()).json()).toMatchObject({ latestVersion: version, updateAvailable: false, assets: [] });
});

it('只接受公开稳定的规范标签，拒绝缺失字段、不可安全比较的数字和重定向', async () => {
  for (const invalid of [
    { draft: true },
    { prerelease: true },
    { prerelease: undefined },
    { tag_name: '1.2.3' },
    { tag_name: 'v01.2.3' },
    { tag_name: 'v1.2.3-rc.1' },
    { tag_name: 'v1.2.3+build' },
    { tag_name: 'v9007199254740992.0.0' },
    { tag_name: 'v1.2.3/other' },
  ]) {
    const { upstream, check, state } = await setup();
    upstream.mockResolvedValueOnce(Response.json({ ...release, ...invalid }));
    expect((await check()).status, JSON.stringify(invalid)).toBe(502);
    expect((await state()).latestVersion).toBeNull();
  }
  const { upstream, check } = await setup();
  upstream.mockResolvedValueOnce(Response.redirect('https://example.invalid', 302));
  expect((await check()).status).toBe(502);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it('缺少校验值、重名、大小不符、非官方地址等异常包均不提供下载', async () => {
  for (const invalid of [
    { size: -1 },
    { size: 0 },
    { size: 0.5 },
    { size: 1024 ** 3 },
    { state: 'new' },
    { digest: null },
    { digest: sha256 },
    { digest: 'sha256:abc' },
    { name: filename + '/..' },
    { browser_download_url: url + '?invalid=1' },
    { browser_download_url: 'https://example.invalid' },
  ]) {
    const { upstream, check } = await setup();
    upstream.mockResolvedValueOnce(Response.json({ ...release, assets: [{ ...asset, ...invalid }] }));
    expect((await check()).json()).toMatchObject({ updateAvailable: true, assets: [] });
  }
  const { upstream, check } = await setup();
  upstream.mockResolvedValueOnce(Response.json({ ...release, assets: [asset, { ...asset, size: 3 }] }));
  expect((await check()).json().assets).toEqual([]);
});

it('合并同时检查，成功或断网均短暂节流，保留最近一次成功状态', async () => {
  const { upstream, check, state } = await setup();
  vi.useFakeTimers({ toFake: ['Date'] });
  const pending = Promise.withResolvers<Response>();
  upstream.mockReturnValueOnce(pending.promise);
  const both = Promise.all([check(), check()]);
  await vi.waitFor(() => expect(upstream).toHaveBeenCalled());
  expect((await state()).latestVersion).toBeNull();
  pending.resolve(Response.json(release));
  const [first, second] = await both;
  expect(first.status).toBe(200);
  expect(second.json()).toEqual(first.json());
  expect((await check()).json()).toEqual(first.json());
  expect(upstream).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 60_000);
  upstream.mockRejectedValueOnce(new Error('private-token /private-file'));
  const failed = await check();
  expect(failed.status).toBe(502);
  expect(failed.body.toString()).not.toContain('private');
  expect((await check()).status).toBe(502);
  expect(upstream).toHaveBeenCalledTimes(2);
  expect(await state()).toEqual(first.json());
  vi.setSystemTime(Date.now() + 60_000);
  upstream.mockResolvedValueOnce(Response.json({ ...release, tag_name: 'v0.9.8' }));
  expect((await check()).json()).toMatchObject({ updateAvailable: false, latestVersion: '0.9.8', assets: [] });
});

it('限制检查的响应大小及等待时间，主动取消未结束的响应体', async () => {
  for (const slow of [false, true]) {
    const { upstream, check } = await setup({ checkTimeoutMs: 75 });
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        if (!slow) controller.enqueue(new Uint8Array(1024 * 1024 + 1));
      },
      cancel,
    });
    upstream.mockResolvedValueOnce(new Response(body));
    expect((await check()).status).toBe(slow ? 504 : 502);
    expect(cancel).toHaveBeenCalled();
  }
});

const download = { version, filename, source: 'github' };
const mirror = { ...download, source: 'mirror' };

it('下载只按上次检查中的版本、文件名和限定来源匹配，不接收地址或自报校验值', async () => {
  const { send, upstream, check } = await setup();
  expect((await send('download', download)).status).toBe(409);
  await check();
  for (const change of [
    { url },
    { source: url },
    { source: 'local' },
    { source: undefined },
    { sha256 },
    { size: 1 },
  ])
    expect((await send('download', { ...download, ...change })).status).toBe(400);
  for (const change of [
    { filename: url },
    { filename: '../' + filename },
    { version: '0.9.9' },
    { filename: filename.replace(windows, mac) },
  ])
    expect((await send('download', { ...download, ...change })).status).toBe(409);
  expect((await send('download', download, { 'content-type': 'text/plain' })).status).toBe(415);
  expect((await send('download', { url: 'a'.repeat(4096) })).status).toBe(413);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it('官方文件允许 GitHub 的资产跳转，下载只发固定请求头，验证后返回附件', async () => {
  const { send, check, upstream } = await setup();
  await check();
  const cdn = 'https://release-assets.githubusercontent.com/github-production-release-asset/1/a?sig=abc';
  upstream.mockResolvedValueOnce(Response.redirect(cdn, 302)).mockResolvedValueOnce(
    new Response(bytes, {
      headers: { 'content-length': String(bytes.length), 'set-cookie': 'private-source' },
    }),
  );
  const result = await send('download', download, {
    cookie: 'private-cookie',
    authorization: 'Bearer private-token',
  });
  expect(result.status).toBe(200);
  expect(result.body).toEqual(bytes);
  expect(result.headers['content-disposition']).toBe('attachment; filename="' + filename + '"');
  expect(result.headers['content-length']).toBe(String(bytes.length));
  expect(result.headers['content-type']).toBe('application/octet-stream');
  expect(result.headers['set-cookie']).toBeUndefined();
  expect(upstream.mock.calls.map((c) => c[0])).toEqual([api, url, cdn]);
  for (const [, init] of upstream.mock.calls) {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'manual' });
    expect(JSON.stringify([...new Headers(init?.headers)])).not.toMatch(/private|cookie|authorization/i);
  }
});

it('仅用户选镜像时走固定镜像，正确文件通过，损坏时不释放任何文件字节，明确可选官方', async () => {
  const { send, check, upstream } = await setup();
  await check();
  const bad = Buffer.from(bytes);
  bad[0] = 0;
  upstream.mockResolvedValueOnce(new Response(bad)).mockResolvedValueOnce(new Response(bytes));
  const rejected = await send('download', mirror);
  expect(rejected.status).toBe(502);
  expect(rejected.headers['content-disposition']).toBeUndefined();
  expect(rejected.json().error.message).toMatch(/校验.*官方/);
  expect((await send('download', mirror)).body).toEqual(bytes);
  const via = 'https://gh-proxy.com/' + url;
  expect(upstream.mock.calls.map((c) => c[0])).toEqual([api, via, via]);
});

it('官方与镜像均拒绝任意跳转，官方请求不能切换到镜像，限制跳转次数', async () => {
  const { check, upstream, send } = await setup();
  await check();
  const cdn = 'release-assets.githubusercontent.com';
  for (const location of [
    'https://example.invalid/',
    'https://127.0.0.1/',
    'https://github.com/other/file',
    'https://gh-proxy.com/' + url,
    'http://' + cdn,
    'https://private@' + cdn,
    'https://' + cdn + ':1234',
    'https://' + cdn + '.example.invalid/',
    'blob:https://' + cdn + '/test',
  ]) {
    upstream.mockClear().mockResolvedValueOnce(Response.redirect(location, 302));
    const result = await send('download', download);
    expect(result.status).toBe(502);
    expect(upstream, location).toHaveBeenCalledTimes(1);
    expect(result.body.toString()).not.toContain(location);
  }
  upstream.mockClear().mockResolvedValueOnce(Response.redirect('https://example.invalid', 307));
  expect((await send('download', mirror)).json().error.message).toMatch(/官方/);
  expect(upstream).toHaveBeenCalledTimes(1);
  upstream.mockClear().mockImplementation(async () => Response.redirect('https://' + cdn + '/loop', 301));
  expect((await send('download', download)).status).toBe(502);
  expect(upstream).toHaveBeenCalledTimes(4);
});

it('拒绝截断、长度欺骗、超量、非完整响应或校验不符的官方文件，外部错误不回显', async () => {
  const { check, upstream, send } = await setup();
  await check();
  const cancel = vi.fn();
  const oversized = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.concat([bytes, bytes]));
    },
    cancel,
  });
  for (const response of [
    new Response(bytes.subarray(1)),
    new Response(bytes, { headers: { 'content-length': '1' } }),
    new Response(oversized),
    new Response(bytes, { status: 206 }),
    new Response(Buffer.alloc(bytes.length)),
    new Response('private service failure', { status: 500 }),
  ]) {
    upstream.mockResolvedValueOnce(response);
    const result = await send('download', download);
    expect(result.status).toBe(502);
    expect(result.headers['content-disposition']).toBeUndefined();
    expect(result.json().error.message).not.toContain('private');
  }
  expect(cancel).toHaveBeenCalled();
  upstream.mockRejectedValueOnce(new Error('private timeout /private-file'));
  const failure = await send('download', mirror);
  expect(failure.json().error.message).toContain('官方');
  expect(failure.body.toString()).not.toContain('private');
});

it('镜像响应中途超时可取消，不透传任何字节，不自动换源', async () => {
  const { check, upstream, send } = await setup({ downloadTimeoutMs: 100 });
  await check();
  const cancel = vi.fn();
  upstream.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
        },
        cancel,
      }),
    ),
  );
  const result = await send('download', mirror);
  expect(result.status).toBe(504);
  expect(result.json().error.message).toMatch(/超时.*官方/);
  expect(cancel).toHaveBeenCalled();
  expect(upstream).toHaveBeenCalledTimes(2);
});

it('只允许一个下载，浏览器断开时取消上游读取、清理并释放名额', async () => {
  const { check, upstream, send } = await setup();
  await check();
  const client = new AbortController();
  const cancel = vi.fn();
  upstream.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 1));
        },
        cancel,
      }),
    ),
  );
  const pending = send('download', download, {}, client.signal);
  await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(2));
  expect((await send('download', mirror)).status).toBe(409);
  expect(upstream).toHaveBeenCalledTimes(2);
  client.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
  expect(upstream.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  await expectClean();
  upstream.mockResolvedValueOnce(new Response(bytes));
  expect((await send('download', download)).body).toEqual(bytes);
});

it('默认走全局 fetch，不绕开项目代理；更新撤回后旧的下载选择失效', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(release))
    .mockResolvedValueOnce(new Response(bytes))
    .mockResolvedValueOnce(Response.json({ ...release, assets: [{ ...asset, digest: null }] }));
  vi.stubGlobal('fetch', request);
  try {
    const { check, send } = await setup({ fetch: undefined });
    vi.useFakeTimers({ toFake: ['Date'] });
    await check();
    expect((await send('download', download)).body).toEqual(bytes);
    await expectClean();
    expect(request.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
    vi.setSystemTime(Date.now() + 60_000);
    expect((await check()).json().assets).toEqual([]);
    expect((await send('download', download)).status).toBe(409);
    expect((await send('download', mirror)).status).toBe(409);
    expect(request.mock.calls.map((c) => c[0])).toEqual([api, url, api]);
    for (const [, init] of request.mock.calls) expect(init).not.toHaveProperty('dispatcher');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('耗时下载可观察已接收字节；验证通过后连续切换下载源无需等待', async () => {
  const { check, upstream, origin, send } = await setup();
  await check();
  let finish!: () => void;
  upstream.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(bytes.subarray(0, 4));
          finish = () => {
            c.enqueue(bytes.subarray(4));
            c.close();
          };
        },
      }),
    ),
  );
  const inProgress = send('download', download);
  const progress = async () => (await fetch(origin + '/api/updates/progress')).json();
  try {
    await vi.waitFor(async () => expect(await progress()).toMatchObject({ received: 4, total: bytes.length }));
  } finally {
    finish();
  }
  expect((await inProgress).body).toEqual(bytes);
  expect(await progress()).toEqual({ received: 0, total: 0 });
  upstream.mockResolvedValueOnce(new Response(bytes));
  expect((await send('download', mirror)).body).toEqual(bytes);
});

it('跨多个读取块的安装包收到最后一个字节后可立即换源，不必等待额外的文件读取', async () => {
  const { send, check, upstream, state } = await setup();
  const payload = Buffer.alloc(128 * 1024, 7);
  payload[payload.length - 1] = 9;
  const digest = 'sha256:' + createHash('sha256').update(payload).digest('hex');
  upstream.mockResolvedValueOnce(Response.json({ ...release, assets: [{ ...asset, size: payload.length, digest }] }));
  await check();
  expect((await state()).assets[0]?.size).toBe(payload.length);
  for (const source of [download, mirror, download]) {
    upstream.mockResolvedValueOnce(new Response(payload));
    const response = await send('download', source);
    expect(response.status).toBe(200);
    expect(response.body.equals(payload)).toBe(true);
  }
});

it('持续有进度的慢速下载不会被空闲超时误杀，停住的响应会放弃', async () => {
  const { send, check, upstream } = await setup({ downloadIdleMs: 250 });
  await check();
  upstream.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 2));
          setTimeout(() => controller.enqueue(bytes.subarray(2, 5)), 150);
          setTimeout(() => {
            controller.enqueue(bytes.subarray(5));
            controller.close();
          }, 300);
        },
      }),
    ),
  );
  expect((await send('download', download)).body).toEqual(bytes);
  const cancel = vi.fn();
  upstream.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(bytes.subarray(0, 5));
        },
        cancel,
      }),
    ),
  );
  const result = await send('download', download);
  expect(result.status).toBe(504);
  expect(cancel).toHaveBeenCalledOnce();
});
