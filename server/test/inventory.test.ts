import { expect, it, vi } from 'vitest';
import { reviewInventory } from '../src/ai/review-materials.js';
import { recoverReviewGuide } from '../src/ai/review-recovery.js';
import { buildReviewOutlinePrompt, compileReviewPlan } from '../src/ai/review-plan.js';
import { BookStore } from '../src/storage/book-store.js';
import { SourceLibrary } from '../src/storage/source-library.js';
import * as sqlite from '../src/storage/sqlite-db.js';

function memoryStore() {
  const db = sqlite.openStudyBookDatabase(':memory:');
  const open = vi.spyOn(sqlite, 'openStudyBookDatabase').mockReturnValueOnce(db);
  try {
    return new BookStore(':memory:');
  } finally {
    open.mockRestore();
  }
}

const padding = 'Background reading only. '.repeat(1050);
const sheet = (title: string, content: string) => ({ title, kind: 'file' as const, content });

it('长资料建书和重新规划均从索引逐题找到同页多题及末页，编入计划的页码、行号指向原文', async () => {
  const store = memoryStore();
  try {
    const content = [
      '<!-- page:1 -->',
      '考试范围：定价。',
      '不考：沿革。',
      padding,
      '<!-- page:37 -->',
      '本页说明',
      '',
      '## Problem 6',
      'Find the initial price.',
      '<!-- page:38 -->',
      'Problem 6 (continued)',
      '(b) Repeat for three items.',
      'Problem 7: Find the price after tax.',
      'Question 10',
      'Calculate the total.',
      '<!-- ref-section:start -->',
      'Question 404: HIDDEN_REF',
      '<!-- ref-section:end -->',
      '<!-- page:119 -->',
      '## 第九题',
      '求折后价格。',
      '答案：不应进入题干。',
    ].join('\n');
    const doc = { ...sheet('期末样卷.pdf', content), meta: { skeletonSummary: 'p.9 Problem 999 FAKE_PREVIEW' } };
    const draft = await store.stageSource(undefined, doc);
    const sourceDraft = { id: draft.draftId, sourceIds: [draft.source.id] };
    const staged = await store.readDraft(sourceDraft, true);
    expect(staged[0]?.content).toBeUndefined();
    const title = '期末复习';
    const inv = reviewInventory({ title, sources: staged });
    expect(inv.required.map((r) => r.label)).toEqual(['定价']);
    expect(inv.excluded.map((r) => r.label)).toEqual(['沿革']);
    const questions = inv.entries[0]!.questions;
    expect(questions.map((q) => [q.label, q.pageNum, q.lineStart])).toEqual([
      ['Problem 6', 37, 8],
      ['Problem 7', 38, 13],
      ['Question 10', 38, 14],
      ['第九题', 119, 20],
    ]);
    expect(questions).toEqual(reviewInventory({ title, sources: [doc] }).entries[0]!.questions);
    for (const q of questions) {
      expect(content.split('\n')[q.lineStart! - 1]).toContain(q.label);
      expect(inv.digest).toContain(q.code + ' ' + q.position + ' ' + q.excerpt);
    }
    expect(questions[0]!.excerpt).toContain('initial price');
    expect(questions[1]!.excerpt).not.toContain('Question 10');
    expect(questions[3]!.excerpt).toContain('求折后价格');
    expect(inv.digest).not.toMatch(/FAKE_PREVIEW|HIDDEN_REF|continued|不应进入题干/);
    const plan = compileReviewPlan(inv, {
      chapters: [{ title: '定价', methods: [{ name: '定价', scope: ['K1'], questions: ['S1Q2', 'S1Q4'] }] }],
    });
    const book = await store.createBook({ title, learningMode: 'review', sourceDraft, ...plan });
    const planning = (await store.getBookForPlanning(book.id))!;
    expect(planning.sources![0]!.content).toBeUndefined();
    expect(reviewInventory(planning).entries[0]!.questions).toEqual(questions);
    expect(planning.chapters[0]!.outline!.review!.methods[0]!.questions).toEqual([
      { sourceId: draft.source.id, label: 'Problem 7', pageNum: 38, lineStart: 13 },
      { sourceId: draft.source.id, label: '第九题', pageNum: 119, lineStart: 20 },
    ]);
  } finally {
    store.close();
  }
});

