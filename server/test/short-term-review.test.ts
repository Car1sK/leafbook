import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { BookStore } from '../src/storage/book-store.js';
import { questionFixture, quizMarkdown } from './quiz-fixture.js';
import type { LearningMode } from '../src/types.js';

let dir: string;
let store: BookStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'study-short-term-'));
  store = new BookStore(dir);
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

async function makeBook(learningMode: LearningMode, title = '备考', options = ['甲', '乙']) {
  const question = questionFixture(title + '例题', options, 1);
  const other = questionFixture(title + '变式', options, 0);
  const book = await store.createBook({
    title, learningMode, overview: '', chapters: [{ title: '练习', summary: '', keyConcepts: [] }],
  });
  await store.mutateBook(book.id, b => {
    const ch = b.chapters[0]!;
    ch.rootNodeId = 'root';
    ch.status = 'ready';
    const common = { status: 'ready' as const, createdAt: b.createdAt, updatedAt: b.updatedAt };
    ch.nodes.root = {
      ...common, id: 'root', parentId: null, childrenIds: ['leaf'], kind: 'lecture', title, content: '讲解正文',
    };
    ch.nodes.leaf = {
      ...common, id: 'leaf', parentId: 'root', childrenIds: [], kind: 'leaf', title: '追问', content: '旁支笔记' + quizMarkdown(question, other),
      question: '怎么推导？', anchor: { quote: '划词', prefix: '', suffix: '' },
    };
  });
  return {
    bookId: book.id, chapterId: book.chapters[0]!.id, nodeId: 'leaf', ...question, selectedIndex: 0,
  };
}

// Only historical backups may contain attempts made in Exam review.
function oldAttempt(input: Awaited<ReturnType<typeof makeBook>>) {
  const {bookId, chapterId, nodeId, questionHash, questionText, selectedIndex, correctIndex} = input;
  const correct = selectedIndex === correctIndex;
  store.database.prepare(
    'INSERT INTO quiz_attempts (id, book_id, chapter_id, node_id, question_hash, question_text, selected_index, correct_index, is_correct, created_at, review_skipped) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
  ).run('qa_' + crypto.randomUUID().replaceAll('-', '').slice(0,12), bookId, chapterId, nodeId, questionHash,
    questionText, selectedIndex, correctIndex, Number(correct), correct ? '2026-01-02T00:00:00.000Z' : '2026-01-01T00:00:00.000Z', Number(!correct));
}

const failed = { passed: false, userExplanation: '复述', feedback: '还缺一步', checkedAt: '2026-01-01T00:00:00.000Z' };
const passed = { ...failed, passed: true, feedback: '通过' };

it('复习档拒绝新作答，重开保留追问、划词、掌握、旧复述和旧成绩，不建长期卡', async () => {
  const quiz = await makeBook('review');
  const { bookId, chapterId, nodeId } = quiz;
  await store.updateNode(bookId, chapterId, 'root', { mastery: 'mastered' });
  await store.updateNode(bookId, chapterId, nodeId, { mastery: 'mastered', branchStyle: 'child' });
  await store.mutateBook(bookId, b => { b.chapters[0]!.nodes[nodeId]!.feynman = passed; });
  await expect(store.saveFeynmanCheck(bookId, chapterId, nodeId, failed)).rejects.toThrow(/复习档/);
  await expect(store.saveQuizAttempt(quiz)).rejects.toThrow(/复习档/);
  await expect(store.saveQuizAttempt({ ...quiz, selectedIndex: 1 })).rejects.toThrow(/复习档/);
  expect(await store.listQuizAttempts(bookId)).toHaveLength(0);
  oldAttempt(quiz);
  oldAttempt({ ...quiz, selectedIndex: 1 });
  store.close();
  store = new BookStore(dir);
  const backup = (await store.exportBackup(bookId))!;
  expect(backup.chapters[0]!.nodes).toMatchObject({
    root: { mastery: 'mastered' },
    leaf: { mastery: 'mastered', feynman: passed, question: '怎么推导？', anchor: { quote: '划词' }, content: '旁支笔记' + quizMarkdown(quiz, questionFixture('备考变式', ['甲', '乙'], 0)) },
  });
  expect(backup.reviewCards).toEqual([]);
  expect((await store.listQuizAttempts(bookId)).map(a => a.isCorrect)).toEqual([true, false]);
  expect(await store.latestQuizAnswers(bookId)).toEqual([{ chapterId, nodeId, questionHash: quiz.questionHash, selectedIndex: 1, correctIndex: 1, isCorrect: true }]);
  expect(store.reviewEngine.getCrossBookProfile()).toEqual({ masteredConcepts: [], activeMisconceptions: [] });
  backup.quizAttempts[1]!.reviewSkipped = true;
  await expect(store.restoreBackup(backup)).rejects.toThrow(/只有错题/);
});

