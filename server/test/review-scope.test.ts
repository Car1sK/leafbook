import { expect, it } from 'vitest';
import type { BookSource } from '../src/types.js';
import { groundReview, type ReviewIndex } from '../src/ai/review-evidence.js';
import { reviewInventory } from '../src/ai/review-materials.js';
import { compileReviewPlan } from '../src/ai/review-plan.js';

function file(id: string, title: string, content: string): BookSource {
  return { id, title, content, charCount: content.length, kind: 'file', addedAt: '' };
}

const index: ReviewIndex = {
  read: () => undefined,
  opening: () => '',
  locate: () => undefined,
  search: async () => [],
  neighbor: () => undefined,
};

it('讲义附有不考项，仍能按读者点名跨语言补查解题原文', async () => {
  const text = 'Average speed equals the total distance divided by the elapsed time.';
  const source = file('S1', 'Lecture 3', '<!-- page:1 -->\nAcceleration is not on the exam.\n<!-- page:2 -->\n' + text);
  const inventory = reviewInventory({ title: '结合 S1 备考', sources: [source] });
  const { review, sourceRefs } = compileReviewPlan(inventory, {
    chapters: [{ title: '求平均速度' }],
  }).chapters[0]!;
  expect(review.excluded).toEqual(['Acceleration']);
  const result = await groundReview([source], review, '', 4000, sourceRefs, {
    ...index,
    supplement: async tasks => {
      expect(tasks[0]?.ids).toEqual(['S1']);
      return [{
        index: 0, term: 'Average speed',
        hit: { sourceId: source.id, sourceKind: 'file', sourceTitle: source.title, chunkIndex: 1, pageNum: 2, text },
      }];
    },
  });
  expect(result.evidence?.[0]?.support).toEqual(['S1:p2']);
  expect(review.methods[0]?.sourceIds).toEqual(['S1']);
  expect(review.scopeSourceIds).toEqual([]);
});

it.each([['指定课件', ['S1']], ['缺少资料编号', []]] as const)('%s 时考试重点照常生效，讲解不增列考点，取材命中讲解页', async (_, refs) => {
  const source = file(
    'S1', '第三周',
    '<!-- page:1 -->\n考试重点：边际成本。\n<!-- page:2 -->\n边际成本等于总成本增量除以产量增量。\n不考：沉没成本。',
  );
  source.meta = { docFormat: 'pptx' };
  const inventory = reviewInventory({ title: '期末复习', sources: [source] });
  expect(inventory.required.map(r => r.label)).toEqual(['边际成本']);
  const plan = compileReviewPlan(inventory, {
    chapters: [{ title: '计算边际成本', sourceRefs: refs }, { title: '比较沉没成本', sourceRefs: refs }],
  });
  expect(plan.overview).toContain('依据上传的考试范围');
  expect(plan.chapters).toHaveLength(1);
  expect(plan.chapters[0]?.review).toMatchObject({
    scopeSourceIds: [], excluded: ['沉没成本'], methods: [{ scope: ['边际成本'], sourceIds: ['S1'] }],
  });
  const { review, sourceRefs } = plan.chapters[0]!;
  const result = await groundReview([source], review, '', 4000, sourceRefs, index);
  expect(result.evidence?.[0]?.support).toEqual(['S1:p2']);
});

it('带句号的排除清单不会因条目较长被识别成新讲解', () => {
  const source = file('S1','Lecture 3','Exam topics: demand\nExcluded:\nOpportunity cost.\nElasticity.');
  const inventory = reviewInventory({title:'备考',sources:[source]});
  expect(inventory.excluded.map(v => v.label)).toEqual(['Opportunity cost','Elasticity']);
  expect(inventory.scopeDocs[0]?.scope.teaching).toHaveLength(0);
});

it.each(['考试重点：供需均衡与价格弹性。','考试重点：\n供需均衡与价格弹性','考试重点：\n1. 供需均衡与价格弹性'])('混合讲义只有考点 %s 而没有对应讲解时，范围页不能作为答题依据', async heading => {
  const source = file('S1','Lecture 6','<!-- page:1 -->\n'+heading+'\n<!-- page:2 -->\n平均速度等于总路程除以总时间。');
  const inventory = reviewInventory({title:'备考',sources:[source]});
  const {review,sourceRefs} = compileReviewPlan(inventory,{
    chapters:[{title:'供需均衡与价格弹性',sourceRefs:['S1']}],
  }).chapters[0]!;
  const result = await groundReview([source], review, '', 4000, sourceRefs, index);
  expect(result.citations).toEqual([]);
});

it('英文试题中的 test coverage 不是考纲声明', async () => {
  const source = file('S1','Practice paper','<!-- page:1 -->\nQuestion 1: Calculate test coverage for 8 of 10 branches.');
  const guide = {scopeSourceIds:[], excluded:[], methods:[
    {name:'Calculate test coverage', queries:['Calculate test coverage','Question 1'], scope:[], sourceIds:['S1']},
  ]};
  const result = await groundReview([source],guide,'',4000,['S1'],index);
  expect(result.promptText).toContain('Calculate test coverage for 8 of 10 branches');
});

