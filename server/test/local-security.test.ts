import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { BookStore } from '../src/storage/book-store.js';
import { TEXT_UPLOAD_MB } from '../src/source-limits.js';
import { smallPdf } from './pdf-fixture.js';

const server = createServer();
const input = { title: '本机测试', chapters: [{ title: '导论', summary: '', keyConcepts: [] }] };
let dir: string;
let store: BookStore;
let base: string;
let id: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'study-http-'));
  store = new BookStore(join(dir, 'data'));
  id = (await store.createBook({ ...input, overview: '' })).id;
  const web = join(dir, 'web');
  await mkdir(join(web, 'assets'), { recursive: true });
  await writeFile(join(web, 'index.html'), '<!doctype html><div>test</div>');
  await writeFile(join(web, 'assets', 'test.js'), 'export default 1');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  base = 'http://127.0.0.1:' + port;
  server.on(
    'request',
    createApp({ port, bookStore: store, staticWebDir: web, extraAllowedPorts: [5173] } as CreateAppOptions),
  );
});

afterAll(async () => {
  server.closeAllConnections();
  server.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});

it('按浏览器实际访问的主机和端口校验来源，保留同源和无来源的本机读写', async () => {
  const post = (headers: Record<string, string>) =>
    fetch(base + '/api/books', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(input),
    });
  const dev = 'http://127.0.0.1:5173';
  expect((await post({})).status).toBe(201);
  expect((await post({ origin: base, referer: base + '/', 'sec-fetch-site': 'same-origin' })).status).toBe(201);
  expect((await post({ referer: base + '/reader' })).status).toBe(201);
  for (const headers of [
    { origin: dev },
    { origin: base.replace('127.0.0.1', 'localhost') },
    { origin: 'null' },
    { referer: dev + '/' },
    { origin: base, referer: dev + '/' },
    { referer: 'malformed' },
    { 'sec-fetch-site': 'same-site' },
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'none' },
  ]) {
    expect((await post(headers)).status, JSON.stringify(headers)).toBe(403);
  }
  for (const headers of [{ referer: dev + '/' }, { 'sec-fetch-site': 'same-site' }, { origin: dev }]) {
    expect((await fetch(base + '/api/books', { headers })).status).toBe(403);
  }
});

it('页面禁止嵌套，同源静态资源保留缓存，接口、导出及拒绝响应禁止缓存', async () => {
  const book = '/api/books/' + id;
  for (const path of [
    '/',
    '/reader',
    '/assets/test.js',
    '/api/books',
    book + '/export.json',
    book + '/export.md',
    '/api/review/export-anki.tsv',
    '/api/health',
  ]) {
    const rejected = path === '/api/health';
    const response = await fetch(base + path, rejected ? { headers: { origin: 'null' } } : {});
    await response.arrayBuffer();
    expect(response.status, path).toBe(rejected ? 403 : 200);
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    const policy = response.headers.get('content-security-policy');
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/default-src|img-src|worker-src/);
    if (path.startsWith('/api/')) expect(response.headers.get('cache-control'), path).toContain('no-store');
    if (path.startsWith('/assets/')) expect(response.headers.get('cache-control')).toContain('immutable');
  }
});

it('所有原始文件入口按格式限制媒体类型，拒绝表单、普通字符串和错配的文件', async () => {
  const sources = '/api/books/' + id + '/sources/';
  const paths = [
    '/api/source-drafts/text',
    '/api/source-drafts/pdf',
    '/api/source-drafts/pptx',
    sources + 'upload-text',
    sources + 'upload-pdf',
    sources + 'upload-pptx',
    sources + 'S1/original.pdf',
    sources + 'S1/original.pptx',
    '/api/sources/extract-pdf-raw',
    '/api/sources/extract-pptx-raw',
  ];
  const post = (path: string, type: string) =>
    fetch(base + path, {
      method: 'POST',
      body: '本机的测试文档，正文足够长。',
      headers: { 'content-type': type },
    });
  for (const path of paths) {
    for (const type of [
      'text/plain;charset=utf-8',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=x',
      'application/json',
    ]) {
      const response = await post(path, type);
      expect(response.status, path + ' ' + type).toBe(415);
      expect((await response.json()).error.message).toBeTruthy();
    }
  }
  expect((await post('/api/source-drafts/pptx', 'application/pdf')).status).toBe(415);
  expect((await post(sources + 'S1/original.pptx', 'application/pdf')).status).toBe(415);
  const pdf = smallPdf('BT /F1 12 Tf 40 600 Td (Test lesson with one page of material) Tj ET');
  const extracted = await fetch(base + '/api/sources/extract-pdf-raw', {
    method: 'POST',
    headers: { 'content-type': 'application/pdf' },
    body: new Uint8Array(pdf),
  });
  expect(extracted.status).toBe(200);
  expect((await extracted.json()).content).toContain('Test lesson');
});

