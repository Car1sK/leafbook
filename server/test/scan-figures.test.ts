import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MAX_SOURCE_CHARS } from '../src/source-limits.js';
import { BookStore } from '../src/storage/book-store.js';
import type { FigureFile } from '../src/storage/source-figures.js';
import { smallPdf } from './pdf-fixture.js';

const pdf = smallPdf('', '', '');
const figures = ['firstchart', 'middlechart', 'lastchart'].map((text, i) => ({ page: i + 1, text }));
let directory: string;
let store: BookStore;
const reads: (number[] | undefined)[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'scan-figures-'));
  reads.length = 0;
  store = new BookStore(directory, undefined, {
    async read(file: FigureFile) {
      reads.push(file.scanPages);
      // Even if the reader returns every page, scanned pages must stay out of the index.
      return figures;
    },
    close() {},
  });
});

afterEach(async () => {
  store.close();
  await rm(directory, { recursive: true, force: true });
});

async function add(scanPages?: number[]) {
  const book = await store.createBook({
    title: '课程', overview: '', chapters: [{ title: '练习', summary: '', keyConcepts: [] }],
  });
  const { source } = await store.addBookSource(book.id, {
    kind: 'file', title: '讲义.pdf',
    content: figures.map(({ page }) => '<!-- page:' + page + ' -->\n' +
      (scanPages?.includes(page) ? 'scannedbody' : 'originalbody')).join('\n'),
    meta: { docFormat: 'pdf', pageCount: 3, scanPages },
  }, pdf);
  await store.waitForFigures();
  expect(store.sourceIndex(book.id)[0]?.figures).toBe('ready');
  return { id: book.id, get: () => store.getBookSource(book.id, source.id) };
}

it('混合 PDF 只补未扫描的页，同一文件的旧记录仍能识别所有图表', async () => {
  const mixed = await add([1, 3]);
  expect(reads).toEqual([[1, 3]]);
  expect((await mixed.get())?.figures).toEqual([figures[1]]);
  expect((await mixed.get())?.pageCheck?.figures).toBe('2');
  expect(await store.searchSourceChunks(mixed.id, 'firstchart')).toHaveLength(0);
  expect((await store.searchSourceChunks(mixed.id, 'middlechart')).map(hit => hit.pageNum)).toEqual([2]);
  expect((await store.searchSourceChunks(mixed.id, 'scannedbody')).map(hit => hit.pageNum).sort()).toEqual([1, 3]);
  await add([1, 3]);
  expect(reads).toHaveLength(1);
  const legacy = await add();
  expect(reads).toEqual([[1, 3], undefined]);
  expect((await legacy.get())?.figures).toEqual(figures);
  expect((await mixed.get())?.figures).toEqual([figures[1]]);
});

it('先有旧记录时复用完整缓存，按新记录的扫描页过滤，不改动旧记录', async () => {
  const legacy = await add();
  const mixed = await add([2]);
  expect(reads).toEqual([undefined]);
  expect((await mixed.get())?.figures).toEqual([figures[0], figures[2]]);
  expect(await store.searchSourceChunks(mixed.id, 'middlechart')).toHaveLength(0);
  expect(await store.searchSourceChunks(legacy.id, 'middlechart')).toHaveLength(1);
  expect((await legacy.get())?.figures).toEqual(figures);
});

it('全页已扫描时直接完成，空结果不能让同一文件的混合记录漏页', async () => {
  const full = await add([1, 2, 3]);
  expect(reads).toHaveLength(0);
  expect((await full.get())?.figures).toBeUndefined();
  const mixed = await add([1]);
  expect(reads).toEqual([[1]]);
  expect((await mixed.get())?.figures).toEqual(figures.slice(1));
});

it('旧缓存达到图表文字上限时，跳过扫描页后仍会读取后续页', async () => {
  const legacy = await add();
  store.database.prepare('UPDATE source_figures SET figures=?,extra_chars=? WHERE book_id=?')
    .run(JSON.stringify(figures.slice(0, 2)), MAX_SOURCE_CHARS, legacy.id);
  const mixed = await add([1, 2]);
  expect(reads).toEqual([undefined, [1, 2]]);
  expect((await mixed.get())?.figures).toEqual([figures[2]]);
});

it('图表线程只处理未扫描的原页，页码不重排', async () => {
  const path = join(directory, 'mixed.pdf');
  await writeFile(path, pdf);
  const digest = createHash('sha256').update(pdf).digest('hex');
  const worker = new Worker(new URL('../src/ai/figure-dev.ts', import.meta.url), { execArgv: [] });
  const pages: number[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      worker.once('error', reject);
      worker.on('message', reply => {
        if (reply.progress) pages.push(reply.progress);
        else if (reply.figures) resolve();
        else reject(new Error('图表线程未返回结果'));
      });
      worker.postMessage({ path, digest, format: 'pdf', size: pdf.length, scanPages: [1, 3] });
    });
    expect(pages).toEqual([2]);
  } finally {
    await worker.terminate();
  }
});
