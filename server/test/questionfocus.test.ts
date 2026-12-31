import { expect, it } from 'vitest';
import type { BookSource, ReviewMethod, ReviewQuestion } from '../src/types.js';
import { explicitDocumentRequest, numberedSpans, type ChunkReader } from '../src/ai/numbered-recall.js';
import { groundReview, type ReviewIndex } from '../src/ai/review-evidence.js';
import { reviewInventory } from '../src/ai/review-materials.js';
import { compileReviewPlan, studyOutline } from '../src/ai/review-plan.js';
import { buildChunksForSource } from '../src/ai/source-chunks.js';

function file(id: string, title: string, lines: string[]): BookSource {
  const content = lines.join('\n');
  return {
    id,
    title,
    kind: 'file',
    content,
    charCount: content.length,
    addedAt: '',
    meta: { contentHash: id + '-v1' },
  };
}

function library(docs: BookSource[]) {
  const chunks = new Map(
    docs.map((doc) => [
      doc.id,
      buildChunksForSource(doc.content!).map((h) => ({
        ...h,
        sourceId: doc.id,
        sourceTitle: doc.title,
        sourceKind: doc.kind,
        lineStart: h.lineStart!,
        lineEnd: h.lineEnd!,
      })),
    ]),
  );
  const reader: ChunkReader = {
    scan: (id) => chunks.get(id)!,
    range: (id, first, last) => chunks.get(id)!.slice(first, last + 1),
  };
  const index: ReviewIndex = {
    read: () => undefined,
    opening: (id) => chunks.get(id)![0]!.text,
    search: async () => [],
    locate: (q) => chunks.get(q.sourceId)!.find((h) => h.pageNum === q.pageNum && h.text.includes(q.label)),
    neighbor: (h, offset) => chunks.get(h.sourceId)![h.chunkIndex + offset],
    problems: (doc, wanted) => numberedSpans(doc, wanted, reader),
  };
  const ids = docs.map((d) => d.id);
  const ground = (questions: ReviewQuestion[][], only = false, budget = 4000) => {
    const methods: ReviewMethod[] = questions.map((group) => ({
      name: '流量',
      queries: ['流量'],
      questions: group,
      scope: [],
      sourceIds: ids,
    }));
    return groundReview(
      docs,
      { scopeSourceIds: [], excluded: [], methods, restricted: true },
      '',
      budget,
      ids,
      index,
      only,
    );
  };
  return { ground, index, reader };
}

const paper = file('exam-a', '期末试卷', [
  '<!-- page:5 -->',
  '第2题 求水温。',
  '第3题 已知水量和用时。',
  '(1) 计算流量。',
  '<!-- page:6 -->',
  '(2) 流量减半时用时如何变化？',
  '第4题 相邻河流的流量是多少？',
]);
const third = { sourceId: paper.id, pageNum: 5, lineStart: 3, label: '第3题' };

it('从原文自动定位题签和行号，提纲中的资料序号转换成真实资料标识', async () => {
  const docs = [paper];
  const inventory = reviewInventory({ title: '备考', sources: docs });
  const chapter = compileReviewPlan(inventory, {
    chapters: [{ title: '流量', methods: [{ name: '求流量', queries: ['第3题'], sourceRefs: ['S1'] }] }],
  }).chapters[0]!;
  const guide = studyOutline(chapter.review, chapter.title, chapter.summary, docs, '').review!;
  expect(guide.methods[0]?.questions).toMatchObject([third]);
  const result = await groundReview(docs, guide, '', 4000, [paper.id], library(docs).index);
  expect(result.promptText).toContain('流量减半');
  expect(result.promptText).not.toMatch(/第2题|第4题/);
  expect(result.reviewFocus).toMatchObject([{ sourceId: paper.id, number: 3, pages: [5, 6] }]);
});

