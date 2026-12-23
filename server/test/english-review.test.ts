import { expect, it, vi } from 'vitest';
import type { Book, Chapter, ReviewGuide } from '../src/types.js';
import { hasReviewHeading } from '../src/shared/review-sections.js';
import { qualitySession } from '../src/ai/quality.js';
import { checkReviewLesson, localReviewGaps, markPendingSources, reviewLesson } from '../src/ai/review-lesson.js';
import { reviewInventory } from '../src/ai/review-materials.js';
import { paperRequest, requestsQuestionsOnly } from '../src/ai/review-paper.js';
import { buildReviewOutlinePrompt, compileReviewPlan, prepareReviewChapter, requestsCompactReview } from '../src/ai/review-plan.js';
import { recoverReviewGuide } from '../src/ai/review-recovery.js';
import type { GroundedSourceContext } from '../src/ai/source-context.js';

const original = '给定数组 [3, 8, 9]，求中位数。';
const chapter: Chapter = {
  id: 'c', index: 1, title: 'Median', summary: '', nodes: {}, status: 'pending', updatedAt: '',
  sourceRefs: ['s'], keyConcepts: [],
};
const book: Book = {
  id: 'b', title: 'Statistics', overview: '', learningMode: 'review', chapters: [chapter],
  explanationLanguage: 'en', examAnswerLanguage: 'French', createdAt: '', updatedAt: '',
  sources: [{ id: 's', title: 'Exercises', kind: 'text', content: original, charCount: original.length, addedAt: '' }],
};
const guide: ReviewGuide = {
  methods: [{ name: 'Find the median', scope: [], queries: ['中位数'], sourceIds: ['s'] }],
  excluded: ['方差'], scopeSourceIds: [],
};
const grounded: GroundedSourceContext = {
  usedFts: false, promptText: '【[S1:p1] Exercises】\n' + original,
  citations: [{
    sourceIndex: 1, sourceId: 's', sourceKind: 'text', sourceTitle: 'Exercises',
    pageNum: 1, tag: 'S1:p1', snippet: original,
  }],
  evidence: [{ examples: ['S1:p1'], support: [] }],
};
const empty: GroundedSourceContext = { usedFts: false, promptText: '', citations: [] };
const only = { ...book, goal: 'Only show the questions.' };
const title = '### Find the median\n';
const paper = title + '**Question** ' + original + ' [S1:p1]';
const lesson = title + [
  '**Question:** What is the median of [3, 8, 9]? [S1:p1]',
  '**Reasoning** In a sorted list of three values, the middle one is the median.',
  '**Exam answer** La médiane est 8.',
].join('\n');

function check(prompt: ReturnType<typeof reviewLesson>, text: string, reply = '') {
  const streamText = vi.fn(async () => ({ text: reply, providerUsed: 'api-key' as const, modelUsed: 'test' }));
  const session = qualitySession({ streamText }, new AbortController().signal);
  return { streamText, result: checkReviewLesson(text, prompt, prompt.review, session) };
}

it.each([
  ['question', '题目', 'Question'], ['reasoning', '怎么想', 'Reasoning'], ['answer', '卷面答案', 'Exam answer'],
  ['gap', '材料缺口', 'Missing source material'], ['pending', '讲解待核', 'Needs verification'],
] as const)('按行识别中英文 %s 标题，正文提及和相似词不算标题', (kind, zh, en) => {
  expect(hasReviewHeading('### A\n  **' + zh + '：**', kind)).toBe(true);
  expect(hasReviewHeading('### A\n**' + en + ':**', kind)).toBe(true);
  expect(hasReviewHeading('See **' + en + '** below.', kind)).toBe(false);
  expect(hasReviewHeading('**' + en + ' 2**', kind)).toBe(false);
  expect(hasReviewHeading(en + ':', kind)).toBe(false);
});

