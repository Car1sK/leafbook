import { expect, it } from 'vitest';
import type { BookSource, ReviewGuide, ReviewMethod } from '../src/types.js';
import { groundReview, type ReviewIndex } from '../src/ai/review-evidence.js';
import { reviewInventory } from '../src/ai/review-materials.js';
import { buildChunksForSource } from '../src/ai/source-chunks.js';

function slides(pages: string[], id = 'deck'): BookSource {
  const content = pages.map((page, i) => `<!-- page:${i + 1} -->\n${page}`).join('\n');
  return {
    id,
    title: 'Lecture slides',
    kind: 'file',
    meta: { docFormat: 'pptx' },
    addedAt: '',
    content,
    charCount: content.length,
  };
}

// Simulate a long deck where search found just one passage. Only the
// directional lookup can supply the other pages of the exercise.
async function ground(
  deck: BookSource,
  method: Partial<ReviewMethod>,
  searchPage?: number,
  excluded: string[] = [],
) {
  const hits = buildChunksForSource(deck.content!).map(chunk => ({
    ...chunk,
    sourceId: deck.id,
    sourceTitle: deck.title,
    sourceKind: deck.kind,
  }));
  const index: ReviewIndex = {
    read: () => undefined,
    opening: () => deck.content!.slice(0, 300),
    locate: q => hits.find(h => h.pageNum === q.pageNum && h.text.includes(q.label)),
    search: async () => hits.filter(h => h.pageNum === searchPage),
    neighbor: (h, offset) => hits[h.chunkIndex + offset],
  };
  const guide: ReviewGuide = {
    restricted: true,
    scopeSourceIds: [],
    excluded,
    methods: [{ name: '比较决策', sourceIds: [deck.id], scope: [], queries: [], ...method }],
  };
  const doc = searchPage ? { ...deck, content: undefined } : deck;
  return groundReview([doc], guide, '', 18_000, [deck.id], index);
}

it('只命中案例后半段时，回读前面的题面、图表和连续追问，在讲义总结前停止', async () => {
  const pages = slides([
    '## An example\nThe university plans a $3 levy on lunch.',
    'Question: Who will pay more?',
    '【图表文字，自动识别，数值、行列与连线须核对原图】\n│ Price | 3 | 4',
    'The buyers now have different incentives.',
    'Which area of the graph represents lost welfare?',
    'Now assume a different payment arrangement for the lunch levy.',
    'How would that change the outcome?',
    'A general lesson\nNo new exercise.',
    '## Another example\nWhat about rent controls?',
  ]);
  const result = await ground(pages, { queries: ['payment arrangement'] }, 6);
  expect(result.promptText).toContain('$3 levy');
  expect(result.promptText).toContain('Price | 3 | 4');
  expect(result.evidence![0]!.examples).toContain('S1:p5');
  expect(result.promptText).not.toContain('rent controls');
  expect(result.promptText).not.toContain('No new exercise');
});

const factory = slides([
  '## Previous example\nAn unrelated hospital hired two surgeons.',
  '## Example: Repairing a press\nOrion bought a printing press last winter.',
  '## Repairing a press\nThe motor just failed during the busy season.',
  '## Repairing a press\nOrion must decide today whether to accept the order.',
  '## Repairing a press',
  '## Repairing a press\nCase 1: The original order is still open.',
  'A. Revenue if delivered on time is $8,750.',
  'B. A new motor costs $2,300.',
  'Should Orion go ahead with the repair?',
  '## Repairing a press\nIncremental surplus = 8750 - 2300.',
  'Answer: accept the order and earn $6,450.',
  '## Repairing a press\nCase 2: Now suppose the same customer reduces the order.',
  'Only $1,900 would be payable on delivery.',
  'Would you still replace the motor?',
  '## Repairing a press\nThe difference is now 1900 - 2300 = -400.',
  'Answer: decline the revised offer.',
  '## Case 3: Hiring a driver\nA different firm wants to buy a truck. Should it borrow money?',
  'Answer: consult the truck dealer.',
]);

