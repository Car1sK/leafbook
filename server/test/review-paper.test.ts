import { expect, it, vi } from 'vitest';
import type { Book, Chapter, NodeCitation, ReviewGuide } from '../src/types.js';
import { buildAdaptOutlinePrompt, buildChapterPartPrompt } from '../src/ai/prompts.js';
import { qualitySession } from '../src/ai/quality.js';
import { reviewNeeds } from '../src/ai/review-coverage.js';
import { checkReviewLesson, localReviewGaps, ReviewDraftError } from '../src/ai/review-lesson.js';
import { requestsQuestionsOnly } from '../src/ai/review-paper.js';
import { buildReviewOutlinePrompt, prepareReviewChapter, requestsCompactReview } from '../src/ai/review-plan.js';
import type { GroundedSourceContext } from '../src/ai/source-context.js';

const goal =
  '严格按4道课件原题和2道Question Bank原题，只列出题干、已知条件、必要图表和小问，不提供答案、解析、公式提示或解题思路，不引入自编题。';
const chapter: Chapter = {
  id: 'c',
  index: 1,
  title: '考前练习',
  summary: '',
  keyConcepts: [],
  sourceRefs: ['slides', 'bank'],
  nodes: {},
  status: 'pending',
  updatedAt: '',
};
const book: Book = {
  id: 'b',
  title: '备考',
  goal,
  learningMode: 'review',
  overview: '',
  chapters: [chapter],
  createdAt: '',
  updatedAt: '',
  sources: ['slides', 'bank'].map((id, i) => ({
    id,
    title: i ? 'Question Bank' : '课件',
    kind: 'file',
    charCount: 500,
    addedAt: '',
  })),
};
function page(sourceIndex: number, pageNum: number, snippet: string): NodeCitation {
  const source = book.sources![sourceIndex - 1]!;
  return {
    sourceIndex,
    sourceId: source.id,
    sourceTitle: source.title,
    sourceKind: source.kind,
    pageNum,
    tag: 'S' + sourceIndex + ':p' + pageNum,
    snippet,
  };
}
const questions = [
  page(1, 3, '给定数组 [3, 8, 9]，求中位数。'),
  page(1, 6, '已知气温为 -12.5 度，升高 4 度后是多少度？'),
  page(1, 8, '有 18 个苹果，每人分 2 个，可以分给几人？'),
  page(1, 9, '测得数据如下，求总量。\n|甲|乙|\n|---|---|\n|30|25|'),
  page(2, 2, '已知 y = 5x，(a) 画出函数图像。(b) 求斜率。'),
  page(2, 7, '判断下列说法是否正确，并解释你的答案。所有质数都是奇数。'),
];
const solution = page(1, 4, '参考答案：中位数为 8。');
const guide: ReviewGuide = {
  scopeSourceIds: [],
  excluded: [],
  restricted: true,
  methods: questions.map(({ sourceId, pageNum }, i) => ({
    name: '第' + (i + 1) + '题',
    scope: [],
    queries: [],
    sourceIds: [sourceId],
    questions: [{ sourceId, pageNum, label: '例题' + (i + 1) }],
  })),
};
const grounded: GroundedSourceContext = {
  citations: [...questions, solution],
  usedFts: false,
  promptText: [...questions, solution]
    .map(c => '【[' + c.tag + '] ' + c.sourceTitle + '】\n' + c.snippet)
    .join('\n\n'),
  evidence: questions.map(c => ({ examples: [c.tag], support: [solution.tag], answers: [solution.tag] })),
};
function prompt(sources = grounded, input = book) {
  return buildChapterPartPrompt({
    book: input,
    chapter,
    partIndex: 0,
    priorPartNodes: [],
    groundedSources: sources,
    outline: { review: guide, createdAt: '', parts: [{ id: 'p', index: 1, title: chapter.title, goal: '' }] },
  });
}
const items = questions.map(
  (c, i) => '### ' + guide.methods[i]!.name + '\n**题目** ' + c.snippet + '[' + c.tag + ']',
);
const paper = items.join('\n\n');
function run(text: string, fix = '', p = prompt()) {
  const send = vi.fn(async () => ({ text: fix, providerUsed: 'api-key' as const, modelUsed: 'test' }));
  const session = qualitySession({ streamText: send }, new AbortController().signal);
  return { send, result: checkReviewLesson(text, p, p.review!, session) };
}

