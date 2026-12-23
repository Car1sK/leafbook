import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { studyLanguageInstructions } from '../src/ai/language.js';
import { checkLesson } from '../src/ai/lesson-check.js';
import { newQuizChecks, qualitySession, type QualitySend } from '../src/ai/quality.js';
import { changedQuiz, quizzesIn, type QuizEdit } from '../src/ai/quiz-blocks.js';
import { checkQuizGroup } from '../src/ai/quiz-check.js';
import { mountQuality } from '../src/http/quality.js';
import { arithmeticConflicts, quizConflict, reviewHints } from '../src/shared/quality-rules.js';
import { hashQuizQuestion, quizKey } from '../src/shared/quiz.js';

const english = { explanationLanguage: 'en', examAnswerLanguage: 'French' } as const;
const reader = { ...english, title: 'Math', goal: 'Read graphs', focusDirective: 'Axes', background: 'private' };
const quiz = { id: 'q1', question: '2 + 2?', options: ['4', '5'], answerIndex: 0, explanation: 'The answer is A.' };
const lesson = { id: 't1', name: 'Addition', body: 'The result is 2 + 2 = 5.', hints: [] };
const reason = 'Adding two pairs gives a total of four objects, so the stated result of five would require one more object than the question provides.';
const signal = new AbortController().signal;
const reply = (data: unknown) => ({ text: JSON.stringify(data), modelUsed: 'mock', providerUsed: 'api-key' as const });
const choice = { id: 'q1', unique: true, answerIndex: 1, reason };
const block = (raw: unknown) => ['~~~quiz', JSON.stringify(raw), '~~~'].join('\n');

it.each([
  lesson.body, 'We get $2 + 2 = 5$.', 'Thus, 2 + 2 = 5.', 'The result is\n$$2 + 2 = 5$$.',
  'What is the sum? The result is 2 + 2 = 5.', 'A is incorrect. The result is 2 + 2 = 5.',
])('英文等式按独立断言核对，并沿用讲解语种 %s', text => {
  expect(arithmeticConflicts(text, english)).toEqual([expect.stringMatching(/2\+2.*4.*5/)]);
  expect(arithmeticConflicts(text)[0]).toContain('结果应为');
});

it.each([
  'A student wrote: 2 + 2 = 5.', 'The student claims the result is 2 + 2 = 5.',
  'The student wrote "Why? The result is 2 + 2 = 5. Right?"',
  '“Consider this. The result is 2 + 2 = 5. Why?”', 'Counterexample:\n2 + 2 = 5.',
  'Suppose the result is 2 + 2 = 5.', 'If 2 + 2 = 5, then the premise fails.',
  '2 + 2 = 5 is wrong.', 'A common mistake is 2 + 2 = 5.', 'Option B: 2 + 2 = 5.',
  'The result is 2 + 2 = 5. That is wrong.', 'The student answered:\n2 + 2 = 5.',
  'The result is 3.14 + 1 = 4. Rounded to the nearest whole number.',
  'B. 2 + 2 = 5.', 'Round to the nearest integer:\n3.14 + 1 = 4.',
  'The approximate result is 3.14 + 1 = 4.', 'The result is 1/8 = 0.13.', 'The result is 1/8 = 0.12.',
  'In binary, 1+1=10.', 'The result is 10 + 2 + 2 = 14.', 'The result is 2 + 2 = 5 kg.',
  'The result is x2 + 2 = 5.', 'The result is 1,002 + 2 = 1,004.', 'The result is 2 + 2 = 5 - 1.',
])('引语、假设、错误示例、精度和非独立算式不拦截 %s', text => {
  expect(arithmeticConflicts(text, english)).toEqual([]);
});

it.each([
  'The answer is B.', 'The correct answer is **B**.', 'Answer: b.', 'Option B is correct.',
  'B is the correct answer.', 'Therefore, choose B.', 'A is incorrect, so the answer is B.',
  'The correct answer is (B).', 'We can rule out A, so the answer is B.',
  'It’s simple. The answer is B.',
  'The answer is B because the count is five.', 'Rule out A. The correct choice is B.',
])('核对英文解析中确切的单选结论 %s', explanation => {
  expect(quizConflict({ ...quiz, explanation }, english)).toMatch(/B.*A/);
  expect(quizConflict({ ...quiz, explanation })).toContain('解析选了 B');
});

it.each([
  'The answer is A.', 'The answer is not B.', 'Do not select B.', 'B is incorrect.',
  'Option B is ruled out.', 'If B is correct, choose B.', 'A student said:\nThe answer is B.',
  '“The answer is B.” is misleading.', 'Counterexample:\nThe answer is B.', 'The answer is B?',
  'The answer is B, A.', 'The answer is B or A.', 'The answer is B. The answer is A.',
  'The answer is B, which is false.', 'The answer is a number.', 'The answer is H.',
  'The answer is B. This is a counterexample.', 'The student answered:\nThe answer is B.',
  'The text reads “Why? The answer is B. Right?”',
])('不从排除项、引用或含糊表述推断答案 %s', explanation => {
  expect(quizConflict({ ...quiz, explanation }, english)).toBeUndefined();
});