it.each([
  only.goal, 'Give me the original questions. Do not include the answers.',
  'Only list the original problems, no solutions.', 'Show me only the original questions.',
  'List the problems without their solutions.', 'Give me the questions. Don’t show any answers.',
])('只列原题，答卷语言不构成求解请求 %s', goal => {
  expect(paperRequest({ title: 'Review', goal, examAnswerLanguage: 'English' })).toBe(true);
  expect(requestsQuestionsOnly({ ...book, goal }, chapter, 'Continue with question 2.')).toBe(true);
  expect(requestsQuestionsOnly({ ...book, goal }, chapter, 'Now explain question 2.')).toBe(false);
});

it.each([
  'Only use the original questions.', 'Do not just list the questions.',
  'Only show the questions, then give me the answers.', 'Only list the original problems with worked solutions.',
  'Explain the questions one by one, no final answers.', 'Answer the questions only in French.',
  'Do not only show the questions. Explain each one.', 'Give me the original questions and solve them.',
])('题源限制、否定只出题和主动求解都不进入试卷模式 %s', goal => {
  expect(paperRequest({ title: 'Review', goal })).toBe(false);
});

it.each(['Explain each question one by one', 'Compare the two papers', 'Give a step-by-step derivation'])(
  '细讲和对比单独展开，否定要求仍合讲 %s', goal => {
    expect(requestsCompactReview({ ...book, goal }, chapter)).toBe(false);
    expect(requestsCompactReview({ ...book, goal: 'Do not ' + goal }, chapter)).toBe(true);
    expect(requestsCompactReview({ ...book, goal, focusDirective: only.goal }, chapter)).toBe(true);
  },
);

it('英文目录保留原语排除项、检索词和题号，漏掉考点时用英文说明', () => {
  const input = {
    ...book, sources: [
      { title: 'Exam scope', content: 'Exam topics: 中位数, 均值. Excluded: 方差, 标准差.' },
      { title: 'Exercises', content: 'Question 1\n' + original },
    ],
  };
  const inventory = reviewInventory(input);
  const prompt = buildReviewOutlinePrompt(input, inventory);
  expect(prompt.instructions).toContain('Teach in English');
  expect(prompt.instructions).not.toContain('用简体中文');
  expect(prompt.messages[0]!.content).toContain('Excluded · S1 · 标准差');
  const plan = compileReviewPlan(inventory, { chapters: [{
    title: 'Median', methods: [
      { name: 'Find the median', queries: ['中位数', '方差'], questions: ['S2Q1'], scope: ['K1'] },
      { name: '方差', scope: ['K2'] },
    ],
  }] });
  expect(plan.overview).toContain('exam scope');
  expect(plan.chapters[1]?.summary).toContain('original scope');
  expect(plan.chapters[0]?.review).toMatchObject({
    excluded: ['方差', '标准差'], methods: [{ queries: ['中位数'], questions: [{ label: 'Question 1', sourceId: 'S2' }] }],
  });
});

it('补查保留原文短语、指定资料与已定排除项', async () => {
  const updated = await recoverReviewGuide(book, {
    ...chapter, outline: { createdAt: '', parts: [], review: guide },
  }, async ({ instructions, messages }) => {
    expect(instructions).toContain('Teach in English');
    expect(instructions).not.toContain('中文方法名');
    expect(messages[0]!.content).toContain('Exclude 方差');
    const method = {
      task: 'T1', name: 'Find the median', queries: ['给定数组', '方差'], sourceRefs: ['S1'],
      pages: [{ source: 'S1', page: 1, phrase: '给定数组' }],
    };
    return { text: JSON.stringify({ methods: [method] }), providerUsed: 'api-key', modelUsed: 'test' };
  }, {
    needs: [{ index: 0, reason: 'Missing page' }], preview: () => original,
    related: async () => [], pageContains: (_, page, phrase) => page === 1 && original.includes(phrase),
  });
  expect(updated?.methods[0]).toMatchObject({
    queries: ['中位数', '给定数组'], pages: [{ sourceId: 's', pageNum: 1, label: '给定数组' }],
  });
});