it('复习档按目标、定向或当前章的明确要求识别只出题', () => {
  const ordinary = { ...book, goal: '准备期末' };
  expect(requestsQuestionsOnly(book, chapter)).toBe(true);
  expect(requestsQuestionsOnly({ ...ordinary, focusDirective: '只出原题、不给答案' }, chapter)).toBe(true);
  expect(requestsQuestionsOnly(ordinary, { ...chapter, summary: '请出卷，不提供答案和解析' })).toBe(true);
  expect(requestsQuestionsOnly(ordinary, { ...chapter, title: '仅列题干和小问' })).toBe(true);
  expect(requestsQuestionsOnly({ ...book, goal: '逐题讲解', focusDirective: '只给题目，不附答案' }, chapter)).toBe(
    true,
  );
  expect(requestsQuestionsOnly({ ...book, learningMode: 'deep' }, chapter)).toBe(false);
});

it.each([
  '只用课件原题，逐题讲解并提供答案',
  '不要只给答案，请重点讲解题干',
  '不要只列题目，逐问讲解',
  '先出原题，再给答案和思路',
  '不要直接给答案，逐步引导我',
  '只出原题，附答案和解析',
  '只出原题，给我解题思路，不用给答案',
  '题目不要答案，讲解一下思路',
  '不引入自编题',
])('讲题要求保留原来的讲解和审校流程，%s', goal => {
  const input = { ...book, goal };
  expect(requestsQuestionsOnly(input, chapter)).toBe(false);
  expect(prompt(grounded, input).instructions).toContain('**卷面答案**');
});

it('只出原题时目录与正文都按题保留，不合并同类题或附带解答页', () => {
  const plan = buildReviewOutlinePrompt(book);
  expect(plan.instructions).not.toMatch(/合讲|同一方法的相似题并入|如何判断和得分/);
  expect(buildAdaptOutlinePrompt({ book }).instructions).not.toContain('合讲');
  const p = prompt();
  expect(p.instructions).toContain('只出原题');
  expect(p.instructions).not.toMatch(/卷面答案|怎么想|关键一步/);
  expect(p.messages[0]!.content).toContain(goal);
  expect(p.messages[0]!.content).not.toMatch(/解法依据|接续的答案页|中位数为 8/);
  expect(p.availableCitations).toEqual(questions);
});

it('4 道课件题和 2 道题库题只核题面，不索要解题步骤，不调用讲解审校', async () => {
  const { send, result } = run(paper);
  expect((await result).text).toBe(paper);
  expect(send).not.toHaveBeenCalled();
});