it('题设的“不考虑”不等同于教师声明不考', () => {
  const source = file('S1', '力学讲义', '不考虑空气阻力时，加速度是常量。');
  const inventory = reviewInventory({ title: '力学', sources: [source] });
  expect(inventory.scopeDocs).toEqual([]);
  expect(inventory.excluded).toEqual([]);
});

it.each([
  ['考试范围', '课堂讲义'],
  ['最新考试范围', '课堂讲义'],
  ['考试范围', '最新课堂讲义'],
])('%s 与 %s 并存时，点名讲义仍保留考纲，旧考纲不能充当解法', (syllabus, lecture) => {
  const sources = [
    file('S1', syllabus, '考试范围：平均速度。'),
    file('S2', lecture, '平均速度等于总路程除以总用时。\n不考：加速度。'),
  ];
  const request = { chapters: [{ title: '平均速度', sourceRefs: ['S1', 'S2', 'S3'] }] };
  const inventory = reviewInventory({ title: '结合 S2 讲义', sources });
  expect(compileReviewPlan(inventory, request).chapters[0]?.review).toMatchObject({
    scopeSourceIds: ['S1'], excluded: ['加速度'], methods: [{ scope: ['平均速度'], sourceIds: ['S2'] }],
  });
  const chosen = reviewInventory({
    title: '以 S1 为准，结合 S2',
    sources: [...sources, file('S3', '旧考纲', '考试范围：重力。')],
  });
  expect(compileReviewPlan(chosen, request).chapters[0]?.sourceRefs).toEqual(['S1', 'S2']);
});

it('长课件只摘出范围页时用已有摘要辨别讲解，摘要中的其他提法不改考试范围', () => {
  const inventory = reviewInventory({
    title: '复习',
    sources: [{
      title: 'Unit 3.pptx',
      reviewExcerpt: '<!-- page:50 -->\nExam topics: demand\nExcluded: supply',
      meta: { skeletonSummary: 'p.1 Price elasticity equals percentage change in quantity divided by percentage change in price.\np.2 Exam topics: history' },
    }],
  });
  const plan = compileReviewPlan(inventory, { chapters: [{ title: 'Demand', sourceRefs: ['S1'] }] });
  expect(plan.chapters).toHaveLength(1);
  expect(plan.chapters[0]?.review).toMatchObject({
    scopeSourceIds: [], excluded: ['supply'], methods: [{ scope: ['demand'], sourceIds: ['S1'] }],
  });
});

it.each(['期末考纲', '课堂讲义', '第六周.pptx'])('%s 只有范围清单、考务和空页时不能当作解题依据', async title => {
  const source = file(
    'S1', title,
    '# 课程安排\n本次考试实行闭卷测试，请带好证件。\n考试重点：\n1. 史料可信度\n2. 作者立场\n不考：作者生平。\n考试时间另行通知。\n[本页未提取到文字]',
  );
  const inventory = reviewInventory({ title: '按 S1 复习', sources: [source] });
  const { review, sourceRefs } = compileReviewPlan(inventory, {
    chapters: [{ title: '评估史料可信度', sourceRefs: ['S1'], methods: [{ name: '评估史料可信度', scope: ['K1', 'K2'] }] }],
  }).chapters[0]!;
  expect(review).toMatchObject({
    scopeSourceIds: ['S1'], excluded: ['作者生平'], methods: [{ scope: ['史料可信度', '作者立场'], sourceIds: [] }],
  });
  const result = await groundReview([source], review, '', 4000, sourceRefs, index);
  expect(result.citations).toEqual([]);
});

it('考纲、附排除项的讲义和样卷共存时保留原题，讲义补足依据', async () => {
  const sources = [
    file('S1', '考试范围', '考试范围：稀释比例。'),
    file('S2', '实验讲义', '<!-- page:3 -->\n稀释比例 = 原液体积 / 总体积。\n不考：误差分析。'),
    file('S3', '样卷', '<!-- page:5 -->\nQuestion 4\n用 20 毫升原液配成 100 毫升溶液，求稀释比例。'),
  ];
  const inventory = reviewInventory({ title: '备考', sources });
  const { review, sourceRefs } = compileReviewPlan(inventory, {
    chapters: [{ title: '稀释比例', methods: [{
      name: '求稀释比例', sourceRefs: ['S1', 'S2', 'S3'], questions: ['S3Q1'], queries: ['原液体积'],
    }] }],
  }).chapters[0]!;
  expect(review).toMatchObject({
    scopeSourceIds: ['S1'], excluded: ['误差分析'],
    methods: [{ sourceIds: ['S2', 'S3'], questions: [{ sourceId: 'S3', label: 'Question 4' }] }],
  });
  const result = await groundReview(sources, review, '', 4000, sourceRefs, index);
  expect(result.evidence?.[0]).toMatchObject({ primary: true, examples: ['S3:p5'], support: ['S2:p3'] });
  expect(result.promptText).not.toContain('误差分析');
});