it('提示英文题面与正文的具体差异和省略步骤', () => {
  const hints = reviewHints('Use x > 4. Just apply the formula.', 'x is at least 4.', english);
  expect(hints).toEqual([expect.stringMatching(/≥4.*>4/), expect.stringContaining('step')]);
});

it('自动审校按书籍要求接收较长英文理由，只传原先允许的读者字段', async () => {
  const verdict = { id: lesson.id, status: 'conflict', reason };
  const send = vi.fn<QualitySend>().mockResolvedValue(reply([verdict]));
  expect(reason.length).toBeGreaterThan(120);
  expect(await checkLesson([lesson], '原题', send, signal, 'review', reader)).toEqual([verdict]);
  const request = send.mock.calls[0]![0];
  expect(request.instructions).toContain(studyLanguageInstructions(english, true));
  expect(request.instructions).not.toMatch(/120|private/);
  expect(JSON.parse(request.messages[0]!.content)).toEqual({
    evidence: '原题', items: [lesson], reader: { title: reader.title, goal: reader.goal, focusDirective: reader.focusDirective },
  });
});

it('手动核对无原文时只复算推导，未核实不泄露原始报错', async () => {
  const send = vi.fn<QualitySend>()
    .mockResolvedValueOnce(reply([{ id: lesson.id, status: 'deduction_conflict', reason }]))
    .mockResolvedValueOnce(reply([{ id: lesson.id, status: 'clear', reason }]))
    .mockRejectedValueOnce(new Error('private'));
  const check = () => checkLesson([lesson], '', send, signal, 'manual', reader);
  expect(await check()).toMatchObject([{ status: 'conflict', reason: expect.stringContaining('stated conditions') }]);
  expect(await check()).toMatchObject([{ status: 'uncertain', reason: expect.stringMatching(/source/i) }]);
  expect(await check()).toMatchObject([{ status: 'unverified', reason: expect.stringMatching(/connection/i) }]);
  for (const [request] of send.mock.calls) {
    expect(request.instructions).toContain(studyLanguageInstructions(english, true));
    expect(JSON.parse(request.messages[0]!.content)).toEqual({ evidence: '', items: [lesson] });
  }
});

it.each(['A'.repeat(481), 'Line one\nLine two', 'Hidden\u200Bcontrol'])('英文理由仍拒绝超长和控制字符', async bad => {
  const send = vi.fn<QualitySend>()
    .mockResolvedValueOnce(reply([{ id: lesson.id, status: 'clear', reason: bad }]))
    .mockResolvedValueOnce(reply({ items: [{ ...choice, reason: bad }] }));
  for (const rows of [
    await checkLesson([lesson], 'source', send, signal, 'manual', reader),
    await checkQuizGroup([quiz], 'source', send, signal, english),
  ]) expect(rows).toMatchObject([{ status: 'unverified', reason: expect.stringMatching(/valid/i) }]);
});

it('小测独立作答与分歧仲裁都遵循书籍语种，只有仲裁才发送解析和两份答案', async () => {
  const send = vi.fn<QualitySend>().mockResolvedValue(reply({ items: [choice] }));
  const item = { ...quiz, hint: 'private' };
  const result = await checkQuizGroup([item], 'source', send, signal, reader);
  expect(result).toMatchObject([{ status: 'conflict', reason: 'The review selected B. ' + reason }]);
  const { id, question, options, explanation } = quiz;
  expect(send).toHaveBeenCalledTimes(2);
  for (const [request] of send.mock.calls) {
    expect(request.instructions).toContain(studyLanguageInstructions(english, true));
    expect(JSON.stringify(request)).not.toMatch(/private|120/);
  }
  expect(JSON.parse(send.mock.calls[0]![0].messages[0]!.content)).toEqual({
    evidence: 'source', items: [{ id, question, options }],
  });
  expect(JSON.parse(send.mock.calls[1]![0].messages[0]!.content)).toEqual({
    evidence: 'source', items: [{ id, question, options, explanation, originalAnswerIndex: 0, blindAnswerIndex: 1, blindReason: reason }],
  });
});

it('本地冲突直接给出英文原因，保留原始题卡标识且不触发模型', async () => {
  const text = block([
    { ...quiz, explanation: 'The answer is B.' },
    { ...quiz, question: 'Another?', answerLetter: 'B', answerText: '4' },
    { ...quiz, question: 'Duplicate?', options: ['4', '4'] },
    { ...quiz, question: 'Missing?', answerLetter: 'A' },
  ]);
  const streamText = vi.fn<QualitySend>();
  const notify = vi.fn();
  const keys = quizzesIn(text).map(row => quizKey(row.item));
  const checks = await newQuizChecks(text, '', qualitySession({ streamText }, signal), notify, english);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(streamText).not.toHaveBeenCalled();
  expect(checks.map(c => c.key)).toEqual(keys);
  for (const c of checks) {
    expect(c.status).toBe('conflict');
    expect(c.reason).toMatch(/^[A-Za-z]/);
    expect(c.id).toMatch(/^qv_/);
  }
});

