import { expect, it } from 'vitest';
import { reviewInventory } from '../src/ai/review-materials.js';
import { compileReviewPlan, studyOutline } from '../src/ai/review-plan.js';
import type { BookSource } from '../src/types.js';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { BookStore } from '../src/storage/book-store.js';
import { outlineSnapshot } from '../src/outline-snapshot.js';
import { questionParts } from '../src/ai/question-parts.js';
import type { ExternalSourceChunkHit } from '../src/ai/source-context.js';

function source(title: string, content: string, id: string): BookSource {
  return {
    id,
    kind: 'file',
    title,
    content,
    addedAt: '2025-01-01',
    charCount: content.length,
    meta: { docFormat: 'pdf', pageCount: 9 },
  };
}

const sources = [
  source('期中试卷', '<!-- page:4 -->\n## Problem 3\nCalculate the convolution of two signals.', 'paper'),
  source(
    'Lecture 12',
    '<!-- page:2 -->\n## Turning points\nIdentify a critical point.\n<!-- page:7 -->\n## Convolution theorem\nUse the integral representation for bounded functions.',
    'notes',
  ),
  source('期末试卷', '<!-- page:1 -->\n## Problem 3\nCompute the roots of the equation.', 'final'),
];
const method = { name: '卷积', queries: ['convolution theorem'], sourceRefs: ['S1'], questions: ['S1Q1'] };
const plan = { title: '卷积', summary: '推导卷积公式', sourceRefs: ['S1', 'S2'], methods: [method] };

it('把题、讲义的原文页一起交给开讲和备份，拒绝不存在的页和短语', () => {
  const pages = [
    { source: 'S2', page: 7, phrase: 'Convolution theorem' },
    { source: 'S2', page: 2, phrase: 'Convolution theorem' },
    { source: 'S3', page: 1, phrase: 'absent formula' },
  ];
  const c = compileReviewPlan(reviewInventory({ title: '复习', sources }), {
    chapters: [{ ...plan, methods: [{ ...method, pages }] }],
  }).chapters[0]!;
  expect(c.sourceRefs).toEqual(['S1', 'S2']);
  const g = studyOutline(c.review, c.title, c.summary, sources, '').review!;
  expect(g.methods[0]?.questions?.[0]).toMatchObject({ sourceId: 'paper', pageNum: 4 });
  expect(g.methods[0]?.pages).toEqual([{ sourceId: 'notes', pageNum: 7, label: 'Convolution theorem' }]);
});

it('同名考法在不同试卷里分别保留；遗漏题签和讲义页时用唯一的原词定位', () => {
  const linked = compileReviewPlan(reviewInventory({ title: '复习', sources }), {
    chapters: [
      {
        title: '期中',
        sourceRefs: ['S1', 'S2'],
        methods: [
          { name: '第3题', queries: ['convolution of two signals', 'convolution theorem'], sourceRefs: ['S1'] },
        ],
      },
      { title: '期末', methods: [{ name: '第3题', queries: ['roots'], questions: ['S3Q1'], sourceRefs: ['S3'] }] },
    ],
  }).chapters;
  expect(linked).toHaveLength(2);
  expect(linked[0]?.review.methods[0]).toMatchObject({
    questions: [{ sourceId: 'S1', pageNum: 4 }],
    pages: [{ sourceId: 'S2', pageNum: 7 }],
  });
  expect(linked[1]?.sourceRefs).toEqual(['S3']);
});

