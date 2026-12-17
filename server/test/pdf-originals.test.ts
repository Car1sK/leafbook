import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { BookStore } from '../src/storage/book-store.js';
import { extractPdfTextWithMeta } from '../src/ai/pdf-parser.js';
import { smallPdf } from './pdf-fixture.js';

const pdf = smallPdf('BT /F1 12 Tf 40 600 Td (Course notes page one) Tj ET' + ' '.repeat(330_000),
  'BT /F1 12 Tf 40 600 Td (Second page, the characteristic equation) Tj ET');
const chapters = [{ title: '练习', summary: '资料', keyConcepts: [] }];
let store: BookStore;
let directory: string;
let host: string;
let server: ReturnType<typeof createServer>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'study-pdf-'));
  store = new BookStore(directory);
  server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  host = 'http://127.0.0.1:' + port;
  server.on('request', createApp({ port, bookStore: store } as CreateAppOptions));
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  store.close();
  await rm(directory, {recursive:true, force:true});
});

const originalUrl = (bookId: string, sourceId: string) => host + '/api/books/' + bookId + '/sources/' + sourceId + '/original.pdf';
const upload = (url: string, data = pdf) => fetch(url, {method:'POST', body:new Uint8Array(data),
  headers: {origin:host, 'content-type':'application/octet-stream', 'x-file-name':'course.pdf'}});

it('逐份导入 PDF，草稿不可预览，建书后只按需返回原件，支持跨块读取', async () => {
  const staged = await upload(host + '/api/source-drafts/pdf');
  expect(staged.status).toBe(201);
  const {draftId,source} = await staged.json();
  expect(source.originalPdfBytes).toBe(pdf.length);
  expect(source.content).toBeUndefined();
  const url = originalUrl(draftId, source.id);
  expect((await fetch(url)).status).toBe(404);
  const created = await fetch(host + '/api/books', { method:'POST', headers: {origin:host,'content-type':'application/json'},
    body:JSON.stringify({title:'数学复习', learningMode:'review',chapters,sourceDraft:{id:draftId,sourceIds:[source.id]}}) });
  expect(created.status).toBe(201);
  const result = await created.json();
  expect(result.book.sources[0].originalPdfBytes).toBe(pdf.length);
  const summary = await fetch(host + '/api/books/' + draftId);
  const text = await summary.text();
  expect(text.length).toBeLessThan(4000);
  expect(JSON.parse(text).book.sources[0].originalPdfBytes).toBe(pdf.length);
  const section = await fetch(url, { headers:{range:'bytes=65000-271110'} });
  expect(section.status).toBe(206);
  expect(section.headers.get('content-range')).toBe('bytes 65000-271110/' + pdf.length);
  expect(section.headers.get('content-type')).toContain('application/pdf');
  expect(Buffer.from(await section.arrayBuffer()).equals(pdf.subarray(65000,271111))).toBe(true);
  const full = await fetch(url);
  expect(full.status).toBe(200);
  expect(Buffer.from(await full.arrayBuffer()).equals(pdf)).toBe(true);
  expect((await fetch(url,{headers:{range:'bytes=99999999-'}})).status).toBe(416);
  expect((await fetch(url,{headers:{origin:'https://example.org'}})).status).toBe(403);
  const other = await store.createBook({ title:'另一本书', overview:'',chapters });
  expect((await fetch(originalUrl(other.id,source.id))).status).toBe(404);
});

const files = () => readdir(join(directory, 'pdf-originals')).catch(() => [] as string[]);
it('同一原件跨书、跨批次共用，最后一处关联删除后回收，写入失败不留下孤立文件', async () => {
  const addBook = async () => store.createBook({title:'课程',overview:'',chapters});
  const a = await addBook();
  const b = await addBook();
  const add = async (bookId:string) => {
    const response = await upload(host + '/api/books/' + bookId + '/sources/upload-pdf');
    expect(response.status).toBe(201);
    return (await response.json()).source;
  };
  const [s,t] = await Promise.all([add(a.id), add(b.id)]);
  const drafts = await upload(host + '/api/source-drafts/pdf');
  const pending = await drafts.json();
  expect(await files()).toHaveLength(1);
  await store.deleteBookSource(a.id,s.id);
  await store.removeDraftSource(pending.draftId,pending.source.id);
  expect(await files()).toHaveLength(1);
  expect((await fetch(originalUrl(b.id,t.id))).status).toBe(200);
  await store.deleteBook(b.id);
  expect(await files()).toEqual([]);
  const temporary = await upload(host + '/api/source-drafts/pdf');
  expect(temporary.status).toBe(201);
  store.expireDrafts(Date.now() + 25*3600_000);
  expect(await files()).toEqual([]);
  expect((await upload(host + '/api/books/book_missing/sources/upload-pdf')).status).toBe(404);
  expect(await files()).toEqual([]);
});

