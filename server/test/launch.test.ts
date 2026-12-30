import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer as localServer } from 'node:http';
import { publishEndpoint, runningPort } from '../src/launch.js';
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BookStore } from '../src/storage/book-store.js';

let root: string;
const children = new Set<ChildProcess>();

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'study-book-launch-'));
  await mkdir(join(root, 'settings'));
  await writeFile(join(root, 'settings', 'settings.json'), JSON.stringify({ proxyMode: 'direct' }));
});

async function stop(child: ChildProcess) {
  if (!children.has(child)) return;
  const closed = once(child, 'close');
  child.kill('SIGKILL');
  await closed;
}

afterEach(async () => {
  await Promise.all([...children].map(stop));
  await rm(root, { recursive: true, force: true });
});

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

// A competing launch must either own a listening server or finish without touching the library.
function launch(dataDir: string, port: number, ...args: string[]) {
  const child = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', '--import', 'tsx', 'src/index.ts', ...args], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    windowsHide: true,
    env: {
      ...process.env,
      STUDY_BOOK_DATA_DIR: dataDir,
      STUDY_BOOK_SECRET_DIR: join(root, 'settings'),
      STUDY_BOOK_PORT: String(port),
      STUDY_BOOK_OPEN_BROWSER: '0',
    },
  });
  children.add(child);
  return new Promise<{ child: ChildProcess; output: string; code: number | null }>((resolve, reject) => {
    let output = '';
    child.once('error', reject);
    child.stderr.setEncoding('utf8').on('data', text => { output += text; });
    child.stdout.setEncoding('utf8').on('data', text => {
      output += text;
      if (/\[LeafBook\] (?:本地服务已启动: |Open your library at )http:\/\/127\.0\.0\.1:\d+/.test(output))
        resolve({ child, output, code: null });
    });
    child.once('close', (code, signal) => {
      children.delete(child);
      if (signal) return reject(new Error(`测试服务意外退出 (${signal})`));
      resolve({ child, output, code });
    });
  });
}

it('仅显式开启开发端口时允许 Vite 保留原主机转发读写', async () => {
  const port = await freePort();
  // 与 Vite 的 changeOrigin: false 一致，连接后端端口，保留前端的 Host。
  function viaProxy(webPort: number, method: 'GET' | 'POST') {
    const host = '127.0.0.1:' + webPort;
    return new Promise<number | undefined>((resolve, reject) => {
      request({
        host: '127.0.0.1', port, method, path: method === 'GET' ? '/api/books' : '/api/books/example',
        headers: { host, referer: 'http://' + host + '/', 'sec-fetch-site': 'same-origin',
          ...(method === 'POST' ? { origin: 'http://' + host, 'content-type': 'application/json' } : {}) },
      }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject).end(method === 'POST' ? '{}' : undefined);
    });
  }
  try {
    vi.stubEnv('STUDY_BOOK_WEB_PORT', undefined);
    const first = await launch(join(root, 'data'), port);
    expect(first.code, first.output).toBeNull();
    expect(await viaProxy(5173, 'GET')).toBe(403);
    expect(await viaProxy(5173, 'POST')).toBe(403);
    await stop(first.child);
    vi.stubEnv('STUDY_BOOK_WEB_PORT', '5173');
    const dev = await launch(join(root, 'data'), port);
    expect(dev.code, dev.output).toBeNull();
    expect(await viaProxy(5173, 'GET')).toBe(200);
    expect(await viaProxy(5173, 'POST')).toBe(200);
    expect(await viaProxy(5174, 'GET')).toBe(403);
  } finally { vi.unstubAllEnvs(); }
}, 20_000);

it.each([undefined, 2, 3])('不复用缺少当前伴学和更新接口的旧服务（协议 %s）', async protocol => {
  const service=localServer((_req,res)=>{
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({ok:true, app:'study-book', instanceId:'legacy', protocol}));
  }).listen(0,'127.0.0.1');
  await once(service,'listening');
  try {
    const {port}=service.address() as AddressInfo;
    await publishEndpoint(root,port,'legacy');
    await expect(runningPort(root)).rejects.toThrow(/旧版.*启动窗口/);
    expect(service.listening).toBe(true);
  } finally { service.closeAllConnections();service.close(); }
});