it('不同卷同号分别定位，解答卷仅保留有原题的题号，题干不带答案或续页', async () => {
  const store = memoryStore();
  try {
    const sources = [
      sheet(
        'HW1.pdf',
        '<!-- page:1 -->\nProblem 6\nFind the volume of a cylinder.\n<!-- page:2 -->\nProblem 6 (continued)\nCheck units.',
      ),
      sheet(
        'HW2 Solutions.pdf',
        [
          '## Solutions',
          padding,
          '<!-- page:53 -->',
          'Problem 3: Answer: B',
          'Problem 4',
          'Solution: 7',
          'Problem 5 (Solution)',
          'The result is 45.',
          '## Problem 6',
          'Given a radius of 4, calculate the area.',
          'Solution: SECRET',
          'Problem 7',
          'How many discs fit? Answer: SECRET',
          'Problem 8',
          'C',
        ].join('\n'),
      ),
    ];
    const book = await store.createBook({
      title: '计算',
      learningMode: 'review',
      overview: '',
      sources,
      chapters: [{ title: '计算', summary: '', keyConcepts: [] }],
    });
    for (const input of [{ title: book.title, sources }, (await store.getBookForPlanning(book.id))!]) {
      const inv = reviewInventory(input);
      expect(inv.entries.map((e) => e.questions.map((q) => q.label))).toEqual([
        ['Problem 6'],
        ['Problem 6', 'Problem 7'],
      ]);
      expect(inv.digest).toContain('S1Q1 p.1 Problem 6 Find the volume');
      expect(inv.digest).toContain('S2Q1 p.53 Problem 6 Given a radius');
      expect(inv.digest).toContain('S2Q2 p.53 Problem 7 How many discs fit?');
      expect(inv.digest).not.toMatch(/SECRET|continued/);
    }
  } finally {
    store.close();
  }
});

it('摘要不能创建原题或范围，明确排除的来源也不补题', () => {
  const inv = reviewInventory({
    title: '看 S1 和 S2，忽略 S3',
    sources: [
      { title: 'Quiz', meta: { skeletonSummary: 'p.20 Question 14: FAKE\n考试范围：错误范围' } },
      sheet('Quiz B', 'Question 1\nFind the distance.'),
      sheet('Quiz C', 'Question 2\nOMITTED'),
    ],
  });
  expect(inv.entries[0]!.questions).toEqual([]);
  expect(inv.required).toEqual([]);
  expect(inv.digest).not.toMatch(/S1Q|S3Q|OMITTED|FAKE/);
});

it('题量超出提示预算时，本机保留所有题目，优先点名的后段题号并分散取各卷首中尾', () => {
  const sources = Array.from({ length: 8 }, (_, i) =>
    sheet(
      'HW ' + (i + 1),
      Array.from(
        { length: 275 },
        (_, j) =>
          'Problem ' + (j + 1) + ': Find the price of set ' + i + '-' + j + '. ' + 'additional facts '.repeat(10),
      ).join('\n'),
    ),
  );
  const req = { title: '复习', focusDirective: '重点讲 S8 第243题，忽略 S7', sources };
  const inv = reviewInventory(req);
  const prompt = buildReviewOutlinePrompt(req, inv).messages[0]!.content;
  expect(inv.entries[7]!.questions).toHaveLength(275);
  expect(prompt.length).toBeLessThan(35_000);
  expect(prompt).toContain('S8Q243 Problem 243: Find the price of set 7-242.');
  expect(prompt).not.toContain('S7Q');
  for (const n of [1, 2, 3, 4, 5, 6, 8]) {
    for (const index of [1, 138, 275]) expect(prompt).toContain('S' + n + 'Q' + index + ' Problem ' + index + ':');
  }
});

it('重新定位时按真实行号回读短题干，不把同页更早的题号提及或摘要当成原题', async () => {
  const store = memoryStore();
  try {
    const doc = sheet(
      'Quiz 2.pdf',
      [
        '<!-- page:8 -->',
        'See Problem 24 in the appendix.',
        padding,
        '## Problem 23',
        'What is the area?',
        '## Problem 24',
        'Find the volume.',
      ].join('\n'),
    );
    const book = await store.createBook({
      title: '复习',
      learningMode: 'review',
      overview: '',
      sources: [doc],
      chapters: [{ title: '体积', summary: '第24题', keyConcepts: [], sourceRefs: ['S1'] }],
    });
    const planning = (await store.getBookForPlanning(book.id))!;
    const chapter = planning.chapters[0]!;
    const guide = await recoverReviewGuide(
      planning,
      {
        ...chapter,
        outline: { createdAt: '', parts: [], review: { methods: [], scopeSourceIds: [], excluded: [] } },
      },
      async ({ messages }) => {
        expect(messages[0]!.content).toContain('S1Q2 p.8 Problem 24 Find the volume.');
        const method = { name: '体积', questions: ['S1Q2'], sourceRefs: ['S1'] };
        return { text: JSON.stringify({ methods: [method] }), providerUsed: 'api-key', modelUsed: 'test' };
      },
      { preview: () => 'p.8', related: async () => [], pageContains: () => false },
    );
    const q = guide?.methods[0]?.questions?.[0];
    expect(q).toMatchObject({ label: 'Problem 24', pageNum: 8, lineStart: 6 });
    const index = new SourceLibrary(store.database).reviewIndex(book.id, async () => []);
    expect(index.locate(q!, planning.sources![0]!)?.text).toContain('Find the volume.');
  } finally {
    store.close();
  }
});

