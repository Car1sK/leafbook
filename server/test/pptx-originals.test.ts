import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { BookStore } from '../src/storage/book-store.js';
import { smallPdf } from './pdf-fixture.js';
import { pptxFixtureFiles, zipFiles } from './pptx-fixture.js';

const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const parts = pptxFixtureFiles();
const pptx = zipFiles(parts);
const digest = createHash('sha256').update(pptx).digest('hex');
const course = { title: '力学', overview: '', chapters: [{ title: '速度', summary: '例题', keyConcepts: [] }] };
let store: BookStore;
let dir: string;
let host: string;
let server: ReturnType<typeof createServer>;

function startStore() {
  store = new BookStore(dir);
  const port = (server.address() as AddressInfo).port;
  host = 'http://127.0.0.1:' + port;
  server.removeAllListeners('request');
  server.on('request', createApp({ port, bookStore: store } as CreateAppOptions));
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'study-pptx-'));
  server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  startStore();
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});

const upload = (path: string, bytes = pptx, origin = host) => fetch(host + path, {
  method: 'POST', body: new Uint8Array(bytes), headers: { origin, 'content-type': mime, 'x-file-name': 'lecture.pptx' },
});
const post = (path: string, data: unknown) => fetch(host + path, {
  method: 'POST', body: JSON.stringify(data), headers: { origin: host, 'content-type': 'application/json' },
});
const files = () => readdir(join(dir, 'pptx-originals')).catch(error => {
  if (error.code === 'ENOENT') return [];
  throw error;
});
const sources = (id: string) => '/api/books/' + id + '/sources/';
const original = (id: string, sourceId: string) => sources(id) + sourceId + '/original.pptx';
const drafts = '/api/source-drafts/pptx';

it('从草稿建书后重开可逐字节取回原课件，草稿、跨书和跨站请求不能读取', async () => {
  const response = await upload(drafts);
  expect(response.status).toBe(201);
  const { draftId, source } = await response.json();
  expect(source.originalPptxBytes).toBe(pptx.length);
  expect(source).not.toHaveProperty('originalPdfBytes');
  expect(source).not.toHaveProperty('content');
  const path = original(draftId, source.id);
  expect((await fetch(host + path)).status).toBe(404);
  expect((await upload(path)).status).toBe(404);
  const sourceDraft = { id: draftId, sourceIds: [source.id] };
  expect((await store.readDraft(sourceDraft, true))[0]).not.toHaveProperty('originalPptxBytes');
  const created = await post('/api/books', { ...course, sourceDraft });
  expect(created.status).toBe(201);
  expect((await created.json()).book.sources).toEqual([source]);
  store.close();
  const originals = join(dir, 'pptx-originals');
  await writeFile(join(originals, '0'.repeat(64) + '.pptx'), 'orphan');
  await writeFile(join(originals, 'upload-' + '0'.repeat(36) + '.tmp'), 'incomplete');
  startStore();
  expect(await files()).toEqual([digest + '.pptx']);
  const book = (await (await fetch(host + '/api/books/' + draftId)).json()).book;
  expect(book.sources).toEqual([source]);
  const detail = (await (await fetch(host + sources(draftId) + source.id)).json()).source;
  expect(detail.originalPptxBytes).toBe(pptx.length);
  expect(detail.content).toContain('先验证单位');
  const full = await fetch(host + path);
  expect(full.status).toBe(200);
  expect(full.headers.get('content-type')).toBe(mime);
  expect(full.headers.get('cache-control')).toContain('no-store');
  expect(full.headers.get('content-disposition')).toBe('attachment');
  expect(Buffer.from(await full.arrayBuffer())).toEqual(pptx);
  const range = await fetch(host + path, { headers: { range: 'bytes=30-300' } });
  expect(range.status).toBe(206);
  expect(Buffer.from(await range.arrayBuffer())).toEqual(pptx.subarray(30, 301));
  expect((await fetch(host + path, { headers: { range: 'bytes=9999999-' } })).status).toBe(416);
  expect((await fetch(host + path, { headers: { origin: 'https://example.org' } })).status).toBe(403);
  expect((await upload(path, pptx, 'https://example.org')).status).toBe(403);
  expect((await fetch(host + sources(draftId) + source.id + '/original.pdf')).status).toBe(404);
  const other = await store.createBook(course);
  expect((await fetch(host + original(other.id, source.id))).status).toBe(404);
});