it('新建、追加、调纲、手工润色和重开都保留可核对的卷题和讲义页', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'study-plan-'));
  const store = new BookStore(dir);
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    const port = address.port,
      origin = 'http://127.0.0.1:' + port;
    const replies: unknown[] = [
      { chapters: [{ ...plan, methods: [{ ...method, queries: ['convolution'] }] }] },
      { title: '求根', summary: '期末练习', methods: [{ name: '求根', questions: ['S3Q1'], sourceRefs: ['S3'] }] },
    ];
    const aiProvider = {
      streamText: async () => ({ text: JSON.stringify(replies.shift()), modelUsed: 'test', providerUsed: 'api-key' }),
    };
    server.on('request', createApp({ port, bookStore: store, aiProvider } as unknown as CreateAppOptions));
    async function post(path: string, body: unknown) {
      const r = await fetch(origin + '/api/books/' + path, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await r.json();
      expect(r.ok, JSON.stringify(result.error)).toBeTruthy();
      return result.book;
    }
    const b = await post('generate-outline', { title: '复习', learningMode: 'review', sources });
    const next = await post(b.id + '/chapters', { direction: '补上期末求根题' });
    expect(next.chapters[1].outline?.review.methods[0].questions?.[0]).toMatchObject({
      sourceId: 'final',
      pageNum: 1,
    });
    replies.push({
      updates: [
        {
          id: b.chapters[0].id,
          summary: '用积分展开卷积',
          methods: [
            {
              name: '卷积',
              queries: ['convolution theorem'],
              sourceRefs: ['S2'],
              pages: [{ source: 'S2', page: 7, phrase: 'Convolution theorem' }],
            },
          ],
        },
      ],
      inserts: [{ title: '对照题', summary: '原卷', methods: [method] }],
    });
    const revised = await post(b.id + '/outline/adapt', { userNote: '补上对应讲义和对照练习' });
    expect(revised.chapters[2].outline.review.methods[0].questions[0].sourceId).toBe('paper');
    const updated = await store.updateOutline(b.id, {
      baseOutline: outlineSnapshot(revised),
      chapters: revised.chapters.map((c: (typeof b.chapters)[number], i: number) => ({
        id: c.id,
        title: c.title,
        summary: i ? c.summary : '用积分展开卷积，先讲动机',
        keyConcepts: c.keyConcepts,
      })),
    });
    const copy = await store.restoreBackup(await store.exportBackup(updated.id));
    const first = copy.chapters[0]!.outline!.review!;
    expect(first.methods[0]?.questions?.[0]).toMatchObject({ sourceId: 'paper', pageNum: 4 });
    expect(first.methods[0]?.pages?.[0]).toMatchObject({ sourceId: 'notes', pageNum: 7 });
  } finally {
    server.closeAllConnections();
    server.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('原题续页跟随题目，换表述时合并同题，禁止错卷的同号题和错题签', () => {
  const paper = source(
    '期中试卷',
    sources[0]!.content +
      '\n<!-- page:5 -->\n## Problem 3 (continued)\n(b) Draw the curve.\n## Problem 4\nFind the radius.',
    'paper',
  );
  const inv = reviewInventory({ title: '期中', sources: [paper, ...sources.slice(1)] });
  const c = compileReviewPlan(inv, {
    chapters: [
      {
        title: '第3题',
        sourceRefs: ['S1', 'S3'],
        methods: [
          {
            name: '第3题',
            sourceRefs: ['S1'],
            queries: ['Problem 3'],
            questions: ['S3Q1', 'S1Q2'],
            pages: [{ source: 'S3', page: 1, phrase: 'Problem 3' }],
          },
        ],
      },
    ],
  }).chapters[0]!;
  expect(c.sourceRefs).toEqual(['S1']);
  expect(c.review.methods[0]?.questions).toMatchObject([{ sourceId: 'S1', label: 'Problem 3' }]);
  expect(c.review.methods[0]?.pages).toEqual(
    expect.arrayContaining([
      { sourceId: 'S1', pageNum: 5, label: '(b) Draw the curve.' },
      { sourceId: 'S1', pageNum: 5, label: 'Problem 3' },
    ]),
  );
});

it('新增资料只带章节关联时核对原词，明确换卷与排除时不再混入同号旧卷', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'review-revision-'));
  const store = new BookStore(dir);
  try {
    const docs = [{ ...sources[0]!, title: '2024期末试卷' }, sources[1]!, { ...sources[2]!, title: '2025期末试卷' }];
    const title = '2024期末试卷第3题';
    const guide = compileReviewPlan(reviewInventory({ title: '期末', sources: docs }), {
      chapters: [{ title, summary: '练习', methods: [{ ...method, name: '第3题' }] }],
    });
    const b = await store.createBook({ title: '期末', learningMode: 'review', sources: docs, ...guide });
    const id = b.chapters[0]!.id;
    const added = await store.adaptOutlineNonDestructive(b.id, { updates: [{ id, sourceRefs: ['notes'] }] });
    expect(added.chapters[0]?.outline?.review?.methods[0]?.pages).toMatchObject([{ sourceId: 'notes', pageNum: 7 }]);
    const next = await store.updateOutline(b.id, {
      baseOutline: outlineSnapshot(added),
      chapters: [
        {
          id,
          title: '2025期末试卷第3题',
          summary: '练习',
        },
      ],
    });
    const ch = next.chapters[0]!;
    expect(ch.sourceRefs).toEqual(['final']);
    expect(ch.outline?.review?.methods[0]?.questions).toMatchObject([{ sourceId: 'final', pageNum: 1 }]);
    const evidence = await store.groundSources(next, ch.title, 5000, ch.sourceRefs, ch.summary, ch.outline?.review);
    expect(evidence.promptText).toContain('roots of the equation');
    expect(evidence.promptText).not.toContain('two signals');
    const narrowed = await store.adaptOutlineNonDestructive(b.id, {
      updates: [
        {
          id,
          sourceRefs: ['paper'],
          review: {
            restricted: true,
            scopeSourceIds: [],
            excluded: [],
            methods: [{ name: '第3题', scope: [], sourceIds: ['paper'], queries: ['Problem 3'] }],
          },
        },
      ],
    });
    expect(narrowed.chapters[0]?.sourceRefs).toEqual(['paper']);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('解法引用前问（包括跨行引用）不改变当前小问', () => {
  const data = [
    '(a) Find A.',
    '(b) Using the result in Part (a), find B.',
    '(c) Deduce C.',
    'Solution.',
    '(a) ANSWER_A',
    '(b) ANSWER_B',
    '(c) ANSWER_C. By',
    'part (b), the final value is 8.',
  ].join('\n');
  const page = { sourceId: 'a', chunkIndex: 1, pageNum: 1, text: data } as ExternalSourceChunkHit;
  const extract = (part: string) =>
    questionParts([{ hits: [page], solution: false }], part, false)
      .map((h) => h.text)
      .join('\n');
  expect(extract('2')).toContain('find B.');
  expect(extract('2')).not.toContain('final value');
  expect(extract('3')).toContain('final value');
});

it('同一页的不同小问和长讲义后半段都保留；明确排除的卷不能沿用旧题签', async () => {
  const pages = Array.from({ length: 16 }, (_, i) => ({
    source: 'S2',
    page: i + 1,
    phrase: 'Verified condition ' + (i + 1),
  }));
  const large = source(
    'Lecture proof',
    pages.map((p) => '<!-- page:' + p.page + ' -->\n' + p.phrase).join('\n'),
    'notes',
  );
  const docs = [sources[0]!, large, sources[2]!];
  const inv = reviewInventory({ title: '复习', sources: docs });
  const c = compileReviewPlan(inv, { chapters: [{ ...plan, methods: [{ ...method, pages }] }] }).chapters[0]!;
  expect(c.review.methods[0]?.pages).toHaveLength(16);
  const dir = await mkdtemp(join(tmpdir(), 'study-pages-'));
  const store = new BookStore(dir);
  try {
    const initial = await store.createBook({
      title: '复习',
      learningMode: 'review',
      overview: '',
      sources: docs,
      chapters: [c],
    });
    const copy = await store.restoreBackup(await store.exportBackup(initial.id));
    expect(copy.chapters[0]?.outline?.review?.methods[0]?.pages?.at(-1)?.pageNum).toBe(16);
    const withFilter = reviewInventory({ title: '复习', focusDirective: '排除 S1', sources: docs });
    const filtered = compileReviewPlan(
      withFilter,
      {
        chapters: [
          {
            title: '求根',
            methods: [
              {
                name: '求根',
                sourceRefs: ['S1', 'S3'],
                questions: ['S1Q1', 'S3Q1'],
              },
            ],
          },
        ],
      },
      'chapter',
    ).chapters[0]!;
    expect(filtered.review.restricted).toBe(true);
    expect(filtered.sourceRefs).toEqual(['S3']);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