it('只出题时过滤原题同页的解法和答案，原文不翻译，缺标题时补上英文标题', async () => {
  const p = reviewLesson(only, chapter, guide, {
    ...grounded, promptText: grounded.promptText + '\n**Reasoning** Read the middle value.\n**Exam answer** 8',
  }, []);
  expect(p.evidence).not.toMatch(/Reasoning|Exam answer|middle value/);
  expect(p.availableCitations[0]!.snippet).toBe(original);
  expect(p.instructions).not.toContain('French');
  const { result, streamText } = check(p, paper.replace('**Question** ', ''));
  expect((await result).text).toBe(paper);
  expect(streamText).not.toHaveBeenCalled();
});

it.each(['\n**Exam answer** 8', '\n**Reasoning** Use the middle value.', '[S1:p99]'])(
  '拒绝追加的答案、提示和伪造出处，补写失败时不回填泄题草稿 %s', async extra => {
    const p = reviewLesson(only, chapter, guide, grounded, []);
    const { result, streamText } = check(p, paper + extra, paper + extra);
    await expect(result).rejects.toMatchObject({
      partial: title + '\n**Missing source material** The question or its source could not be verified against the original.',
    });
    expect(streamText).toHaveBeenCalledTimes(1);
  },
);

it('英文缺口可重查，不覆盖原有内容', () => {
  const p = reviewLesson(only, chapter, guide, empty, []);
  expect(localReviewGaps(p.review)).toContain('**Missing source material**');
  markPendingSources(p.review, guide, chapter.sourceRefs, [{ id: 's', semantic: 'building' }]);
  const content = localReviewGaps(p.review)!;
  expect(content).toContain('semantic search');
  const old: Chapter = { ...chapter, rootNodeId: 'n', nodes: {
    n: { id: 'n', title: 'Median', kind: 'lecture', parentId: null, childrenIds: [], status: 'ready', content, createdAt: '', updatedAt: '' },
  } };
  prepareReviewChapter(only, old);
  expect(old.outline?.review?.methods[0]?.sourceIds).toEqual(['s']);
  expect(old.nodes.n?.content).toBe(content);
});

it('英文讲解把答卷语言传给审校，局部缺口不丢其他答案', async () => {
  const p = reviewLesson(book, chapter, guide, grounded, []);
  expect(p.instructions).toMatch(/\*\*Question\*\*[\s\S]*\*\*Reasoning\*\*[\s\S]*\*\*Exam answer\*\*/);
  expect(p.review.reader).toMatchObject({ explanationLanguage: 'en', examAnswerLanguage: 'French' });
  const text = lesson + '\n**Missing source material** (b) The figure was unavailable.';
  const { result } = check(p, text, '[{"id":"t1","status":"clear","reason":"Verified."}]');
  await expect(result).resolves.toMatchObject({ text, notes: [{ status: 'clear' }] });
});

it('英文自拟题必须有明确标记，原题不能改成自拟', async () => {
  const p = reviewLesson({ ...book, sources: [] }, chapter, guide, empty, []);
  expect(p.instructions).toContain('Practice example');
  const plain = lesson.replace(' [S1:p1]', '');
  const example = plain.replace('What', 'Practice example: What');
  await expect(check(p, plain, example).result).resolves.toMatchObject({ text: example, notes: [{ status: 'corrected' }] });
  const source = reviewLesson(book, chapter, guide, grounded, []);
  await expect(check(source, lesson.replace('What', 'Practice example: What'), lesson).result)
    .resolves.toMatchObject({ text: lesson, notes: [{ status: 'corrected' }] });
});

it.each([
  lesson.replace('La médiane est 8.', '\n**Missing source material** The figure was unavailable.'),
  lesson.replace('**Reasoning**', '**Exam answer**'),
  lesson.replace('[3, 8, 9]', '[9, 8, 3]'),
  title + '**Missing source material**',
])('英文结构不完整或条件变化时不能直接通过审校', async text => {
  const p = reviewLesson(book, chapter, guide, grounded, []);
  const { result, streamText } = check(p, text);
  await expect(result).rejects.toMatchObject({ partial: expect.stringContaining('**Needs verification**') });
  expect(streamText).toHaveBeenCalledTimes(1);
});