it('已有书追加与草稿共用一个原件，移除、过期和回滚只清理无引用的文件', async () => {
  const a = await store.createBook(course);
  const b = await store.createBook(course);
  const append = async (id: string) => {
    const res = await upload(sources(id) + 'upload-pptx');
    expect(res.status).toBe(201);
    return (await res.json()).source;
  };
  const [s, t] = await Promise.all([append(a.id), append(b.id)]);
  expect(s.originalPptxBytes).toBe(pptx.length);
  const pending = await (await upload(drafts)).json();
  expect(await files()).toEqual([digest + '.pptx']);
  await store.deleteBookSource(a.id, s.id);
  await store.removeDraftSource(pending.draftId, pending.source.id);
  expect((await fetch(host + original(a.id, s.id))).status).toBe(404);
  expect((await fetch(host + original(b.id, t.id))).status).toBe(200);
  await store.deleteBook(b.id);
  expect(await files()).toEqual([]);
  expect((await upload(drafts)).status).toBe(201);
  store.expireDrafts(Date.now() + 25 * 3600_000);
  expect(await files()).toEqual([]);
  expect((await upload(sources('book_missing') + 'upload-pptx')).status).toBe(404);
  expect(await files()).toEqual([]);
});

it('旧课件补选逐页核对张数、正文和讲师备注，允许图片页，保留引用和原编号', async () => {
  const extracted = await (await upload('/api/sources/extract-pptx-raw')).json();
  const doc = { ...extracted, origin: 'old.PPTX', kind: 'file' as const };
  const book = await store.createBook({
    ...course, sources: [doc, { ...doc, meta: { ...doc.meta, slideCount: 3 } },
      { ...doc, provenance: 'auto-primary' }, { ...doc, kind: 'text' }],
    chapters: [{ ...course.chapters[0]!, sourceRefs: ['S1'] }],
  });
  const id = book.sources![0]!.id;
  const path = original(book.id, id);
  const before = await store.groundSources(book, '先验证单位', 8000, [id]);
  expect(before.citations[0]).toMatchObject({ sourceId: id, pageNum: 1 });
  for (const other of book.sources!.slice(1)) expect((await upload(original(book.id, other.id))).status).toBe(400);
  for (const [key, token, change] of [
    ['ppt/presentation.xml', '<p:sldId id="257" r:id="next"/>', ''],
    ['ppt/slides/slide8.xml', '速度', '加速度'],
    ['ppt/notesSlides/notesSlide3.xml', '先验证单位', '先计算速度'],
    ['ppt/presentation.xml', 'id="256" r:id="first"/><p:sldId id="257" r:id="next"', 'id="257" r:id="next"/><p:sldId id="256" r:id="first"'],
  ] as const) {
    const wrong = zipFiles({ ...parts, [key]: parts[key]!.replace(token, change) });
    const rejected = await upload(path, wrong);
    expect(rejected.status).toBe(400);
    expect((await rejected.json()).error.message).toContain('不一致');
  }
  expect((await upload(path, Buffer.from('invalid'))).status).toBe(400);
  expect((await fetch(host + path)).status).toBe(404);
  expect(await files()).toEqual([]);
  const linked = await upload(path);
  expect(linked.status).toBe(200);
  expect((await linked.json()).source).toMatchObject({ id, originalPptxBytes: pptx.length });
  expect((await upload(path)).status).toBe(200);
  const alternate = zipFiles({ ...parts, 'docProps/extra.xml': '<other/>' });
  expect((await upload(path, alternate)).status).toBe(400);
  expect(await files()).toEqual([digest + '.pptx']);
  const saved = (await store.getBook(book.id, 'summary'))!;
  expect(saved.chapters[0]!.sourceRefs).toEqual([id]);
  expect((await store.getBookSource(book.id, id))!.content).toBe(doc.content);
  expect((await store.groundSources(saved, '先验证单位', 8000, [id])).citations).toEqual(before.citations);
});

it('模型用的资料和单书备份不带原件关联，恢复书须分别补选，缺失的原件可以修复', async () => {
  const book = await store.createBook(course);
  const { source } = await (await upload(sources(book.id) + 'upload-pptx')).json();
  const path = original(book.id, source.id);
  const backup = await (await fetch(host + '/api/books/' + book.id + '/export.json')).text();
  const planning = await store.getBookForPlanning(book.id);
  for (const text of [backup, JSON.stringify(planning)]) {
    expect(text).not.toContain('originalPptxBytes');
    expect(text).not.toContain(digest);
    expect(text).not.toContain(pptx.toString('base64'));
  }
  const restored = await post('/api/books/restore', JSON.parse(backup));
  expect(restored.status).toBe(201);
  const copy = (await restored.json()).book;
  expect(copy.sources[0]).not.toHaveProperty('originalPptxBytes');
  const copyPath = original(copy.id, source.id);
  expect((await fetch(host + copyPath)).status).toBe(404);
  expect((await upload(copyPath)).status).toBe(200);
  expect(await files()).toEqual([digest + '.pptx']);
  await writeFile(join(dir, 'pptx-originals', digest + '.pptx'), pptx.subarray(0, 100));
  expect((await fetch(host + path)).status).toBe(404);
  expect((await upload(copyPath)).status).toBe(200);
  expect(Buffer.from(await (await fetch(host + path)).arrayBuffer())).toEqual(pptx);
});

