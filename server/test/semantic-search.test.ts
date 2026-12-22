import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { BookStore } from '../src/storage/book-store.js';
import type { Encoder } from '../src/ai/semantic-encoder.js';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'leafbook-vectors-'));
});
let passages = 0;
const encoder: Encoder = {
  async embed(texts, kind) {
    if (kind === 'passage') passages += texts.length;
    return texts.map(text =>
      /洋流|ocean currents/i.test(text) ? new Float32Array([1, 0]) : new Float32Array([0, 1]),
    );
  },
};
const deck = (answer: string) =>
  Array.from(
    { length: 137 },
    (_, i) =>
      '<!-- page:' +
      (i + 1) +
      ' -->\n## Segment ' +
      i +
      '\n' +
      (i === 109 ? answer : 'Supply, costs and demand in markets. '.repeat(6)),
  ).join('\n');
let store: BookStore;
afterEach(async () => {
  store?.close();
  await rm(directory, { recursive: true, force: true });
});

it('向量后台索引第一批覆盖全篇，替换文件后旧批次不能写回相同页号', async () => {
  let release!: () => void, signal!: () => void;
  const waiting = new Promise<void>(yes => {
    release = yes;
  });
  const started = new Promise<void>(yes => {
    signal = yes;
  });
  const batches: string[][] = [];
  const blocker: Encoder = {
    async embed(texts, kind) {
      if (kind === 'passage') {
        batches.push(texts);
        if (batches.length === 1) {
          signal();
          await waiting;
        }
      }
      return encoder.embed(texts, kind);
    },
  };
  store = new BookStore(directory, blocker);
  const book = await store.createBook({
    title: '课堂',
    overview: '',
    sources: [{ title: 'Deck', kind: 'file', content: deck('Ocean currents from the old version.') }],
    chapters: [{ title: '导读', summary: '', keyConcepts: [] }],
  });
  const id = book.sources![0]!.id;
  await started;
  const first = batches[0]!.join('\n');
  expect(first).toContain('Segment 0\n');
  expect(first).toContain('Segment 68\n');
  expect(first).toContain('Segment 136\n');
  const newer = await store.updateBookSourceContent(
    book.id,
    id,
    '<!-- page:1 -->\nOcean currents from the new version.\n<!-- page:2 -->\nGoods and prices.',
  );
  release();
  const hits = await store.semanticHits(newer.book, ['洋流'], [id]);
  expect(hits[0]![0]!.text).toContain('new version');
  expect(hits[0]).toHaveLength(2);
  await store.deleteBookSource(book.id, id);
  expect((await store.semanticHits(newer.book, ['洋流'], [id])).flat()).toEqual([]);
});

it('模型不可用时保留原文检索，临时向量不进入单书备份', async () => {
  store = new BookStore(directory, {
    async embed() {
      throw Error('offline');
    },
  });
  const b = await store.createBook({
    title: '课堂',
    overview: '',
    learningMode: 'review',
    sources: [{ kind: 'file', title: 'Source', content: deck('quartzneedle') }],
    chapters: [{ title: '问题', keyConcepts: [], summary: '' }],
  });
  const g = await store.groundSources(b, 'quartzneedle', 1200, [b.sources![0]!.id]);
  expect(g.citations.map(c => c.pageNum)).toContain(110);
  expect(JSON.stringify(await store.exportBackup(b.id))).not.toContain('e5_v1');
});

it('同一关键词命中上百页，语义与标题选出后半本的对应考法，语义相近本身不能充当原题', async () => {
  store = new BookStore(directory, encoder);
  const content = deck(
    'Ocean currents redistribute heat around the globe. ' + 'A textbook chapter. '.repeat(12),
  ).replaceAll('## Segment', '## Flow');
  const b = await store.createBook({
    title: '地理',
    overview: '',
    learningMode: 'review',
    sources: [{ kind: 'file', title: 'Lecture', content }],
    chapters: [
      {
        title: '流动',
        summary: '',
        keyConcepts: [],
        sourceRefs: ['S1'],
        review: {
          scopeSourceIds: [],
          excluded: [],
          restricted: true,
          methods: [
            { name: '分析洋流', scope: [], queries: ['Flow'], sourceIds: ['S1'] },
            { name: '洋流题的评分规则', scope: [], queries: ['rubric'], sourceIds: ['S1'] },
          ],
        },
      },
    ],
  });
  const c = b.chapters[0]!;
  const result = await store.groundSources(b, c.title, 4000, c.sourceRefs, '', c.outline!.review);
  expect(result.evidence![0]!.support).toContain('S1:p110');
  expect(result.evidence![1]).toMatchObject({ support: [], examples: [] });
});

it('中英文无共同词时从后半本找回原页，重开复用向量，章外材料不能混进来', async () => {
  store = new BookStore(directory, encoder);
  const book = await store.createBook({
    title: '海洋',
    overview: '',
    learningMode: 'review',
    sources: [
      { kind: 'file', title: 'Lecture', content: deck('Ocean currents redistribute heat around the globe.') },
      { kind: 'file', title: 'Unrelated', content: 'Ocean currents private material.' },
    ],
    chapters: [{ title: '洋流', summary: '', keyConcepts: [], sourceRefs: ['S1'] }],
  });
  const id = book.sources![0]!.id;
  const find = () => store.groundSources(book, '洋流有何作用', 1500, [id], undefined, undefined, '洋流有何作用');
  const result = await find();
  expect(result.citations.map(c => c.pageNum)).toContain(110);
  expect(result.promptText).toContain('redistribute heat');
  expect(result.promptText).not.toContain('private');
  const before = passages;
  store.close();
  store = new BookStore(directory, encoder);
  expect((await find()).citations.map(c => c.pageNum)).toContain(110);
  expect(passages - before).toBeLessThanOrEqual(1);
});