it('补选旧 PDF 核对每一页的正文，保留原编号和引用，错选时不改库', async () => {
  const { content } = await extractPdfTextWithMeta(pdf);
  const book = await store.createBook({title:'备考',overview:'',learningMode:'review',
    sources:[{title:'讲义',kind:'file',origin:'course.pdf',content,meta:{pageCount:2}}],
    chapters:[{...chapters[0]!,sourceRefs:['S1']}]});
  const sourceId = book.sources![0]!.id;
  const url = originalUrl(book.id,sourceId);
  const wrong = smallPdf('BT /F1 12 Tf 40 600 Td (Course notes page one) Tj ET',
    'BT /F1 12 Tf 40 600 Td (A different equation) Tj ET');
  expect((await upload(url,wrong)).status).toBe(400);
  expect((await fetch(url)).status).toBe(404);
  expect(await files()).toEqual([]);
  const linked = await upload(url);
  expect(linked.status).toBe(200);
  expect((await linked.json()).source).toMatchObject({id:sourceId, originalPdfBytes:pdf.length});
  expect((await upload(url)).status).toBe(200);
  expect((await upload(url,wrong)).status).toBe(400);
  const saved = await store.getBook(book.id,'summary');
  expect(saved?.sources).toHaveLength(1);
  expect(saved?.chapters[0]?.sourceRefs).toEqual([sourceId]);
  expect((await store.getBookSource(book.id,sourceId))?.content).toBe(content);
  const backup = (await store.exportBackup(book.id))!;
  expect(backup.sources?.[0]).not.toHaveProperty('originalPdfBytes');
  expect(JSON.stringify(backup).length).toBeLessThan(4000);
  const copy = await store.restoreBackup(backup);
  const copyUrl = originalUrl(copy.id,sourceId);
  expect((await fetch(copyUrl)).status).toBe(404);
  expect((await upload(copyUrl)).status).toBe(200);
  expect(await files()).toHaveLength(1);
  store.close();
  store = new BookStore(directory);
  expect((await store.getBook(copy.id,'summary'))?.sources?.[0]?.originalPdfBytes).toBe(pdf.length);
  expect((await store.getBookSource(copy.id,sourceId))?.content).toBe(content);
});

const mathPage = [
  'BT /F1 10 Tf 40 640 Td (Solve this example) Tj ET',
  'BT /F1 10 Tf 30 600 Td (y) Tj /F1 7 Tf 4 Ts (\\(4\\)) Tj /F1 10 Tf 0 Ts ( + e) Tj /F1 7 Tf 4 Ts (t) Tj /F1 10 Tf 0 Ts ( + y\\(4\\) = 0) Tj ET',
  'BT /F1 10 Tf 40 500 Td (y\\() Tj ET',
  'BT /F1 10 Tf 50 507 Td (3) Tj ET',
  'BT /F1 10 Tf 50 493 Td (4) Tj ET',
  'BT /F1 10 Tf 57 500 Td (\\) = 1) Tj ET',
  '0.4 w 50 502 m 56 502 l S',
];
it('原件坐标区分四阶导数与函数值，只有存在横线才能把上下字符还原成简单分数', async () => {
  const doc = await extractPdfTextWithMeta(smallPdf(mathPage.join('\n')));
  const compact = doc.content.replace(/\s/g,'');
  expect(compact).toContain('y^{(4)}+e^{t}+y(4)=0');
  expect(compact).toContain('y(3/4)=1');
  const withoutBar = await extractPdfTextWithMeta(smallPdf(mathPage.slice(0,-1).join('\n')));
  expect(withoutBar.content).not.toContain('3/4');
});

it('早期导入的分页纯文本可用同一 PDF 补选，不能因新版标题、页边和断行处理差异误拒', async () => {
  const raw = smallPdf(...[1,2,3].map(i => 'BT /F1 10 Tf 50 780 Td (Journal title) Tj 0 -110 Td (Practice case ' + i + ') Tj ET'));
  const { extractText } = await import('unpdf');
  const result = await extractText(new Uint8Array(raw), {mergePages:false});
  const text = result.text.map((s,i) => '<!-- page:'+(i+1)+' -->\n'+s.trim()).join('\n\n');
  const book = await store.createBook({title:'旧课件',overview:'',chapters,
    sources:[{title:'练习',kind:'file',origin:'old.pdf',content:text,meta:{pageCount:3}}]});
  const response = await upload(originalUrl(book.id,book.sources![0]!.id), raw);
  expect(response.status).toBe(200);
});