it('长网页中的隐藏区跨越多个分块，不能把其中的题号、考试范围带入提示', async () => {
  const store = memoryStore();
  try {
    const doc = sheet(
      'Quiz',
      [
        '<html><body>',
        '<section hidden>',
        padding,
        '考试范围：HIDDEN_SCOPE',
        'Question 41: Find HIDDEN_VALUE.',
        '</section>',
        '<p>Question 42: Find the visible value.</p>',
        '</body></html>',
      ].join('\n'),
    );
    const stage = await store.stageSource(undefined, doc);
    const sources = await store.readDraft({ id: stage.draftId, sourceIds: [stage.source.id] }, true);
    for (const inputs of [sources, [doc]]) {
      const inv = reviewInventory({ title: '复习', sources: inputs });
      expect(inv.required).toEqual([]);
      expect(inv.entries[0]!.questions).toMatchObject([{ label: 'Question 42', lineStart: 7 }]);
      expect(inv.digest).toContain('Find the visible value.');
      expect(inv.digest).not.toContain('HIDDEN');
    }
  } finally {
    store.close();
  }
});

it('明确跳过的题不从补充清单返回，别卷同号仍然可取', () => {
  const sources = [
    sheet('A卷', 'Problem 1: Find area.\nProblem 2: Find OMITTED.\nProblem 3: Compare heights.'),
    sheet('B卷', 'Problem 2: Calculate the difference.'),
  ];
  const inv = reviewInventory({ title: 'S1 跳过第2题，S2 讲第2题', sources });
  expect(inv.digest).toContain('S1Q3 Problem 3');
  expect(inv.digest).toContain('S2Q1 Problem 2');
  expect(inv.digest).not.toMatch(/S1Q2|OMITTED/);
});

it('上百份阶段材料及考纲并存时预留题目预算，按印刷题号找点名卷，保留资料编号', () => {
  const sources = Array.from({ length: 300 }, (_, i) =>
    sheet(
      'Midterm ' + ((i % 3) + 1) + ' Lecture ' + i,
      'Chapter ' + i + '\n' + 'Context from the course. '.repeat(18),
    ),
  );
  sources[298] = sheet('考试范围', '必考：利润。\n' + '说明。'.repeat(750));
  sources[299] = sheet(
    '样卷',
    Array.from(
      { length: 240 },
      (_, i) =>
        'Question ' + (1001 + i) + '\nCompare the actual profits in case ' + i + '. ' + 'monthly figures '.repeat(10),
    ).join('\n'),
  );
  const inv = reviewInventory({ title: '全程复习', focusDirective: '重点讲 S300 第1197题', sources });
  expect(inv.digest.length).toBeLessThanOrEqual(48_000);
  expect(inv.digest.match(/\[S\d+\]/g)).toHaveLength(300);
  expect(inv.digest).toContain('S300Q197 Question 1197 Compare the actual profits in case 196.');
});

it('分块末行的题签能接上下一块题干，纯答案题签和无关列表不当作原题', () => {
  const sources = [
    sheet(
      '作业',
      ['x'.repeat(1206), 'Problem 6', 'Calculate freight cost.', 'Solution: 35', '7. What is the tax?'].join('\n'),
    ),
    sheet('答案卷', 'Problem 1: Solution: A\nProblem 2\nAnswer: C\nProblem 3\n42'),
    sheet('讲义', '1. Find the input.\n2. Compare both estimates.'),
  ];
  const inv = reviewInventory({ title: '复习', sources });
  expect(inv.entries[0]!.questions).toMatchObject([
    { label: 'Problem 6', lineStart: 2, excerpt: 'Problem 6 Calculate freight cost.' },
    { label: '7.', lineStart: 5 },
  ]);
  expect(inv.entries.slice(1).map((e) => e.questions)).toEqual([[], []]);
  expect(inv.digest).not.toMatch(/Problem [123]|Solution:|Answer:/);
});
