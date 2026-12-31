import { expect, it } from 'vitest';
import {
  buildAdaptOutlinePrompt,
  buildNextChapterPrompt,
  parseAdaptOutlineResponse,
  parseNextChapterResponse,
} from '../src/ai/prompts.js';
import { reviewInventory } from '../src/ai/review-materials.js';
import { compileReviewPlan } from '../src/ai/review-plan.js';
import type { Book, BookSource, Chapter } from '../src/types.js';

function source(id: string, title: string, content: string): BookSource {
  return { id, title, content, kind: 'file', charCount: content.length, addedAt: '' };
}

const chapter: Chapter = {
  id: 'chapter-a',
  index: 1,
  title: '比较',
  summary: '比较两组数据',
  keyConcepts: [],
  nodes: {},
  status: 'pending',
  updatedAt: '',
  sourceRefs: ['scope-id', 'exam-id', 'notes-id'],
  outline: {
    createdAt: '',
    parts: [],
    review: {
      scopeSourceIds: ['scope-id'],
      excluded: [],
      methods: [
        {
          name: '按样本量加权',
          scope: ['均值'],
          queries: ['relative weights'],
          sourceIds: ['exam-id', 'notes-id'],
          questions: [
            { sourceId: 'exam-id', label: 'Question 7', pageNum: 9 },
            { sourceId: 'exam-id', label: 'Question 8', pageNum: 10, contrast: true },
          ],
          pages: [{ sourceId: 'notes-id', pageNum: 17, label: 'group sizes' }],
        },
      ],
    },
  },
};
const book: Book = {
  id: 'book',
  title: '统计',
  learningMode: 'review',
  overview: '',
  createdAt: '',
  updatedAt: '',
  chapters: [chapter],
  sources: [
    source('scope-id', '考试范围', '考试范围：中位数、均值'),
    source(
      'exam-id',
      '样卷',
      [
        '<!-- page:2 -->',
        'Question 7. Find the median.',
        '<!-- page:9 -->',
        'Question 7. Find the weighted mean.',
        '<!-- page:10 -->',
        'Question 8. What if the weights are equal?',
      ].join('\n'),
    ),
    source(
      'notes-id',
      'Lecture slides',
      [
        '<!-- page:17 -->',
        'Use group sizes as weights.',
        '<!-- page:21 -->',
        'Order the observations before finding the middle.',
        '<!-- page:22 -->',
        'Question 13. Find the upper quartile.',
      ].join('\n'),
    ),
    source('other-id', '其他样卷', 'Question 4. Unrelated exercise.'),
  ],
};

function previousPlan(context: string) {
  return JSON.parse(context.split('\n').find((line) => line.startsWith('{"sourceRefs":'))!);
}

it('追加与调纲都用传入的索引，把旧章绑定换回本次的范围、原题和讲义位置', () => {
  const inventory = reviewInventory({ ...book, focusDirective: '排除 S4' });
  inventory.digest += '\n本次索引补充';
  for (const prompt of [
    buildNextChapterPrompt(book, '补充中位数', inventory),
    buildAdaptOutlinePrompt({ book }, inventory),
  ]) {
    const context = prompt.messages[0]!.content;
    expect(context).toContain('本次索引补充');
    expect(context).toContain('S2Q1 p.2 Question 7. Find the median.');
    expect(context).toMatch(/S3.*p\.21.*Order the observations/);
    const old = previousPlan(context);
    expect(old).toMatchObject({
      sourceRefs: ['S1', 'S2', 'S3'],
      methods: [
        {
          name: '按样本量加权',
          scope: ['K2'],
          queries: ['relative weights'],
          sourceRefs: ['S2', 'S3'],
          questions: ['S2Q2', 'S2Q3'],
          contrast: 'S2Q3',
          pages: [{ source: 'S3', page: 17, phrase: 'group sizes' }],
        },
      ],
    });
    const plan = compileReviewPlan(inventory, { chapters: [{ title: chapter.title, ...old }] });
    expect(plan.chapters.find((ch) => ch.title === chapter.title)?.review.methods[0]?.questions).toMatchObject([
      { sourceId: 'S2', pageNum: 9 },
      { sourceId: 'S2', pageNum: 10, contrast: true },
    ]);
    expect(context).not.toMatch(/exam-id|notes-id|scope-id|Unrelated exercise|尚未分配.*S4/);
    for (const key of ['methods', 'name', 'scope', 'queries', 'sourceRefs', 'questions', 'contrast']) {
      expect(prompt.instructions).toContain('"' + key + '"');
    }
    expect(prompt.instructions).toMatch(/不得.*页码/);
  }
});

it('讲义旧锚点须与原页相符，未分页的原文只按真实行定位', () => {
  const input = structuredClone(book);
  input.chapters[0]!.outline!.review!.methods[0]!.pages!.push(
    { sourceId: 'notes-id', pageNum: 21, label: 'group sizes' },
    { sourceId: 'notes-id', pageNum: 99, label: 'invented position' },
  );
  input.sources!.push(
    source('text-id', 'Lecture transcript', 'Use a sorted sample for percentiles.\nQuestion 6. Compute the median.'),
  );
  const content = buildAdaptOutlinePrompt({ book: input }).messages[0]!.content;
  expect(previousPlan(content).methods[0].pages).toEqual([{ source: 'S3', page: 17, phrase: 'group sizes' }]);
  expect(content).not.toContain('invented position');
  expect(content).toContain('S5 L1 Use a sorted sample');
  expect(content).not.toMatch(/S5 p\./);
});

