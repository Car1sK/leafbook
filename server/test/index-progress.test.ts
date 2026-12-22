import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { BookStore } from '../src/storage/book-store.js';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { zipFiles } from './pptx-fixture.js';
import { localReviewGaps, markPendingSources } from '../src/ai/review-lesson.js';

it('区分尚在索引、原件没有可读文字和已查完却没找到匹配项，不用其它章节的进度误导读者', () => {
  const guide = {
    scopeSourceIds: [],
    excluded: [],
    methods: [{ name: '比较', scope: [], sourceIds: ['focus'], queries: [] }],
  };
  const lesson = () => ({
    tasks: [{ name: '比较', scope: [], support: [], examples: [] }],
    hasSources: true,
  });
  const pending = lesson();
  markPendingSources(pending, guide, ['focus'], [{ id: 'focus', semantic: 'building' }]);
  expect(localReviewGaps(pending)).toContain('语义检索');
  expect(localReviewGaps(pending)).not.toContain('补充');
  const empty = lesson();
  markPendingSources(empty, guide, ['focus'], [{ id: 'focus', semantic: 'empty' }]);
  expect(localReviewGaps(empty)).toContain('未提取到');
  const miss = lesson();
  markPendingSources(
    miss,
    guide,
    ['focus'],
    [
      { id: 'other', semantic: 'building' },
      { id: 'focus', semantic: 'ready' },
    ],
  );
  expect(localReviewGaps(miss)).toContain('未找到');
  expect(localReviewGaps(miss)).not.toMatch(/语义检索|未提取到/);
});

it('资料进度仅返回本书状态，文字先可搜，图表和语义完成后读到新的页数', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'index-state-'));
  let done!: () => void;
  const pending = new Promise<void>((resolve) => {
    done = resolve;
  });
  const store = new BookStore(
    dir,
    {
      async embed(xs) {
        await pending;
        return xs.map(() => new Float32Array([1, 0]));
      },
    },
    {
      async read() {
        await pending;
        return [{ page: 2, text: 'mean | 25' }];
      },
      close() {},
    },
  );
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    const origin = 'http://127.0.0.1:' + address.port;
    server.on('request', createApp({ bookStore: store, port: address.port } as CreateAppOptions));
    const seed = { title: 'book', overview: '', chapters: [{ title: 'A', keyConcepts: [], summary: '' }] };
    const b = await store.createBook(seed);
    const other = await store.createBook({
      ...seed,
      sources: [{ kind: 'text', title: 'other', content: 'not in scope' }],
    });
    const { source } = await store.addBookSource(
      b.id,
      {
        kind: 'file',
        title: 'private-title.pptx',
        meta: { docFormat: 'pptx', pageCount: 2 },
        content:
          '<!-- page:1 -->\nfirst material visible\n<!-- page:2 -->\n（本页主要为图片或公式截图，未提取到可选中文字）',
      },
      zipFiles({ 'ppt/presentation.xml': '<p/>' }),
    );
    const read = async () => {
      const res = await fetch(origin + '/api/books/' + b.id + '/source-index', { headers: { origin } });
      expect(res.ok).toBe(true);
      expect(res.headers.get('cache-control')).toContain('no-store');
      const { sources } = await res.json();
      expect(JSON.stringify(sources)).not.toMatch(/private-title|first material|mean|not in scope/);
      expect(JSON.stringify(sources)).not.toContain(other.sources![0]!.id);
      return sources;
    };
    expect(await read()).toMatchObject([
      { id: source.id, semantic: 'building', figures: 'reading', pageCheck: { indexedPages: 1 } },
    ]);
    expect(await store.searchSourceChunks(b.id, 'first')).toHaveLength(1);
    done();
    await store.waitForFigures();
    const view = (await store.getBook(b.id, 'summary'))!;
    await store.semanticHits(view, ['test']);
    expect(await read()).toMatchObject([
      { id: source.id, semantic: 'ready', figures: 'ready', pageCheck: { indexedPages: 2 } },
    ]);
    await store.deleteBookSource(b.id, source.id);
    expect(await read()).toEqual([]);
  } finally {
    done();
    server.closeAllConnections();
    server.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('没有语义模型时提示关键词检索，空原页和关联代码不假报语义已就绪', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'index-plain-'));
  const store = new BookStore(dir);
  try {
    const b = await store.createBook({
      title: 'B',
      overview: '',
      chapters: [{ title: 'C', summary: '', keyConcepts: [] }],
      sources: [
        { kind: 'file', title: 'Quiz', content: 'hello' },
        {
          kind: 'file',
          title: 'Image',
          content: '<!-- page:1 -->\n（本页主要为图片或公式截图，未提取到可选中文字）',
          meta: { pageCount: 1 },
        },
        { kind: 'local-file', title: 'code', content: 'export const test = 1;' },
      ],
    });
    expect(store.sourceIndex(b.id).map((x) => x.semantic)).toEqual(['keywords', 'empty', 'keywords']);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