it('异常文件名不会截断资料标题，百分号和加号仅解码一次，导出的书可恢复', async () => {
  const created = await store.createBook({...input, overview:''});
  const post = (encoded:string) => fetch(base + '/api/books/' + created.id + '/sources/upload-text', {
    method:'POST', headers:{'content-type':'application/octet-stream','x-file-name':encoded},
    body:'这是一份用于核对书本备份的普通资料。',
  });
  const cases = [
    ['A%00B.md','AB.md'],['%00.txt','document.txt'],
    [encodeURIComponent('成本 100%+%00.md'),'成本 100%+%00.md'],
    ['100%+A&B.md','100%+A&B.md'], ['.notes','.notes'],
  ] as const;
  for (const [encoded,name] of cases) {
    const response=await post(encoded);
    expect(response.status).toBe(201);
    expect((await response.json()).source.origin).toBe(name);
  }
  const backup = await store.exportBackup(created.id);
  expect(backup?.sources?.map(s => s.origin)).toEqual(cases.map(([,name]) => name));
  const restored=await store.restoreBackup(JSON.parse(JSON.stringify(backup)));
  expect(restored.sources?.map(s=>s.title)).toEqual(['AB','document','成本 100%+%00','100%+A&B','文档']);
});

it('早期版本遗留的异常资料标题也能备份和恢复，保留原始内容与资料编号', async () => {
  const book=await store.createBook({...input,overview:'',sources:[{
    kind:'file',title:'title',origin:'file.md',content:'这是保存在旧版书中的正文。'
  }]});
  const item=book.sources![0]!;
  // The earlier upload path built the cached summary before SQLite read the truncated label.
  const label='讲义\0第3章';
  store.database.prepare('UPDATE sources SET title=?, origin=?, meta_json=? WHERE book_id=? AND id=?')
    .run(label, label+'.md', JSON.stringify({skeletonSummary:label+'\n摘要'}),book.id,item.id);
  const restored=await store.restoreBackup(await store.exportBackup(book.id));
  expect(restored.sources![0]).toMatchObject({title:'讲义第3章',origin:'讲义第3章.md',id:item.id});
  const copy=await store.exportBackup(restored.id);
  expect(copy?.sources?.[0]?.content).toBe(item.content);
  expect(copy?.sources?.[0]?.meta?.skeletonSummary).toBe('讲义第3章\n摘要');
});

it('普通资料上传只接收原始字节，不展开请求体附带的压缩编码', async () => {
  const reply = await fetch(base+'/api/source-drafts/text', {
    method:'POST',headers:{'content-type':'application/octet-stream','content-encoding':'gzip'},
    body:new Uint8Array(gzipSync('compressed classroom example')),
  });
  expect(reply.status).toBe(415);
  expect((await reply.json()).error.code).toBe('unsupported_media_type');
});

it('草稿接受文件上传，删除前仍须通过请求解析', async () => {
  const path = base + '/api/source-drafts/';
  const staged = await fetch(path + 'text', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: '这是一份足够长的本地文档。',
  });
  expect(staged.status).toBe(201);
  const { draftId, source } = await staged.json();
  const target = path + draftId + '/' + source.id;
  const malformed = await fetch(target, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: '{',
  });
  expect(malformed.status).toBe(400);
  expect((await (await fetch(path + draftId)).json()).sources[0].id).toBe(source.id);
  expect((await fetch(target, { method: 'DELETE' })).status).toBe(200);
});

it('请求解析、路径解码和大小超限保留状态码，只返回安全的错误信息', async () => {
  const marker = 'local-private-example';
  for (const [path, type, body, status] of [
    ['/api/books', 'application/json', '{"name":' + marker, 400],
    ['/api/books/%zz' + marker, 'application/json', undefined, 400],
    ['/api/books', 'application/json;charset=latin1', marker, 415],
    ['/api/books', 'application/json', marker + 'x'.repeat(16 * 1024 * 1024), 413],
    ['/api/source-drafts/text', 'application/octet-stream', marker + 'x'.repeat(TEXT_UPLOAD_MB * 1024 * 1024), 413],
  ] as const) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': type },
      body,
    });
    const text = await response.text();
    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(text).not.toContain(marker);
    expect(text).not.toMatch(/(?:node_modules|SyntaxError|URIError|[a-z]:\\|<html|stack)/i);
    expect(JSON.parse(text).error).toMatchObject({
      code: expect.any(String),
      message: expect.any(String),
      retryable: false,
    });
  }
});