it('切到复习档后冻结旧卡，释放当日名额，隔离评分、导出与画像，切回后沿用原排期', async () => {
  const quiz = await makeBook('deep');
  const { bookId, chapterId, nodeId } = quiz;
  await store.updateNode(bookId, chapterId, 'root', { mastery: 'mastered' });
  await store.saveQuizAttempt(quiz);
  const engine = store.reviewEngine;
  const rated = engine.getDueSummary().cards[0]!;
  await store.saveFeynmanCheck(bookId, chapterId, nodeId, failed);
  const other = await makeBook('fast', '常规');
  await store.saveQuizAttempt(other);
  const now = new Date();
  engine.rateCard(rated.id, 3, now);
  const original = (await store.exportBackup(bookId))!.reviewCards;
  expect(engine.getDueSummary({ now, dailyCap: 1 })).toMatchObject({ completedToday: 1, cards: [] });
  await store.setBookLearningMode(bookId, 'review');
  await expect(store.saveFeynmanCheck(bookId, chapterId, nodeId, passed)).rejects.toThrow(/复习档/);
  await expect(store.saveQuizAttempt(quiz)).rejects.toThrow(/复习档/);
  oldAttempt({ ...quiz, ...questionFixture('备考变式', ['甲', '乙'], 0), selectedIndex: 1 });
  expect(engine.getDueSummary({ bookId, now })).toMatchObject({
    totalCards: 0, completedToday: 0, totalDue: 0, deferredCount: 0, cards: [],
  });
  expect(engine.getDueSummary({ now, dailyCap: 1 })).toMatchObject({
    totalCards: 1, completedToday: 0, totalDue: 1, deferredCount: 0, cards: [{ bookId: other.bookId }],
  });
  expect(() => engine.rateCard(rated.id, 1)).toThrow(/找不到/);
  expect(engine.exportAnkiTsv()).not.toContain(quiz.questionText);
  expect(engine.getCrossBookProfile(other.bookId)).toEqual({
    masteredConcepts: [], activeMisconceptions: [expect.objectContaining({ bookTitle: '常规' })],
  });
  const paused = (await store.exportBackup(bookId))!;
  expect(paused.reviewCards).toEqual(original);
  expect(paused.quizAttempts.map(a => a.reviewSkipped)).toEqual([undefined, true]);
  const copy = await store.restoreBackup(paused);
  expect(engine.getDueSummary({ bookId: copy.id }).totalCards).toBe(0);
  const restored = (await store.exportBackup(copy.id))!;
  expect(restored.quizAttempts.map(a => a.reviewSkipped)).toEqual([undefined, true]);
  expect(restored.reviewCards.map(c => c.dueAt)).toEqual(original.map(c => c.dueAt));
  await store.setBookLearningMode(bookId, 'fast');
  expect((await store.exportBackup(bookId))!.reviewCards).toEqual(original);
  expect(engine.getDueSummary({ bookId, now })).toMatchObject({ totalCards: 3, completedToday: 1, totalDue: 1 });
  expect(engine.getCrossBookProfile().masteredConcepts).toContain('备考');
});