// Invoke the mounted handlers in memory, without a listener, a database or a real provider.
function routes() {
  const post = vi.fn();
  const streamText = vi.fn<QualitySend>();
  const turn = {
    id: 't', status: 'ready' as const, question: 'private', createdAt: '', updatedAt: '',
    generationLanguages: english, content: lesson.body + '\n\n' + block({ ...quiz, explanation: 'The answer is B.' }),
  };
  const node = { id: 'n', title: lesson.name, status: 'ready', content: lesson.body, turns: [turn] };
  const book = { ...reader, explanationLanguage: 'zh-CN', examAnswerLanguage: 'German', chapters: [{ id: 'c', nodes: { n: node } }] };
  const changeQuiz = vi.fn(async (_b, _c, _n, edit: QuizEdit) => changedQuiz(turn, edit));
  const bookStore = { getBook: async () => book, citedText: () => 'source', changeQuiz };
  mountQuality({ post } as unknown as Parameters<typeof mountQuality>[0],
    { bookStore, aiProvider: { streamText } } as unknown as Parameters<typeof mountQuality>[1],
    (_, error) => { throw error; });
  async function call(action: string, body: object) {
    const handler = post.mock.calls.find(([path]) => path.endsWith('/' + action))![1];
    const res = Object.assign(new EventEmitter(), { json: vi.fn() });
    await handler({ params: { bookId: 'b', chapterId: 'c', nodeId: 'n' }, body: { from: 1, ...body } }, res);
    return res.json.mock.calls[0]![0];
  }
  const target = { turnId: 't', questionHash: hashQuizQuestion(quiz.question, quiz.options) };
  return { call, streamText, changeQuiz, turn, target };
}

it('手动核对按追问版本取语言，无记录的正文按书设置，保持题卡和额外信息隔离', async () => {
  const { call, streamText } = routes();
  streamText.mockResolvedValue(reply([{ id: 'check', status: 'clear', reason }]));
  const result = await call('check', { turnId: 't' });
  expect(result.note).toMatchObject({ status: 'conflict', reason: expect.stringMatching(/equals 4/) });
  const [request] = streamText.mock.calls[0]!;
  expect(request.instructions).toContain(studyLanguageInstructions(english, true));
  expect(JSON.stringify(request)).not.toMatch(/private|German|answerIndex|The answer is B|reader":/);
  const data = JSON.parse(request.messages[0]!.content);
  expect(data.reader).toBeUndefined();
  expect(data.items[0].body.trim()).toBe(lesson.body);
  const original = await call('check', {});
  expect(original.note.reason).toContain('结果应为');
  expect(streamText.mock.calls[1]![0].instructions).toContain('German');
});

it('确认和重出均使用追问的语言，重出只发原题、选项与引文，再核对新题', async () => {
  const { call, streamText, changeQuiz, turn, target } = routes();
  const before = structuredClone(turn);
  const confirmed = await call('quiz', { ...target, action: 'confirm', index: 0 });
  expect(streamText).not.toHaveBeenCalled();
  expect(quizzesIn(confirmed.node.content)[0]!.item.explanation).toMatch(/confirmed/);
  expect(confirmed.node.quality.quizzes[0].status).toBe('confirmed');
  const next = { question: '3 + 2?', options: quiz.options, answerLetter: 'B', answerText: '5', explanation: 'The answer is B.' };
  streamText.mockResolvedValueOnce(reply(next)).mockResolvedValueOnce(reply({ items: [choice] }));
  const replaced = await call('quiz', { ...target, action: 'replace' });
  expect(replaced.node.quality.quizzes[0].status).toBe('verified');
  expect(quizzesIn(replaced.node.content)[0]!.item.question).toBe(next.question);
  expect(changeQuiz).toHaveBeenCalledTimes(2);
  expect(turn).toEqual(before);
  expect(streamText).toHaveBeenCalledTimes(2);
  for (const [request] of streamText.mock.calls) {
    expect(request.instructions).toContain(studyLanguageInstructions(english, true));
    expect(JSON.stringify(request)).not.toMatch(/private|German/);
  }
  expect(JSON.parse(streamText.mock.calls[0]![0].messages[0]!.content)).toEqual({
    question: quiz.question, options: quiz.options, evidence: 'source',
  });
  streamText.mockResolvedValueOnce(reply({ ...next, explanation: 'The answer is A.' }));
  const { withUiLanguage } = await import('../src/languages.js');
  await expect(withUiLanguage('en', () => call('quiz', { ...target, action: 'replace' }))).rejects.toThrow(/original question was kept/);
  expect(changeQuiz).toHaveBeenCalledTimes(2);
});
