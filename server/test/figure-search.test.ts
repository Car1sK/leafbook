import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { BookStore } from '../src/storage/book-store.js';
import { buildGroundedSourceContext } from '../src/ai/source-context.js';
import { hasReviewBody } from '../src/ai/review-evidence.js';
import { buildChunksForSource } from '../src/ai/source-chunks.js';
import { zipFiles } from './pptx-fixture.js';

it('图注末尾的单词留在同页图表中，不能作为孤立检索结果，也不能并入下一页', () => {
  const chart = [
    '【图表文字，自动识别，数值、行列与连线须核对原图】',
    ...Array.from({ length: 16 }, () => '│ ' + ' '.repeat(63) + 'item price'),
    '│ final.',
    '│ payoff.',
  ].join('\n');
  const chunks = buildChunksForSource('<!-- page:9 -->\n' + chart + '\n<!-- page:10 -->\n│ next chart');
  expect(chunks.map((c) => [c.pageNum, c.lineStart, c.lineEnd])).toEqual([
    [9, 2, 20],
    [10, 22, 22],
  ]);
  expect(chunks[0]?.text).toBe(chart);
  expect(chunks[1]?.text).toBe('│ next chart');
  expect(chunks[1]?.chunkIndex).toBe(1);
});

it('离线按词选段也不让图表提醒挤掉真正讲该词的原文，提醒本身不能当作答依据', () => {
  const label = '【图表文字，自动识别，数值、行列与连线须核对原图】';
  const evidence = buildGroundedSourceContext({
    queryText: '自动识别',
    budgetChars: 220,
    sources: [
      {
        kind: 'file',
        title: '讲义',
        content:
          '<!-- page:1 -->\n' +
          label +
          '\n│ Market quantity and price ' +
          '12 '.repeat(50) +
          '\n<!-- page:2 -->\n自动识别指计算机从输入中提取信息。' +
          '例子。'.repeat(40),
      },
    ],
  });
  expect(evidence.citations.map((c) => c.pageNum)).toEqual([2]);
  expect(hasReviewBody(label)).toBe(false);
  expect(hasReviewBody(label + '\n│ Market | 30')).toBe(true);
});