it('重排资料和合并重复试卷后，保留旧题所对应的本次编号，同页同号再以行区分', () => {
  const input = structuredClone(book);
  const paper = source('exam-id', '样卷', '<!-- page:9 -->\nQuestion 7. First task.\nQuestion 7. Second task.');
  input.sources = [{ ...paper, id: 'primary-id' }, paper];
  input.chapters[0]!.outline!.review!.methods[0]!.questions = [
    { sourceId: 'exam-id', label: 'Question 7', pageNum: 9, lineStart: 3 },
  ];
  const content = buildNextChapterPrompt(input, '再练一题').messages[0]!.content;
  expect(previousPlan(content).methods[0].questions).toEqual(['S1Q2']);
  expect(content).not.toContain('S2Q2');
});

it('未传索引也按当次要求选资料，不把排除的旧绑定或歧义题号当作候选', () => {
  const request = '只用 S2';
  const input = structuredClone(book);
  const method = input.chapters[0]!.outline!.review!.methods[0]!;
  method.questions = [{ sourceId: 'exam-id', label: 'Question 7' }];
  for (const prompt of [
    buildNextChapterPrompt(input, request),
    buildAdaptOutlinePrompt({ book: input, userNote: request }),
  ]) {
    const context = prompt.messages[0]!.content;
    expect(previousPlan(context).methods[0]).toMatchObject({
      name: '按样本量加权',
      sourceRefs: ['S2'],
      questions: [],
    });
    expect(context).not.toMatch(/group sizes|Unrelated exercise|S3Q1/);
  }
});

it('只出原题时逐题定位，不沿用合讲要求或透露解法，英文指令不夹中文', () => {
  const input: Book = { ...book, explanationLanguage: 'en' };
  const request = 'Original questions only.';
  for (const prompt of [
    buildNextChapterPrompt(input, request),
    buildAdaptOutlinePrompt({ book: input, userNote: request }),
  ]) {
    expect(prompt.instructions).toContain('original questions only');
    expect(prompt.instructions).toContain('"methods"');
    expect(prompt.instructions).toMatch(/neutral/i);
    expect(prompt.instructions).not.toMatch(/\p{Script=Han}|group variants/iu);
  }
});

it('没有资料时不在复习示例中预填不存在的题号、范围或来源', () => {
  const input: Book = { ...book, chapters: [], sources: [] };
  for (const prompt of [buildNextChapterPrompt(input, '加一章'), buildAdaptOutlinePrompt({ book: input })]) {
    expect(prompt.instructions).toContain('"questions":[]');
    expect(prompt.instructions).toContain('"scope":[]');
    expect(prompt.instructions).toContain('"sourceRefs":[]');
    expect(prompt.instructions).not.toMatch(/S\d+Q\d+|K\d+/);
  }
});

it('追加、更新和插入各自保留原始 methods，交给初建校验按真实题目位置绑定', () => {
  const methods = [
    {
      name: '取中间值',
      scope: ['K1'],
      queries: ['middle'],
      questions: ['S2Q1', 'S9Q8'],
      sourceRefs: ['S2', 'S3'],
      pages: [{ source: 'S3', page: 21, phrase: 'Order the observations' }],
    },
  ];
  const next = { title: '中位数', summary: '从样本中取中位数', methods };
  const update = { id: chapter.id, methods: [{ name: '加权', questions: ['S2Q2'], contrast: 'S2Q3' }] };
  const parsed = parseNextChapterResponse(JSON.stringify(next), book);
  const ops = parseAdaptOutlineResponse(JSON.stringify({ updates: [update], inserts: [next] }), book);
  expect(parsed.methods).toEqual(methods);
  expect(ops.updates).toEqual([update]);
  expect(ops.inserts).toEqual([next]);
  const plan = compileReviewPlan(reviewInventory(book), { chapters: [parsed] });
  expect(plan.chapters[0]!.review.methods[0]!.questions).toEqual([
    { sourceId: 'S2', label: 'Question 7', pageNum: 2, lineStart: 2 },
  ]);
});

it('调纲只改标题或方法格式错误时不合成空考法覆盖原计划', () => {
  const patch = { id: chapter.id, title: '新标题' };
  expect(parseAdaptOutlineResponse(JSON.stringify({ updates: [patch] }), book).updates).toEqual([patch]);
  expect(parseNextChapterResponse('{"title":"章","methods":{}}', book)).not.toHaveProperty('methods');
});

it.each(['deep', 'fast'] as const)('%s 继续用原有核心概念，忽略复习索引和额外考法', (learningMode) => {
  const input = { ...book, learningMode };
  const inventory = reviewInventory(book);
  for (const prompt of [
    buildNextChapterPrompt(input, '扩展', inventory),
    buildAdaptOutlinePrompt({ book: input }, inventory),
  ]) {
    expect(prompt.instructions).toContain('"keyConcepts"');
    expect(prompt.instructions).not.toContain('"methods"');
    expect(prompt.messages[0]!.content).not.toContain('relative weights');
  }
  const data = { title: '新章', keyConcepts: ['均值'], methods: [{ name: '加权' }] };
  expect(parseNextChapterResponse(JSON.stringify(data), input)).not.toHaveProperty('methods');
  const ops = parseAdaptOutlineResponse(
    JSON.stringify({ updates: [{ id: chapter.id, ...data }], inserts: [data] }),
    input,
  );
  expect(ops.updates[0]).not.toHaveProperty('methods');
  expect(ops.inserts[0]).not.toHaveProperty('methods');
});