it('按题签取跨页题干和配套解答，讲义仍作依据，追问第二问只回原卷', async () => {
  const answers = file('key-a', '期末试卷参考答案', [
    '<!-- page:9 -->',
    '第3题 用时翻倍。',
    '第4题 相邻河流的参考数值。',
  ]);
  const notes = file('lecture', '课堂讲义', ['流量定义为单位时间通过的水量。']);
  const docs = [paper, answers, notes];
  const { ground, reader } = library(docs);
  const result = await ground([[third, { ...third, sourceId: answers.id, pageNum: 9, lineStart: 2 }]]);
  expect(result.promptText).toContain('流量减半');
  expect(result.promptText).toContain('流量定义');
  expect(result.promptText).toContain('用时翻倍');
  expect(result.promptText).not.toMatch(/第2题|第4题|相邻河流/);
  expect(result.citations[0]).toMatchObject({ lineStart: 3, lineEnd: 4 });
  expect(result.evidence?.[0]).toMatchObject({ examples: ['S1:p5', 'S1:p6'], answers: ['S2:p9'] });
  expect(result.reviewFocus).toMatchObject([{ sourceId: paper.id, sourceHash: 'exam-a-v1', number: 3 }]);
  const next = explicitDocumentRequest(docs, '第二问呢', 4000, reader, undefined, false, undefined, {
    priorFocus: result.reviewFocus,
    previous: result.citations,
  });
  expect(next?.promptText).toContain('流量减半');
  expect(next?.promptText).not.toMatch(/相邻河流|用时翻倍/);
  const repeat = explicitDocumentRequest(docs, '这道题呢', 4000, reader, undefined, false, undefined, {
    priorFocus: result.reviewFocus,
  });
  expect(repeat?.promptText).toContain('流量减半');
});

it('同块后一题的跨页小问和解答不能接到前一题', async () => {
  const doc = file('exam', '试卷', [
    '<!-- page:5 -->',
    '## Question 3',
    'Find the speed.',
    '## Question 4',
    '(a) Find the initial price.',
    '<!-- page:6 -->',
    '(b) Find the discounted price.',
    '<!-- page:7 -->',
    'Answer: ten dollars.',
  ]);
  const { ground } = library([doc]);
  const result = await ground([[{ sourceId: doc.id, label: 'Question 3', pageNum: 5, lineStart: 2 }]]);
  expect(result.promptText).toContain('Find the speed');
  expect(result.citations.map((c) => c.tag)).toEqual(['S1:p5']);
  expect(result.promptText).not.toMatch(/price|dollars/);
});

it('同页多题只登记实际选中的原题，续页、配套答案和另一份同号卷各自分开', async () => {
  const doc = file('exam', '试卷', [
    '<!-- page:1 -->',
    'Question 3',
    'Find the speed.',
    'Question 4',
    'Ignore this.',
    'Question 5',
    '(a) Find the price.',
    '<!-- page:2 -->',
    'Question 5 (continued)',
    '(b) Subtract the discount.',
    '<!-- page:3 -->',
    'Answer: ten dollars.',
  ]);
  const { ground } = library([doc, file('other', '旧试卷', ['Question 5', '流量如何计算？'])]);
  const q = (n: number) => ({ sourceId: doc.id, label: 'Question ' + n, pageNum: 1, lineStart: n === 3 ? 2 : 6 });
  const result = await ground([[q(5), q(3)]]);
  expect(result.promptText).toContain('Find the speed');
  expect(result.promptText).toContain('Subtract the discount');
  expect(result.promptText).toContain('ten dollars');
  expect(result.promptText).not.toMatch(/Ignore this|流量如何计算/);
  expect(result.evidence?.[0]?.examples).toEqual(['S1:p1', 'S1:p2']);
  expect(result.reviewFocus).toMatchObject([
    { sourceId: doc.id, number: 3 },
    { sourceId: doc.id, number: 5, pages: [1, 2] },
  ]);
  const only = await ground([[q(5)]], true);
  expect(only.promptText).not.toContain('ten dollars');
});

it('只要题面而题签指向续解时，回到原题并只记录有题干的页', async () => {
  const doc = file('sheet', '试卷', [
    '<!-- page:1 -->',
    'Question 3',
    'How much water is needed?',
    '<!-- page:2 -->',
    'Solution.',
    'Use the volume of the tank.',
    '<!-- page:3 -->',
    'Question 3 (continued)',
    'Multiply by the depth.',
  ]);
  const { ground } = library([doc]);
  const result = await ground([[{ sourceId: doc.id, label: 'Question 3', pageNum: 3 }]], true);
  expect(result.promptText).toContain('How much water');
  expect(result.promptText).not.toMatch(/volume|Multiply/);
  expect(result.reviewFocus).toMatchObject([{ sourceId: doc.id, number: 3, pages: [1] }]);
});

