import { expect, it } from 'vitest';
import { buildOutlinePrompt } from '../src/ai/prompts.js';
import { buildOutlineCorpusDigest, outlineBudget, sourceMetaWithSkeleton } from '../src/ai/source-skeleton.js';

function lecture(n: number, pageText: (page: number) => string, slides = false) {
  const title = 'Lecture ' + n;
  const content = Array.from({ length: 80 }, (_, i) => '<!-- page:' + (i + 1) + ' -->\n' + pageText(i + 1)).join('\n');
  const meta = { pageCount: 80, ...(slides ? { slideCount: 80 } : {}) };
  // The draft usually reaches the planner with only its stored skeleton.
  return { title, meta: sourceMetaWithSkeleton({ title, content, meta }) };
}

it('普通规划从 300 份讲义的已存摘要中保留第 168 份第 21 页独有标题', () => {
  const topic = '双重差分平行趋势检验';
  const sources = Array.from({ length: 300 }, (_, i) => lecture(i + 1, page =>
    '## ' + (i === 167 && page === 21 ? topic : '第' + page + '单元 基础知识回顾与练习')));
  const message = buildOutlinePrompt({ title: '计量经济学', sources }).messages[0]!.content;
  const digest = buildOutlineCorpusDigest(sources);
  expect(outlineBudget(sources.length)).toBe(45_000);
  expect(digest.length).toBeLessThanOrEqual(45_000);
  expect([...message.matchAll(/\[S(\d+)\]/g)].map(m => Number(m[1]))).toEqual(sources.map((_, i) => i + 1));
  const block = message.split('[S168]')[1]!.split('[S169]')[0]!;
  expect(block).toContain('p.21 ## ' + topic);
  expect(message.includes(digest)).toBe(true);
});

it('跨讲义的同一标题只按文档计数，页码与章号变化不影响判断', () => {
  const sources = ['抽样误差', '替代效应', '市场出清'].map((topic, i) => ({
    title: '讲义' + i, meta: { skeletonSummary: [
      'p.' + (i + 1) + ' ## 第' + (i + 1) + '讲 课前回顾',
      'p.23 ## ' + topic,
      'p.45 ## 课后练习',
    ].join('\n') },
  }));
  const digest = buildOutlineCorpusDigest(sources, { totalBudgetChars: 120 });
  expect(digest).toContain('p.23 ## 抽样误差');
  expect(digest).not.toMatch(/课前回顾|课后练习/);
});

it.each([false, true])('长资料先保留中段正文的定义和考点，再压缩重复的标题（幻灯片 %s）', slides => {
  const doc = lecture(1, page => [
    '## ' + 'Review of the course and practice material '.repeat(2) + page,
    'Background and calculations.',
    page === 21 ? 'Definition: common support requires overlap.' : '',
    page === 57 ? '必考：安慰剂检验的适用条件' : '',
    '<!-- ref-section:start -->', '必考：文后条目', '<!-- ref-section:end -->',
  ].join('\n'), slides);
  expect(doc.meta.skeletonSummary!.length).toBeLessThanOrEqual(4500);
  const digest = buildOutlineCorpusDigest([doc], { totalBudgetChars: 165, explanationLanguage: 'en' });
  expect(digest.length).toBeLessThanOrEqual(165);
  expect(digest).toContain('p.21 Definition: common support requires overlap.');
  expect(digest).toContain('p.57 必考：安慰剂检验的适用条件');
  expect(digest).not.toContain('文后条目');
});

it('无标题的多页讲义也保留中段独有的页首主题', () => {
  const doc = lecture(1, page => page === 27 ? 'Instrumental variables' : 'General overview');
  const digest = buildOutlineCorpusDigest([doc], { totalBudgetChars: 100, explanationLanguage: 'en' });
  expect(digest).toContain('p.27 Instrumental variables');
});

it('导入时先缩短冗长的页标题，让每一页都能参加跨文档筛选', () => {
  const doc = lecture(1, page => '## 第' + page + '讲 ' + '课程导读与阅读建议'.repeat(12));
  const summary = doc.meta.skeletonSummary!;
  expect(summary.length).toBeLessThanOrEqual(4500);
  expect([...summary.matchAll(/^p\.(\d+) /gm)].map(m => Number(m[1]))).toEqual(Array.from({ length: 80 }, (_, i) => i + 1));
});

it.each([
  ['zh-CN', '请着重讲清样本选择偏差的原因', '样本选择偏差'],
  ['en', 'Focus on regression discontinuity', 'Regression discontinuity'],
] as const)('用户点名的常见主题优先于无关的独有标题（%s）', (explanationLanguage, focusDirective, topic) => {
  const sources = [1, 2, 3].map(n => lecture(n, page =>
    '## ' + (page === 33 ? topic : page === 1 ? 'Case study ' + String.fromCharCode(64 + n) : 'Section ' + page)));
  const totalBudgetChars = explanationLanguage === 'en' ? 270 : 180;
  expect(buildOutlineCorpusDigest(sources, { totalBudgetChars, explanationLanguage })).not.toContain(topic);
  const digest = buildOutlineCorpusDigest(sources, { totalBudgetChars, explanationLanguage, focusDirective });
  for (const block of digest.split('\n\n')) expect(block).toContain('p.33 ## ' + topic);
  expect(digest.length).toBeLessThanOrEqual(totalBudgetChars);
});

it('长单行文本不丢开头，点名的词跨过截断位置时仍保留完整原词', () => {
  const source = { title: '读书笔记', content: '课堂实录' + '资料'.repeat(18) + '断点回归设计' + '正文'.repeat(2500) };
  const meta = sourceMetaWithSkeleton(source);
  expect(meta.skeletonSummary).toContain('课堂实录');
  const digest = buildOutlineCorpusDigest([{ title: source.title, meta }], { totalBudgetChars: 64, goal: '断点回归设计' });
  expect(digest).toContain('断点回归设计');
  expect(digest.length).toBeLessThanOrEqual(64);
});