it.each([
  [2, 'last winter'],
  [10, 'incremental surplus'],
  [14, 'replace the motor'],
] as const)('只召回第 %i 页时，找齐同一情境的起因、两组条件、问题和推导', async (page, query) => {
  const result = await ground(factory, { queries: [query] }, page);
  expect(result.citations.map(c => c.pageNum)).toEqual([2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  expect(result.evidence![0]!.examples).toEqual(expect.arrayContaining(['S1:p9', 'S1:p14']));
  expect(result.evidence![0]!.support).toEqual(expect.arrayContaining(['S1:p10', 'S1:p15']));
  expect(result.evidence![0]!.answers).toEqual(['S1:p11', 'S1:p16']);
  expect(result.promptText).not.toMatch(/hospital|truck/);
});

it('字间空格的课堂练习只建一道原题，原文定位能接回同号答案', async () => {
  const deck = slides([
    '## A C T I V E  L E A R N I N G  1 : Warehouse planning\nA. How many shelves fit in a 12m aisle?\nB. How many are left over?',
    '## A C T I V E  L E A R N I N G  1 : Answers\nA. Six two-metre shelves.\nB. None.',
    '## ACTIVE LEARNING 2: Answers\nThis belongs to another exercise.',
    '## A C T I V E L E A R N I N G 3: Discussion',
    '## ACTIVE LEARNING 4: How to plan?',
  ]);
  const questions = reviewInventory({ title: '仓储', sources: [deck] }).entries[0]!.questions;
  expect(questions.map(q => q.pageNum)).toEqual([1]);
  const { label, pageNum, lineStart } = questions[0]!;
  const result = await ground(deck, { questions: [{ sourceId: deck.id, label, pageNum, lineStart }] }, 1);
  expect(result.evidence![0]).toMatchObject({ examples: ['S1:p1'], support: ['S1:p2'], answers: ['S1:p2'] });
  expect(result.citations.map(c => c.pageNum)).toEqual([1, 2]);
});

it('同题号只有答案和标题时，不能据此认定有原题', async () => {
  const deck = slides([
    '## ACTIVE LEARNING 1: Forecasting',
    '## A C T I V E L E A R N I N G 1: Answers\nGiven the sample, what is the forecast? It is 24.',
  ]);
  expect(reviewInventory({ title: '预测', sources: [deck] }).entries[0]!.questions).toEqual([]);
  const result = await ground(deck, { queries: ['forecast'] });
  expect(result.evidence![0]!.examples).toEqual([]);
});

it('用正文检索到含窄空格的练习时，识别原题并只跟随同号答案', async () => {
  const deck = slides([
    '## A\u2009C\u2009T I V E L E A R N I N G 1: Booking\nHow many cabins can fit twelve passengers?',
    '## ACTIVE LEARNING 1: Answers\nThree cabins suffice.',
    '## ACTIVE LEARNING 10: Answers\nThe hall fits fifty people.',
  ]);
  const result = await ground(deck, { queries: ['twelve passengers'] }, 1);
  expect(result.evidence![0]).toMatchObject({ examples: ['S1:p1'], answers: ['S1:p2'] });
  expect(result.citations.map(c => c.pageNum)).toEqual([1, 2]);
});

it('相邻题号和共用章标题不能将独立案例拼在一起', async () => {
  const deck = slides([
    '## Worked examples\nCase 1: Suppose a florist sells roses. What is her margin?',
    '## Worked examples\nAnswer: subtract wholesale from retail.',
    '## Worked examples\nCase 2: A railway must renew its fleet. Which option is best?',
    '## Worked examples\nAnswer: lease the trains.',
  ]);
  const result = await ground(deck, { questions: [{ sourceId: deck.id, label: 'Case 1', pageNum: 1 }] });
  expect(result.citations.map(c => c.pageNum)).toEqual([1, 2]);
  expect(result.evidence![0]!.answers).toEqual(['S1:p2']);
});

it('答案页重复案例编号时不再建题，也不能接入另一编号的答案', async () => {
  const deck = slides([
    '## Case 1\nHow many litres fill the tank?',
    '## Case 1: Answers\nThe tank holds 27 litres.',
    '## Case 2: Answers\nThe tank holds 51 litres.',
  ]);
  expect(reviewInventory({ title: '容积', sources: [deck] }).entries[0]!.questions.map(q => q.pageNum)).toEqual([
    1,
  ]);
  const result = await ground(deck, { queries: ['fill the tank'] }, 1);
  expect(result.evidence![0]).toMatchObject({ examples: ['S1:p1'], answers: ['S1:p2'] });
  expect(result.citations.map(c => c.pageNum)).toEqual([1, 2]);
});

it.each([
  'Answer: Question 2. The plane lands tomorrow.',
  '## Flight schedule\nSuppose the plane takes off now. When will it land?',
])('连续案例在另一题或独立设问前截止', async next => {
  const deck = slides([
    '## Parcel delivery\nCase 1: A courier charges $7 per parcel.',
    'How much for three parcels?',
    next,
  ]);
  const result = await ground(deck, { queries: ['courier'] }, 1);
  expect(result.citations.map(c => c.pageNum)).toEqual([1, 2]);
});

it('排除项截断相同标题的后续推导，已指定的另一道题不能串入', async () => {
  const deck = slides([
    '## Question 7\nGiven a list of weights, how do we find the lightest?',
    'Answer: keep the minimum.',
    '## Question 8\nGiven a list of weights, how do we find the heaviest?',
    'Answer: keep the maximum.',
  ]);
  const result = await ground(deck, { questions: [{ sourceId: deck.id, label: 'Question 7', pageNum: 1 }] });
  expect(result.citations.map(c => c.pageNum)).toEqual([1, 2]);
  const limited = await ground(factory, { queries: ['incremental surplus'] }, 10, [
    'revised offer',
    'reduces the order',
  ]);
  expect(limited.citations.map(c => c.pageNum)).toContain(8);
  expect(limited.citations.every(c => c.pageNum! < 12)).toBe(true);
});

it('没有重复页眉时用重复的对象和条件识别同一题，纯案例标题不算题干', async () => {
  const deck = slides([
    '## Example: Parcel delivery\nSuppose a courier rents a cargo bike.',
    'The courier must deliver the parcel by Friday.',
    '## Case 1',
    'A. Hiring a cargo bike costs $50.',
    'B. The parcel fee is $75.',
    'Should the courier accept the parcel?',
    'Answer: accept and keep $25.',
    '## Case 2',
    'A. Hiring a cargo bike costs $80.',
    'B. The parcel fee is $65.',
    'Should the courier decline the parcel?',
    'Answer: decline to avoid a loss of $15.',
    '## Case 3',
    'A. A business loan charges 12%.',
    'Should the borrower refinance?',
  ]);
  const result = await ground(deck, { queries: ['parcel fee'] }, 5);
  expect(result.citations.map(c => c.pageNum)).toEqual([1, 2, 4, 5, 6, 7, 9, 10, 11, 12]);
  const inventory = reviewInventory({ title: '运输', sources: [deck] });
  expect(inventory.entries[0]!.questions.some(q => [3, 8, 13].includes(q.pageNum!))).toBe(false);
});

it('长推导耗尽预算前先留足两问、条件和答案的原文与出处', async () => {
  const deck = slides([
    '## Transit fares\nCase 1: A commuter takes the train every day.',
    'A. A ticket costs $12.',
    'How much for ten rides?',
    ...Array.from({ length: 17 }, (_, i) => '## Transit fares\nStep ' + (i + 1) + '. ' + 'Derivation. '.repeat(81)),
    'Answer: ten rides cost $120.',
    '## Transit fares\nCase 2: Instead the commuter buys a pass.',
    'B. A pass costs $100.',
    'Which option is cheaper?',
    'Answer: a pass saves $20.',
  ]);
  const result = await ground(deck, { queries: ['commuter'] }, 1);
  expect(result.promptText.length).toBeGreaterThan(15_000);
  expect(result.promptText.length).toBeLessThanOrEqual(18_000);
  expect(result.promptText).toContain('A pass costs $100.');
  expect(result.evidence![0]!.examples).toEqual(expect.arrayContaining(['S1:p3', 'S1:p24']));
  expect(result.evidence![0]!.answers).toEqual(['S1:p21', 'S1:p25']);
});