it('初次打开书架即可离线阅读示例，再次打开复用同一本', async () => {
  const port = await freePort();
  const first = await launch(join(root, 'data'), port);
  expect(first.code, first.output).toBeNull();
  const url = `http://127.0.0.1:${port}/api/books`;
  const { books } = await (await fetch(url)).json();
  expect(books).toHaveLength(1);
  expect(books[0]).toMatchObject({ isExample: true, sourceCount: 2 });
  const opened = await fetch(url + '/example', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  expect(opened.status).toBe(200);
  const { book } = await opened.json();
  expect(book.id).toBe(books[0].id);
  expect(book.sources.every((s: { originalPdfBytes: number }) => s.originalPdfBytes > 0)).toBe(true);
}, 15_000);

it('从同一目录的别名重复启动不会中断生成，进程崩溃后才执行恢复', async () => {
  const data = join(root, 'data');
  const alias = join(root, 'alias');
  const store = new BookStore(data);
  try {
    await store.createBook({ title: '并发', overview: '', chapters: [{ title: '第一章', summary: '', keyConcepts: [] }] });
  } finally {
    store.close();
  }
  await symlink(data, alias, 'junction');
  const port = await freePort();
  const first = await launch(data, port);
  expect(first.code, first.output).toBeNull();
  expect(first.output).toContain(`http://127.0.0.1:${port}`);
  const db = new DatabaseSync(join(data, 'study-book.db'));
  try {
    db.exec(`UPDATE chapters SET status = 'generating';
      INSERT INTO nodes (id, book_id, chapter_id, children_ids_json, kind, role, title, content,
                         status, generation_token, created_at, updated_at)
      SELECT 'root', book_id, id, '[]', 'lecture', 'main', title, '片段', 'streaming', 'job', updated_at, updated_at
      FROM chapters`);
    const state = () => db.prepare(`SELECT chapters.status AS chapter, nodes.status AS node, generation_token, content
      FROM chapters JOIN nodes ON chapters.id = nodes.chapter_id`).get();
    const second = await launch(alias, await freePort());
    expect(state()).toEqual({ chapter: 'generating', node: 'streaming', generation_token: 'job', content: '片段' });
    expect(second.code, second.output).toBe(0);
    expect(second.output).toContain(`http://127.0.0.1:${port}`);
    expect(second.output).not.toMatch(/正在自动打开浏览器|Opening your browser/);
    await stop(first.child);
    const restart = await launch(data, port);
    expect(restart.code, restart.output).toBeNull();
    expect(state()).toEqual({ chapter: 'error', node: 'error', generation_token: null, content: '片段' });
  } finally {
    db.close();
  }
}, 20_000);

// Seven separate Node + tsx startups share this budget. Leave each
// individual connection and library ownership check unchanged.
it('预览只识别当前书库，拒绝复制来的地址和崩溃后被其他书库接管的端口', async () => {
  const data = join(root, 'data');
  const other = join(root, 'other');
  const port = await freePort();
  const first = await launch(data, port);
  expect(first.code, first.output).toBeNull();
  const preview = await launch(data, 0, '--print-port');
  expect(preview.output.trim()).toBe(String(port));

  await mkdir(other);
  await copyFile(join(data, '.study-book-server.json'), join(other, '.study-book-server.json'));
  expect((await launch(other, port, '--print-port')).code).toBe(1);
  const conflict = await launch(other, port);
  expect(conflict.code, conflict.output).toBe(1);
  expect(await readdir(other)).not.toContain('study-book.db');

  await stop(first.child);
  const replacement = await launch(other, port);
  expect(replacement.code, replacement.output).toBeNull();
  expect((await launch(data, port, '--print-port')).code).toBe(1);
  const restarted = await launch(data, 0);
  expect(restarted.code, restarted.output).toBeNull();
  expect(restarted.output).not.toContain(`http://127.0.0.1:${port}`);
}, process.env.GITHUB_ACTIONS === 'true' ? 45_000 : 20_000);

it.each([
  ['zh_CN.UTF-8', '本地服务已启动: ', '此书库已在运行'],
  ['en_US.UTF-8', 'Open your library at ', 'Library already open'],
])('两个进程同时打开新书库或接管崩溃后的书库，复用同一个服务地址（%s）', async (locale, ready, alreadyOpen) => {
  const data = join(root, 'data');
  await writeFile(join(root, 'settings', 'settings.json'), JSON.stringify({ proxyMode: 'direct', uiLanguage: 'system' }));
  vi.stubEnv('LC_ALL', locale);
  try {
    for (let round = 0; round < 2; round++) {
      const ports = await Promise.all([freePort(), freePort()]);
      const results = await Promise.all(ports.map(port => launch(data, port)));
      const owners = results.filter(result => result.code === null);
      expect(owners, results.map(r => r.output).join('\n')).toHaveLength(1);
      const owner = owners[0]!;
      const url = `http://127.0.0.1:${ports[results.indexOf(owner)]}`;
      expect(owner.output).toContain(`[LeafBook] ${ready}${url}`);
      const reused = results.find(result => result.code !== null)!;
      expect(reused.code, reused.output).toBe(0);
      expect(reused.output.trim()).toBe(`[LeafBook] ${alreadyOpen}: ${url}`);
      await stop(owner.child);
    }
  } finally { vi.unstubAllEnvs(); }
}, 20_000);

it.runIf(process.platform === 'win32')('源码启动首次构建后继续运行，检测旧版并允许关闭自动打开', async () => {
  await copyFile(new URL('../../start.cmd', import.meta.url), join(root, 'start.cmd'));
  await mkdir(join(root,'scripts'));
  await copyFile(new URL('../../scripts/runtime.mjs',import.meta.url),join(root,'scripts','runtime.mjs'));
  await writeFile(join(root,'package.json'),'{}');
  await writeFile(join(root,'package-lock.json'),'{}');
  await mkdir(join(root, 'server', 'dist'), { recursive: true });
  await writeFile(join(root, 'server', 'dist', 'launch.js'), '');
  await writeFile(join(root, 'server', 'dist', 'index.js'), `
    console.log(process.argv.includes('--print-port') ? 5213
      : 'started-' + process.env.STUDY_BOOK_PORT + '-' + process.env.STUDY_BOOK_OPEN_BROWSER);
  `);
  await writeFile(join(root, 'npm.cmd'), '@echo off\r\necho npm-%STUDY_BOOK_PORT%-%*\r\nexit /b 0\r\n');
  const run = (script: string) => spawnSync('cmd.exe', ['/d', '/c', script], {
    cwd: root, windowsHide: true, encoding: 'utf8', timeout: process.env.GITHUB_ACTIONS === 'true' ? 25_000 : 5000,
    env: { ...process.env, STUDY_BOOK_OPEN_BROWSER: '0', STUDY_BOOK_PORT: '5212' },
  });
  const start = run('start.cmd');
  expect(start.status, start.stderr).toBe(0);
  expect(start.stderr).toBe('');
  expect(start.stdout).toContain('npm-5212-ci');
  expect(start.stdout).toContain('npm-5212-run build');
  expect(start.stdout).toContain('started-5212-0');
  await writeFile(join(root, 'npm.cmd'), '@exit /b 1\r\n');
  const failed = run('start.cmd');
  expect(failed.status).toBe(1);
  expect(failed.stdout).not.toContain('started-');
  expect(failed.stdout).toContain('npm ci');
  await mkdir(join(root, 'node_modules', 'typescript', 'bin'), { recursive: true });
  await writeFile(join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '');
  const badBuild = run('start.cmd');
  expect(badBuild.status).toBe(1);
  expect(badBuild.stdout).toContain('npm run build');
  await mkdir(join(root, 'web', 'dist'), { recursive: true });
  await writeFile(join(root, 'web', 'dist', 'index.html'), '');
  expect(run('start.cmd').status).toBe(1);
  await mkdir(join(root,'server','dist','http'));
  await writeFile(join(root,'server','dist','http','component-install.js'),'');
  const marked = spawnSync(process.execPath,['scripts/runtime.mjs','mark'],{cwd:root, windowsHide:true});
  expect(marked.status).toBe(0);
  const built = run('start.cmd');
  expect(built.status, built.stderr).toBe(0);
  expect(built.stdout).toContain('started-5212-0');
}, process.env.GITHUB_ACTIONS === 'true' ? 90_000 : 20_000);