it('旧资料没有张数和格式时，补选后重开仍能逐张查看，保留原文与编号', async () => {
  const { content } = await (await upload('/api/sources/extract-pptx-raw')).json();
  const source = { kind: 'file' as const, title: '课件', origin: 'lecture.pptx', content };
  const book = await store.createBook({ ...course, sources: [source, { ...source, meta: { skeletonSummary: '旧摘要' } }] });
  for (const { id } of book.sources!) {
    const response = await upload(original(book.id, id));
    expect(response.status).toBe(200);
    const linked = (await response.json()).source;
    expect(linked).toMatchObject({ id, originalPptxBytes: pptx.length, meta: { docFormat: 'pptx', pageCount: 2, slideCount: 2 } });
    expect((await store.getBookSource(book.id, id))?.content).toBe(content);
    expect((await store.getBook(book.id, 'summary'))?.sources?.find(s => s.id === id)).toEqual(linked);
  }
});

it('旧资料没有格式字段时可按扩展名补选纯图片课件，仍须保留对应页码', async () => {
  const pictures = pptxFixtureFiles();
  pictures['ppt/slides/slide8.xml'] = pictures['ppt/slides/slide2.xml']!;
  delete pictures['ppt/slides/_rels/slide8.xml.rels'];
  const bytes = zipFiles(pictures);
  const { content } = await (await upload('/api/sources/extract-pptx-raw', bytes)).json();
  const source = { kind: 'file' as const, title: '图片课件', origin: 'slides.PPTX', content,
    meta: { pageCount: 2, skeletonSummary: '图片课件' } };
  const book = await store.createBook({ ...course, sources: [source] });
  const path = original(book.id, book.sources![0]!.id);
  expect((await upload(path)).status).toBe(400);
  const pending = await upload(path, bytes);
  expect((await pending.json())).toEqual({ confirmImageSlides: 2 });
  expect((await fetch(host + path)).status).toBe(404);
  expect((await upload(path + '?confirmImages=1')).status).toBe(400);
  const response = await upload(path + '?confirmImages=1', bytes);
  expect(response.status).toBe(200);
  expect((await response.json()).source.originalPptxBytes).toBe(bytes.length);
  expect(Buffer.from(await (await fetch(host + path)).arrayBuffer())).toEqual(bytes);
});

it('从只有 PDF 关联的旧库升级，原书和草稿均保留 PDF，混合追加课件后独立回收', async () => {
  const book = await store.createBook(course);
  const pdf = smallPdf('BT /F1 12 Tf 40 600 Td (An earlier PDF on velocity and motion) Tj ET');
  const pdfPost = (path: string) => fetch(host + path, {
    method: 'POST', headers: { 'content-type': 'application/pdf' }, body: new Uint8Array(pdf),
  });
  const { source } = await (await pdfPost(sources(book.id) + 'upload-pdf')).json();
  const draft = await (await pdfPost('/api/source-drafts/pdf')).json();
  store.close();
  const db = new DatabaseSync(join(dir, 'study-book.db'));
  try {
    db.exec(`
      ALTER TABLE source_pdf_links DROP COLUMN format;
      UPDATE schema_meta SET value='9' WHERE key='schema_version';
    `);
  } finally { db.close(); }
  startStore();
  const pdfPath = sources(book.id) + source.id + '/original.pdf';
  expect(Buffer.from(await (await fetch(host + pdfPath)).arrayBuffer())).toEqual(pdf);
  expect(store.listDraft(draft.draftId)[0]?.originalPdfBytes).toBe(pdf.length);
  expect((await upload(original(book.id, source.id))).status).toBe(400);
  const { source: appended } = await (await upload(sources(book.id) + 'upload-pptx')).json();
  expect(appended.originalPptxBytes).toBe(pptx.length);
  store.close();
  startStore();
  expect((await store.getBook(book.id, 'summary'))?.sources).toEqual([source, appended]);
  await store.deleteBookSource(book.id, source.id);
  expect(await readdir(join(dir, 'pdf-originals'))).toHaveLength(1);
  await store.removeDraftSource(draft.draftId, draft.source.id);
  expect(await readdir(join(dir, 'pdf-originals'))).toEqual([]);
  expect(await files()).toEqual([digest + '.pptx']);
});