it.each(['deep', 'fast'] as const)('切回 %s 后备份和恢复不补卡，再答错才入队，同题短期记录不能替代长期记录', async mode => {
  const quiz = await makeBook('review');
  oldAttempt(quiz);
  await store.setBookLearningMode(quiz.bookId, mode);
  const backup = (await store.exportBackup(quiz.bookId))!;
  expect(backup.reviewCards).toEqual([]);
  expect(backup.quizAttempts[0]).toMatchObject({ reviewSkipped: true });
  const copy = await store.restoreBackup(backup);
  expect((await store.exportBackup(copy.id))!.reviewCards).toEqual([]);
  await store.saveQuizAttempt({ ...quiz, bookId: copy.id });
  expect(store.reviewEngine.getDueSummary({ bookId: copy.id }).cards).toMatchObject([{ lapses: 1 }]);
  const mixed = (await store.exportBackup(copy.id))!;
  expect(mixed.quizAttempts.map(a => a.reviewSkipped)).toEqual([true, undefined]);
  await expect(store.restoreBackup({ ...mixed, reviewCards: [] })).rejects.toThrow(/缺少/);
  await expect(store.restoreBackup({ ...mixed, quizAttempts: mixed.quizAttempts.slice(0, 1) })).rejects.toThrow(/不匹配/);
  delete backup.quizAttempts[0]!.reviewSkipped;
  await expect(store.restoreBackup(backup)).rejects.toThrow(/缺少/);
});

it('升级旧库时保留复习档原有的错题关联，旧备份恢复后仍需对应的卡', async () => {
  const quiz = await makeBook('deep');
  await store.saveQuizAttempt(quiz);
  await store.setBookLearningMode(quiz.bookId, 'review');
  store.database.exec("ALTER TABLE quiz_attempts DROP COLUMN review_skipped; UPDATE schema_meta SET value='6' WHERE key='schema_version'");
  store.close();
  store = new BookStore(dir);
  const backup = (await store.exportBackup(quiz.bookId))!;
  expect(backup.quizAttempts[0]).not.toHaveProperty('reviewSkipped');
  await expect(store.restoreBackup({ ...backup, reviewCards: [] })).rejects.toThrow(/缺少/);
  const copy = await store.restoreBackup(backup);
  expect(store.reviewEngine.getDueSummary().totalCards).toBe(0);
  await store.setBookLearningMode(copy.id, 'deep');
  expect(store.reviewEngine.getDueSummary().cards).toMatchObject([{ bookId: copy.id, lapses: 1 }]);
});

it('复习卡的易错点不从公式中间截断，超长答案只提示选项字母', async () => {
  const formula = '$' + 'x_i + '.repeat(20) + 'x_n$';
  const quiz = await makeBook('deep', '备考', [formula, '$y=0$']);
  await store.saveQuizAttempt(quiz);
  let card = store.reviewEngine.getDueSummary().cards[0]!;
  expect(card.misconception).toContain(formula);
  expect(card.misconception).toContain('$y=0$');
  const long = await makeBook('deep', '长公式', [formula.repeat(25), '$y=0$']);
  await store.saveQuizAttempt(long);
  card = store.reviewEngine.getDueSummary({ bookId: long.bookId }).cards[0]!;
  expect(card.misconception).toContain('选项 A');
  expect(card.misconception).not.toContain('x_i');
  expect((await store.exportBackup(quiz.bookId))?.reviewCards).toHaveLength(1);
});

it('升级上一版书库时保留旧题的正文、作答快照和复习卡，不回填新判分', async () => {
  const quiz = await makeBook('deep');
  await store.saveQuizAttempt(quiz);
  const saved = (await store.exportBackup(quiz.bookId))!;
  const latest = await store.latestQuizAnswers(quiz.bookId);
  store.database.exec("ALTER TABLE nodes DROP COLUMN quality_json; UPDATE schema_meta SET value='8' WHERE key='schema_version'");
  store.close();
  store = new BookStore(dir);
  expect(store.database.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value).toBe('13');
  const migrated = (await store.exportBackup(quiz.bookId))!;
  expect(migrated.chapters).toEqual(saved.chapters);
  expect(migrated.quizAttempts).toEqual(saved.quizAttempts);
  expect(migrated.reviewCards).toEqual(saved.reviewCards);
  expect(await store.latestQuizAnswers(quiz.bookId)).toEqual(latest);
  await store.saveQuizAttempt({ ...quiz, selectedIndex: 1 });
  expect(await store.listQuizAttempts(quiz.bookId)).toHaveLength(2);
  expect((await store.exportBackup(quiz.bookId))!.reviewCards).toHaveLength(1);
});
