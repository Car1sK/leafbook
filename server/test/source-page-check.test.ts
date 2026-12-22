import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { BookStore } from '../src/storage/book-store.js';

let store: BookStore;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'leafbook-pages-'));
  store = new BookStore(dir);
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

const book = { title: '课堂', overview: '', chapters: [{ title: '冲刺', summary: '', keyConcepts: [] }] };
const document = {
  title: '课件',
  kind: 'file' as const,
  meta: { docFormat: 'pptx' as const, slideCount: 8, pageCount: 8 },
  content: [
    '<!-- page:1 -->',
    '## 讲义',
    'A sufficiently long introduction with useful information.',
    '<!-- page:2 -->',
    '（本页主要为图片或公式截图，未提取到可选中文字）',
    '<!-- page:3 -->',
    '## Graph',
    '<!-- page:4 -->',
    '42',
    '<!-- page:6 -->',
    '## End',
    '## This is an explanation, not just a heading. It is long enough to be read on its own.',
    '<!-- page:7 -->',
    'The answer is concrete and checkable.',
    '<!-- page:8 -->',
    '<!-- ref-section:start -->',
    '## References',
    'DontIndexThis',
    '<!-- ref-section:end -->',
  ].join('\n'),
};

it('新增与替换核对实际页面，去除过期索引后仍能识别漏存和重复页', async () => {
  const b = await store.createBook(book);
  const { source } = await store.addBookSource(b.id, {
    title: '材料.pdf',
    kind: 'file',
    meta: { docFormat: 'pdf', pageCount: 7 },
    content:
      '<!-- page:1 -->\nPage one.\n<!-- page:1 -->\nMore.\n<!-- page:2 -->\nPage two.\n<!-- page:8 -->\ninvalid',
  });
  expect(source.pageCheck).toMatchObject({
    totalPages: 7,
    markedPages: 2,
    duplicate: '1',
    missing: '3–7',
    outOfRange: '8',
  });
  const updated = await store.updateBookSourceContent(
    b.id,
    source.id,
    '<!-- page:1 -->\nA valid and sufficiently long introduction.\n<!-- page:2 -->\nA valid and sufficiently detailed conclusion.',
    { pageCount: 2, docFormat: 'pdf' },
  );
  expect(updated.source.pageCheck).toEqual({ totalPages: 2, markedPages: 2, textPages: 2, indexedPages: 2 });
  // An old extraction may be intact even when its matching FTS row is absent.
  store.database.prepare('DELETE FROM source_page_checks WHERE book_id=?').run(b.id);
  store.database
    .prepare('DELETE FROM source_chunks_fts WHERE book_id=? AND source_id=? AND chunk_id=?')
    .run(b.id, source.id, source.id + '#1');
  store.close();
  store = new BookStore(dir);
  const older = (await store.getBook(b.id, 'summary'))!.sources![0]!;
  expect(older.pageCheck).toMatchObject({ markedPages: 2, textPages: 2, indexedPages: 1, unindexed: '2' });
  expect((await store.getBookSource(b.id, source.id))!.content).toContain('conclusion');
});

it('暂存时核对缺页、空图、标题和正文，旧书重开及备份恢复仍能核对，原文行号不变', async () => {
  const { draftId, source } = await store.stageSource(undefined, document);
  expect(source.pageCheck).toMatchObject({
    totalPages: 8,
    markedPages: 7,
    textPages: 6,
    indexedPages: 5,
    missing: '5',
    blank: '2',
    titleOnly: '3',
    sparse: '4',
    references: '8',
  });
  expect(store.listDraft(draftId)[0]!.pageCheck).toEqual(source.pageCheck);
  const b = await store.createBook({ ...book, sourceDraft: { id: draftId, sourceIds: [source.id] } });
  expect((await store.getBookSource(b.id, source.id))?.content).toBe(document.content);
  expect(await store.searchSourceChunks(b.id, 'DontIndexThis')).toEqual([]);
  expect(await store.searchSourceChunks(b.id, 'checkable')).toMatchObject([{ pageNum: 7, lineStart: 14 }]);
  store.close();
  store = new BookStore(dir);
  expect((await store.getBook(b.id, 'summary'))!.sources![0]!.pageCheck).toEqual(source.pageCheck);
  const backup = await store.exportBackup(b.id);
  expect(backup?.sources?.[0]).not.toHaveProperty('pageCheck');
  const restored = await store.restoreBackup(backup);
  expect((await store.getBook(restored.id, 'summary'))!.sources![0]!.pageCheck).toEqual(source.pageCheck);
});