it('升级可见区域识别后，旧课件的重复缓存一起失效，重开后只复用新结果', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'visible-slides-'));
  let scans = 0;
  const reader = {
    async read() {
      return [{ page: 1, text: ++scans === 1 ? 'obsoletecaption' : 'visiblecaption' }];
    },
    close() {},
  };
  let store = new BookStore(dir, undefined, reader);
  try {
    const books: string[] = [];
    const original = zipFiles({ 'ppt/presentation.xml': '<presentation/>' });
    for (const title of ['甲', '乙']) {
      const book = await store.createBook({
        title,
        overview: '',
        chapters: [{ title, summary: '', keyConcepts: [] }],
      });
      books.push(book.id);
      await store.addBookSource(
        book.id,
        {
          kind: 'file',
          title: '课件.pptx',
          content: '<!-- page:1 -->\noriginalbody',
          meta: { docFormat: 'pptx', pageCount: 1 },
        },
        original,
      );
      await store.waitForFigures();
    }
    expect(scans).toBe(1);
    // A library created before the visible-region reader had no migration marker.
    store.database.prepare('DELETE FROM schema_meta WHERE key=?').run('figure_search_text_v2');
    store.close();
    store = new BookStore(dir, undefined, reader);
    for (const id of books) {
      expect(await store.searchSourceChunks(id, 'obsoletecaption')).toHaveLength(0);
      expect(await store.searchSourceChunks(id, 'originalbody')).toHaveLength(1);
    }
    await store.waitForFigures();
    expect(scans).toBe(2);
    for (const id of books) expect(await store.searchSourceChunks(id, 'visiblecaption')).toHaveLength(1);
    store.close();
    store = new BookStore(dir, undefined, reader);
    await store.waitForFigures();
    expect(scans).toBe(2);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('补齐图表只为实际改变的片段重新计算向量', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'indexed-figure-'));
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const embedded: string[] = [];
  const store = new BookStore(
    dir,
    {
      async embed(texts, kind) {
        if (kind === 'passage') embedded.push(...texts);
        return texts.map(() => new Float32Array([0.5, 0.5]));
      },
    },
    {
      async read() {
        await waiting;
        return [{ page: 2, text: 'unit cost | 29' }];
      },
      close() {},
    },
  );
  try {
    const b = await store.createBook({
      title: '课程',
      learningMode: 'review',
      overview: '',
      chapters: [{ title: '成本', summary: '', keyConcepts: [] }],
    });
    const { source } = await store.addBookSource(
      b.id,
      {
        title: '原题.pptx',
        kind: 'file',
        content: '<!-- page:1 -->\n第一页不变\n<!-- page:2 -->\n比较成本\n<!-- page:3 -->\n第三页也不变',
        meta: { docFormat: 'pptx', pageCount: 3 },
      },
      zipFiles({ 'ppt/presentation.xml': '<a/>' }),
    );
    const view = (await store.getBook(b.id, 'summary'))!;
    await store.semanticHits(view, ['成本'], [source.id]);
    expect(embedded).toHaveLength(3);
    release();
    await store.waitForFigures();
    await store.semanticHits(view, ['成本'], [source.id]);
    expect(embedded).toHaveLength(4);
    expect(embedded.at(-1)).toContain('unit cost');
    expect(embedded.at(-1)).not.toContain('比较成本');
    expect((await store.searchSourceChunks(b.id, '比较成本'))[0]?.text).toBe('比较成本');
    expect(embedded.at(-1)).not.toMatch(/自动识别|须核对原图|│/);
    expect(await store.searchSourceChunks(b.id, '自动识别')).toEqual([]);
    const quoted = await store.searchSourceChunks(b.id, 'unit cost');
    expect(quoted[0]?.text).toContain('须核对原图');
    expect(quoted[0]?.text).toContain('unit cost | 29');
  } finally {
    release();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(['Samples from the valley.', '## Table 3 (unit: years)'])(
  '文字和图表分开检索，引用图表时带回同页说明和表头，不带相邻题目 %s',
  async (description) => {
    const dir = await mkdtemp(join(tmpdir(), 'geology-'));
    const caption = 'Layer | Age (years)\n' + 'A | 2000\n'.repeat(142) + 'Granite | 2200';
    const store = new BookStore(dir, undefined, {
      read: async () => [{ page: 2, text: caption }],
      close() {},
    });
    try {
      const b = await store.createBook({
        title: '岩层',
        overview: '',
        learningMode: 'review',
        chapters: [{ title: '测年', summary: '', keyConcepts: [] }],
      });
      const { source } = await store.addBookSource(
        b.id,
        {
          kind: 'file',
          title: 'Rocks.pptx',
          content:
            '<!-- page:1 -->\nProblem 1. Other material.\n<!-- page:2 -->\n' +
            description +
            '\n<!-- page:3 -->\n' +
            'Irrelevant material. '.repeat(160),
          meta: { docFormat: 'pptx', pageCount: 3 },
        },
        zipFiles({ 'ppt/presentation.xml': '<a/>' }),
      );
      await store.waitForFigures();
      const book = (await store.getBook(b.id, 'summary'))!;
      const ctx = await store.groundSources(book, 'Granite', 2300, [source.id], '', undefined, 'Granite');
      expect(ctx.promptText).toContain('Granite | 2200');
      expect(ctx.promptText).toContain('Layer | Age (years)');
      expect(ctx.promptText).toContain(description);
      expect(ctx.promptText).not.toContain('Other material');
      expect(ctx.citations.map((c) => c.tag)).toEqual(['S1:p2']);
      expect(store.citedText(book, ctx.citations)).toContain('Granite | 2200');
      const lesson = await store.groundSources(book, '比较岩石', 2300, [source.id], '', {
        methods: [{ name: '比较岩石', queries: ['Granite'], sourceIds: [source.id], scope: [] }],
        restricted: true,
        excluded: [],
        scopeSourceIds: [],
      });
      expect(lesson.promptText).toContain(description);
      expect(lesson.promptText).toContain('Layer | Age (years)');
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it('旧书保留已识别原页，只重建混合索引，重开时正文和表格仍可独立检索', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'old-figure-'));
  let scans = 0;
  const reader = {
    async read() {
      scans++;
      return [{ page: 1, text: 'Sediment | 48' }];
    },
    close() {},
  };
  let store = new BookStore(dir, undefined, reader);
  try {
    const b = await store.createBook({
      title: 'Science',
      overview: '',
      chapters: [{ title: 'A', summary: '', keyConcepts: [] }],
    });
    const { source } = await store.addBookSource(
      b.id,
      {
        kind: 'file',
        title: 'Cores.pptx',
        content: '<!-- page:1 -->\nThe native description.',
        meta: { docFormat: 'pptx', pageCount: 1 },
      },
      zipFiles({ 'ppt/presentation.xml': '<a/>' }),
    );
    await store.waitForFigures();
    // Recreate the previous version's mixed row in this disposable fixture.
    store.database.prepare("DELETE FROM schema_meta WHERE key='separate_figures_v1'").run();
    store.database
      .prepare('UPDATE source_chunks SET text=? WHERE chunk_index=0')
      .run('The native description.\n【图表文字，自动识别，数值、行列与连线须核对原图】\n│ Sediment | 48');
    store.close();
    store = new BookStore(dir, undefined, reader);
    await store.waitForFigures();
    expect(scans).toBe(1);
    expect((await store.searchSourceChunks(b.id, 'native'))[0]?.text).toBe('The native description.');
    expect((await store.searchSourceChunks(b.id, 'Sediment'))[0]?.text).toContain('Sediment | 48');
    expect((await store.getBookSource(b.id, source.id))?.pageCheck?.indexedPages).toBe(1);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('大量短图中文字不能挤掉原文通道，同时保留可匹配的图表', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leaf-diagram-'));
  const count = 90;
  const store = new BookStore(
    dir,
    {
      async embed(texts, kind) {
        return texts.map(
          (t) =>
            new Float32Array([
              kind === 'query' || t.includes('diagram') ? 1 : t.includes('valve') ? 0.95 : 0.1,
              0,
            ]),
        );
      },
    },
    {
      async read() {
        return Array.from({ length: count }, (_, i) => ({
          page: i + 1,
          text: 'diagram | ' + (i === 3 ? 'uniqueval' : 'x') + ' | 8 | 2 | 1',
        }));
      },
      close() {},
    },
  );
  try {
    const b = await store.createBook({
      title: 'Mechanics',
      overview: '',
      chapters: [{ title: '课', summary: '', keyConcepts: [] }],
    });
    const content = Array.from(
      { length: count },
      (_, i) =>
        '<!-- page:' +
        (i + 1) +
        ' -->\n' +
        (i === 65 ? 'Opening the valve equalizes the pressures on the two sides.' : '## Section ' + i),
    ).join('\n');
    const { source } = await store.addBookSource(
      b.id,
      { kind: 'file', title: 'Demo.pptx', content, meta: { docFormat: 'pptx', pageCount: count } },
      zipFiles({ 'ppt/presentation.xml': '<a/>' }),
    );
    await store.waitForFigures();
    const book = (await store.getBook(b.id, 'summary'))!;
    const [hits] = await store.semanticHits(book, ['两侧气压如何变化？'], [source.id]);
    expect(hits?.some((h) => h.text.includes('Opening the valve'))).toBe(true);
    expect(hits?.some((h) => h.text.includes('diagram'))).toBe(true);
    const g = await store.groundSources(book, 'uniqueval', 1200, [source.id]);
    expect(g.promptText).toContain('uniqueval');
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('删除暂存资料后，迟到的图表识别不能恢复原文、向量或检索记录', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'late-figure-'));
  let begin!: () => void, release!: () => void;
  const started = new Promise<void>((yes) => {
    begin = yes;
  });
  const waiting = new Promise<void>((yes) => {
    release = yes;
  });
  const store = new BookStore(dir, undefined, {
    async read() {
      begin();
      await waiting;
      return [{ page: 1, text: 'private image data' }];
    },
    close() {},
  });
  try {
    const upload = await store.stageSource(
      undefined,
      {
        kind: 'file',
        title: '练习.pptx',
        content: '<!-- page:1 -->\nTitle',
        meta: { docFormat: 'pptx', pageCount: 1 },
      },
      zipFiles({ 'ppt/presentation.xml': '<a/>' }),
    );
    await started;
    await store.removeDraftSource(upload.draftId, upload.source.id);
    release();
    await store.waitForFigures();
    expect(store.listDraft(upload.draftId)).toEqual([]);
    expect(await store.searchSourceChunks(upload.draftId, 'private')).toEqual([]);
    expect(store.database.prepare('select count(*) n from source_figures').get()!.n).toBe(0);
  } finally {
    release();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('从原件读取的图表文字仅进检索，保留原题页码、手动核对和原件指纹，重开不重复识别，删除后清理', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'figure-'));
  let scans = 0;
  const reader = {
    async read() {
      scans++;
      return [{ page: 2, text: 'Buyer | Price\\nTom | 30\\nAlice | 59'.replaceAll('\\n', '\n') }];
    },
    close() {},
  };
  let store = new BookStore(dir, undefined, reader);
  try {
    const b = await store.createBook({
      title: '课程',
      learningMode: 'review',
      overview: '',
      chapters: [{ title: '价格', summary: '', keyConcepts: [] }],
    });
    const content =
      '<!-- page:1 -->\nIntroduction\n<!-- page:2 -->\n（本页主要为图片或公式截图，未提取到可选中文字）\n<!-- page:3 -->\nA third page.';
    const { source } = await store.addBookSource(
      b.id,
      { title: '课堂.pptx', kind: 'file', content, meta: { docFormat: 'pptx', pageCount: 3 } },
      zipFiles({ 'ppt/presentation.xml': '<a/>' }),
    );
    await store.waitForFigures();
    const full = (await store.getBook(b.id))!;
    const ground = await store.groundSources(full, 'Alice', 3000, [source.id]);
    expect(ground.promptText).toContain('Alice | 59');
    expect(ground.citations.find((c) => c.pageNum === 2)?.tag).toBe('S1:p2');
    expect(store.citedText(full, ground.citations)).toContain('Alice | 59');
    const review = await store.groundSources(full, 'Buyer', 3000, [source.id], '', {
      methods: [{ name: '报价', sourceIds: [source.id], queries: ['Alice'], scope: [] }],
      scopeSourceIds: [],
      excluded: [],
    });
    expect(review.promptText).toContain('Alice | 59');
    expect((await store.searchSourceChunks(b.id, 'Alice')).map((h) => h.pageNum)).toEqual([2]);
    const doc = await store.getBookSource(b.id, source.id);
    expect(doc?.content).toBe(content);
    expect(doc?.pageCheck).toMatchObject({ markedPages: 3, textPages: 2, indexedPages: 3, figures: '2' });
    expect(doc?.pageCheck?.blank).toBeUndefined();
    expect(JSON.stringify(await store.exportBackup(b.id))).not.toContain('Alice | 59');
    store.close();
    store = new BookStore(dir, undefined, reader);
    await store.waitForFigures();
    expect(scans).toBe(1);
    expect((await store.getBookSource(b.id, source.id))?.figures?.[0]?.page).toBe(2);
    await store.deleteBookSource(b.id, source.id);
    expect(await store.searchSourceChunks(b.id, 'Alice')).toEqual([]);
    expect(store.database.prepare('SELECT count(*) n FROM source_figures').get()!.n).toBe(0);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