it('普通原题讲解仍核对过程和答案页', async () => {
  const p = prompt(grounded, { ...book, goal: '请讲解课件原题' });
  const lesson =
    items[0] + '\n**怎么想** 已经按从小到大排列，三个数中第二个就是中位数。\n**卷面答案** 中位数为 8。[S1:p4]';
  const { result, send } = run(lesson, '[{"id":"t1","status":"clear","reason":"与原题一致。"}]', {
    ...p,
    review: { ...p.review!, tasks: p.review!.tasks.slice(0, 1) },
  });
  expect(await result).toMatchObject({ text: lesson, notes: [{ status: 'clear' }] });
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(['\n**参考答案**：中位数是 8。', ' 答案是 8。', '\n解：排序取中间值。'])(
  '题干可不带标签，同页解答也不带出，%s',
  async extra => {
    const first = questions[0]!;
    const p = prompt({
      ...grounded,
      citations: [{ ...first, snippet: first.snippet + extra }, ...questions.slice(1)],
      promptText: grounded.promptText.replace(first.snippet, first.snippet + extra),
    });
    expect(p.evidence).not.toContain(extra);
    expect(p.availableCitations[0]?.snippet).toBe(first.snippet);
    expect((await run(paper.replaceAll('**题目** ', ''), '', p).result).text).toBe(paper);
  },
);

it('按选材和指定页码收窄候选，同一资料里的其他题不能顶替原题', () => {
  const p = prompt({
    ...grounded,
    evidence: [{ examples: ['S1:p6', 'S2:p2'], support: [] }, ...grounded.evidence!.slice(1)],
  });
  expect(reviewNeeds(book, chapter, guide, p.review!, p.evidence).map(n => n.index)).toEqual([0]);
});

it('同页两题只核对各自题干，不能用相同引文把第 25 题换成第 26 题', async () => {
  const one = page(2, 19, '## Problem 25\nCalculate the revenue of a seller with 17 items.');
  const next = '## Problem 26\nWhich strategy will the players use?';
  const methods = [25, 26].map(n => ({
    name: '题' + n,
    scope: [],
    sourceIds: ['bank'],
    queries: ['Problem ' + n],
    questions: [{ sourceId: 'bank', pageNum: 19, label: 'Problem ' + n }],
  }));
  const p = buildChapterPartPrompt({
    book,
    chapter,
    partIndex: 0,
    priorPartNodes: [],
    outline: {
      review: { ...guide, methods },
      createdAt: '',
      parts: [{ title: '练习', id: 'p1', index: 1, goal: '' }],
    },
    groundedSources: {
      citations: [one],
      usedFts: false,
      promptText: '【[S2:p19] Bank】\n' + one.snippet + '\n\n【[S2:p19] Bank】\n' + next,
      evidence: methods.map(() => ({ examples: ['S2:p19'], support: [] })),
    },
  });
  const wrong =
    '### 题25\n**题目** Which strategy will the players use? [S2:p19]\n\n### 题26\n**题目** Which strategy will the players use? [S2:p19]';
  const r = await run(wrong, '', p).result.catch(e => e);
  expect(r).toBeInstanceOf(ReviewDraftError);
  expect(r.partial).toContain('材料缺口');
  expect(r.partial).toContain('### 题26\n**题目** Which strategy');
});

it('保留标题内的 Solution 与后文金额，题目范围之外同词的另一案例不能挤进题面', () => {
  const ex = page(1, 10, '## Aqueous Solution: Example\nSuppose a sample costs $35 per unit.');
  const q = page(1, 11, 'Question: How much does it cost for two units?');
  const unrelated = page(1, 48, 'Suppose an unrelated sample costs $8. Which sample is better?');
  const slides = [ex, q, unrelated];
  const p = buildChapterPartPrompt({
    book: { ...book, sources: book.sources!.map(s => ({ ...s, meta: { docFormat: 'pptx' } })) },
    chapter,
    partIndex: 0,
    priorPartNodes: [],
    outline: {
      review: {
        ...guide,
        methods: [
          {
            name: '溶液',
            queries: ['sample', 'Aqueous Solution', 'two units'],
            scope: [],
            sourceIds: ['slides'],
          },
        ],
      },
      createdAt: '',
      parts: [{ title: '练习', id: 'p1', index: 1, goal: '' }],
    },
    groundedSources: {
      citations: slides,
      usedFts: false,
      promptText: slides.map(c => '【[' + c.tag + '] Deck】\n' + c.snippet).join('\n\n'),
      evidence: [{ examples: [unrelated.tag], support: [ex.tag, q.tag] }],
    },
  });
  expect(p.evidence).toContain('$35');
  expect(p.evidence).toContain('two units');
  expect(p.evidence).not.toContain('unrelated sample');
});

it('带图表的讲义原题可以连接相邻条件，讲师备注中的答案不得进入题面', () => {
  const price = page(1, 10, '【图表文字，自动识别，数值、行列与连线须核对原图】\nBuyer | Price\nA | 75\nB | 60');
  const ask = page(1, 11, '> **讲师备注**\n> What is the equilibrium price?\n> The correct result is 75.');
  const p = buildChapterPartPrompt({
    book: { ...book, sources: book.sources!.map(s => ({ ...s, meta: { docFormat: 'pptx' } })) },
    chapter,
    partIndex: 0,
    priorPartNodes: [],
    outline: {
      review: {
        ...guide,
        methods: [
          {
            name: '均衡价格',
            queries: ['equilibrium price', 'Buyer'],
            scope: [],
            sourceIds: ['slides'],
          },
        ],
      },
      createdAt: '',
      parts: [{ title: '练习', id: 'p1', index: 1, goal: '' }],
    },
    groundedSources: {
      citations: [price, ask],
      usedFts: false,
      promptText: '【[S1:p10] Deck】\n' + price.snippet + '\n\n【[S1:p11] Deck】\n' + ask.snippet,
      evidence: [{ examples: [], support: [price.tag, ask.tag] }],
    },
  });
  expect(p.evidence).toContain('A | 75');
  expect(p.evidence).toContain('What is the equilibrium price?');
  expect(p.evidence).not.toContain('correct result');
});

it('只有解法依据、没有原题时补查指定题目，找不到就保留缺口', () => {
  const p = prompt({ ...grounded, evidence: questions.map(() => ({ examples: [], support: [solution.tag] })) });
  expect(reviewNeeds(book, chapter, guide, p.review!, p.evidence)).toHaveLength(6);
  expect(localReviewGaps(p.review!)).toContain('材料缺口');
  expect(
    localReviewGaps(prompt({ citations: [], promptText: '', usedFts: false }, { ...book, sources: [] }).review!),
  ).toContain('材料缺口');
});

it.each([
  ['泄露答案', '\n**卷面答案** 8'],
  ['附加解法', '\n思路：先排序，再取中间项。'],
  ['提示公式', '\n提示：套用中位数公式。'],
  ['英文答案', '\nSolution: 8'],
  ['混入假页码', '[S1:p999]'],
  ['混入别题页码', '[S2:p2]'],
  ['混入解答页', '[S1:p4]'],
])('拒绝%s，补写只替换出错的一题', async (_, extra) => {
  const { result, send } = run(items[0] + extra + '\n\n' + items.slice(1).join('\n\n'), items[0]);
  expect((await result).text).toBe(paper);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([
  paper.replace('给定数组 [3, 8, 9]，求中位数。', '给'),
  paper.replace('给定数组 [3, 8, 9]，求中位数。', '求中位数。'),
  paper.replace('[3, 8, 9]', '[9, 8, 3]'),
  paper.replace('-12.5', '12.5'),
  paper.replace('18 个', '81 个'),
  paper.replace('[S1:p9]', ''),
  paper.replace('已知 y', '自拟题：已知 y'),
  paper.replace('求斜率。', '求斜率。答案是 5。'),
  paper.replace('有 18 个', '8 个'),
  paper.replace('给定数组 [3, 8, 9]，求中位数。', '8'),
  paper.replace('(b) 求斜率。', ''),
])('错误题面补写失败只保留其他原题，不保存错误原稿或讲解待核', async bad => {
  const { result, send } = run(bad, bad);
  const error = await result.catch(e => e);
  expect(error).toBeInstanceOf(ReviewDraftError);
  expect(error.partial).not.toMatch(/讲解待核|自拟|答案是|81 个|\[9, 8, 3\]/);
  expect(error.partial).toContain(items[5]);
  expect(error.partial.match(/\*\*题目\*\*/g)).toHaveLength(5);
  expect(send).toHaveBeenCalledTimes(1);
});

it('逐题列原题的旧缺口能重生成，不丢旧内容或改成逐题讲解', () => {
  const old: Chapter = {
    ...chapter,
    summary: '逐题列出原题，不给答案',
    rootNodeId: 'n',
    nodes: {
      n: {
        id: 'n',
        title: chapter.title,
        parentId: null,
        childrenIds: [],
        kind: 'lecture',
        status: 'ready',
        content: '**材料缺口** 未找到原题。',
        createdAt: '',
        updatedAt: '',
      },
    },
  };
  const input = { ...book, goal: '逐题列出原题，不给答案' };
  expect(requestsCompactReview(input, old)).toBe(true);
  prepareReviewChapter(input, old);
  expect(old.outline?.review?.methods[0]?.sourceIds).toEqual(chapter.sourceRefs);
  expect(old.outline?.parts[0]?.nodeId).toBe('n');
  expect(old.nodes.n!.content).toContain('材料缺口');
});