it('答案附录只作解答，题号和原卷相同也不作为追问起点', async () => {
  const doc = file('sheet', '期末试卷', [
    '<!-- page:5 -->',
    '第3题 流量是多少？',
    '<!-- page:6 -->',
    '## 参考答案',
    '第3题 流量是每分钟三升。',
  ]);
  const { ground } = library([doc]);
  const stem = { ...third, sourceId: doc.id, lineStart: 2 };
  const key = { ...stem, pageNum: 6, lineStart: 5 };
  const result = await ground([[stem, key]]);
  expect(result.evidence?.[0]).toMatchObject({ examples: ['S1:p5'], answers: ['S1:p6'] });
  expect(result.reviewFocus).toMatchObject([{ sourceId: doc.id, number: 3, pages: [5] }]);
  expect((await ground([[stem, key]], true)).promptText).not.toContain('每分钟三升');
});

it.each(['命中', '无索引', '未命中'])('共享原文块的两个方法各自保留指定题和行号（题号检索%s）', async (indexed) => {
  const doc = file('sheet', '作业', ['第3题 计算流量。', '第4题 无关条件。', '第5题 比较流量。']);
  const { ground, index } = library([doc]);
  if (indexed === '无索引') delete index.problems;
  if (indexed === '未命中') index.problems = () => [];
  const q = (number: number) => ({ sourceId: doc.id, label: '第' + number + '题', lineStart: number - 2 });
  const result = await ground([[q(3)], [q(5)]]);
  expect(result.promptText).not.toContain('无关条件');
  expect(result.evidence?.map((e) => e.examples)).toEqual([['S1:L1'], ['S1:L3']]);
  expect(result.reviewFocus?.map((f) => f.number)).toEqual([3, 5]);
});

it('无页码的原题不被另一套同号卷的解题步骤干扰，只给题面时也不附加解答', async () => {
  const doc = file('worksheet', '练习', ['第3题 求流量。', '解答：五升。', '第4题 求速度。']);
  const other = file('other', '其他试卷', ['第3题 求流量。', '解答：七升。']);
  const { ground } = library([doc, other]);
  const q = { sourceId: doc.id, label: '第3题', lineStart: 1 };
  const result = await ground([[q]]);
  expect(result.promptText).toContain('五升');
  expect(result.promptText).not.toContain('七升');
  expect(result.reviewFocus).toMatchObject([{ sourceId: doc.id, number: 3 }]);
  const only = await ground([[q]], true);
  expect(only.promptText).toContain('求流量');
  expect(only.promptText).not.toMatch(/解答|五升|七升/);
});

it('同页同号以已核对的原文行为准，错误行号不回退到别的同号题', async () => {
  const doc = file('sheet', '作业', ['<!-- page:5 -->', '第3题 流量甲是多少？', '第3题 流量乙是多少？']);
  const { ground } = library([doc]);
  const q = { ...third, sourceId: doc.id };
  const result = await ground([[q]]);
  expect(result.promptText).toContain('流量乙');
  expect(result.promptText).not.toContain('流量甲');
  expect((await ground([[{ ...q, lineStart: 4 }]])).citations).toEqual([]);
});

it('仅题面时不带解答，只记录预算内实际取到的原题', async () => {
  const answers = file('key', '期末试卷参考答案', ['第3题 用时翻倍。']);
  const key = { sourceId: answers.id, label: '第3题', lineStart: 1 };
  const { ground } = library([paper, answers]);
  const result = await ground([[third, key]], true);
  expect(result.promptText).not.toContain('用时翻倍');
  expect(result.reviewFocus).toMatchObject([{ sourceId: paper.id, number: 3 }]);
  expect((await ground([[third, key]], false, 30)).reviewFocus).toEqual([]);
  expect((await library([answers]).ground([[key]])).reviewFocus).toEqual([]);
});
