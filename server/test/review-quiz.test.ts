import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deletionScope, deletionVersion, outlineSnapshot } from '../src/outline-snapshot.js';
import { BookStore, stripTermMarkers } from '../src/storage/book-store.js';
import { questionFixture, quizMarkdown } from './quiz-fixture.js';
import { QuizCard, hashQuizQuestion } from '../../web/src/components/StudyBlocks.js';

describe('复习和作答记录', () => {
  let directory: string;
  let store: BookStore;
  let bookId: string;
  let chapterId: string;
  let otherChapterId: string;
  const fixture = (suffix = '') => questionFixture('哪个选项正确？' + suffix, ['甲', '乙'], 1, '乙符合条件。');
  const variants = Array.from({ length: 202 }, (_, i) => fixture(String(i)));

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'study-review-'));
    store = new BookStore(directory);
    const book = await store.createBook({
      title: '测试书', overview: '',
      chapters: ['第一章', '第二章'].map(title => ({ title, summary: '', keyConcepts: [] })),
    });
    bookId = book.id;
    chapterId = book.chapters[0]!.id;
    otherChapterId = book.chapters[1]!.id;
    await store.mutateBook(bookId, b => {
      for (const ch of b.chapters) {
        ch.rootNodeId = 'root';
        ch.status = 'ready';
        ch.nodes.root = {
          id: 'root', kind: 'lecture', parentId: null, childrenIds: [], status: 'ready',
          title: ch.title, content: '正文' + quizMarkdown(fixture()), createdAt: b.createdAt, updatedAt: b.updatedAt,
        };
      }
      const nodes = b.chapters[0]!.nodes;
      nodes.child = { ...nodes.root!, id: 'child', parentId: 'root', title: '词条', kind: 'leaf' };
      nodes.root!.childrenIds = ['child'];
    });
  });

  afterEach(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function removeChild() {
    const ch = (await store.getBook(bookId))!.chapters[0]!;
    await store.deleteNodeSubtree(bookId, chapterId, 'child', {
      confirmed: true, version: await deletionVersion(deletionScope(ch, 'child').snapshot),
    });
  }

  const attempt = (nodeId = 'child', ch = chapterId) => ({
    bookId, chapterId: ch, nodeId, ...fixture(), selectedIndex: 0,
  });

  it('重开时每章每题只回填最新作答，超过 200 次的记录也不丢失', async () => {
    await store.saveQuizAttempt(attempt('root', chapterId));
    await store.saveQuizAttempt({ ...attempt('root', otherChapterId), selectedIndex: 1 });
    await store.mutateBook(bookId, b => { b.chapters[0]!.nodes.child!.content = quizMarkdown(...variants); });
    for (let i = 0; i < 202; i++) {
      await store.saveQuizAttempt({ ...attempt(), selectedIndex: 1, ...variants[i]! });
    }
    await store.saveQuizAttempt({ ...attempt(), selectedIndex: 0, ...variants[201]! });
    const answers = await store.latestQuizAnswers(bookId);
    expect(answers).toHaveLength(204);
    expect(answers).toEqual(expect.arrayContaining([
      { chapterId, nodeId: 'root', questionHash: fixture().questionHash, selectedIndex: 0, correctIndex: 1, isCorrect: false },
      { chapterId: otherChapterId, nodeId: 'root', questionHash: fixture().questionHash, selectedIndex: 1, correctIndex: 1, isCorrect: true },
      { chapterId, nodeId: 'child', questionHash: variants[201]!.questionHash, selectedIndex: 0, correctIndex: 1, isCorrect: false },
    ]));
  });

  it('标记掌握和费曼通过保留两天排期，不占今日名额，只有评分才计入完成', async () => {
    await store.updateNode(bookId, chapterId, 'root', { mastery: 'mastered' });
    await store.saveFeynmanCheck(bookId, chapterId, 'child', {
      passed: true, checkedAt: new Date().toISOString(), userExplanation: '复述', feedback: '通过',
    });
    await store.saveQuizAttempt(attempt());
    const now = new Date();
    const summary = store.reviewEngine.getDueSummary({ dailyCap: 1, now });
    expect(summary).toMatchObject({ totalCards: 3, totalDue: 1, completedToday: 0, deferredCount: 0 });
    const seeded = store.database.prepare("SELECT last_review_at, due_at FROM review_cards WHERE card_type <> 'quiz'").all();
    expect(seeded).toHaveLength(2);
    for (const row of seeded) {
      expect(Date.parse(String(row.due_at)) - Date.parse(String(row.last_review_at))).toBe(2 * 86400000);
    }
    const id = summary.cards[0]!.id;
    const rated = store.reviewEngine.rateCard(id, 3, now);
    expect(Date.parse(rated.nextDueAt)).toBeGreaterThan(now.getTime());
    store.close();
    store = new BookStore(directory);
    expect(store.reviewEngine.getDueSummary({ bookId, now }).completedToday).toBe(1);
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    expect(store.reviewEngine.getDueSummary({ now: tomorrow }).completedToday).toBe(0);
  });

  it('旧库重开不把排期当作评分，重做错题沿用旧卡，同日再评只计一张', async () => {
    await store.updateNode(bookId, chapterId, 'root', { mastery: 'mastered' });
    await store.saveQuizAttempt(attempt());
    const legacyHash = createHash('sha256').update(['quiz', bookId, 'child', fixture().questionHash].join('\u001f')).digest('hex');
    const id = `rc_${legacyHash.slice(0, 14)}`;
    store.database.prepare("UPDATE review_cards SET id = ? WHERE card_type = 'quiz'").run(id);
    store.database.exec('ALTER TABLE review_cards DROP COLUMN last_rated_at');
    store.close();
    store = new BookStore(directory);
    const engine = store.reviewEngine;
    expect(engine.getDueSummary()).toMatchObject({ completedToday: 0, totalCards: 2 });
    await store.saveQuizAttempt(attempt());
    expect(engine.getDueSummary().cards).toMatchObject([{ id, lapses: 2 }]);
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    const next = new Date(engine.rateCard(id, 1, noon).nextDueAt);
    expect(engine.getDueSummary({ now: next })).toMatchObject({
      completedToday: 1, cards: [{ id, ratedToday: true }],
    });
    engine.rateCard(id, 3, next);
    expect(engine.getDueSummary({ now: next }).completedToday).toBe(1);
  });

  it('节点与章节删除时原子清理关联记录，保留其他章的同名节点和同题', async () => {
    await store.saveQuizAttempt(attempt());
    await store.saveQuizAttempt(attempt('root'));
    await store.saveQuizAttempt(attempt('root', otherChapterId));
    const counts = () => store.database.prepare(`SELECT
      (SELECT COUNT(*) FROM quiz_attempts) AS attempts,
      (SELECT COUNT(*) FROM review_cards) AS cards`).get();
    store.database.exec('BEGIN;');
    try {
      store.database.prepare('DELETE FROM nodes WHERE book_id = ? AND chapter_id = ? AND id = ?')
        .run(bookId, chapterId, 'child');
      expect(counts()).toEqual({ attempts: 2, cards: 2 });
    } finally {
      store.database.exec('ROLLBACK;');
    }
    expect(counts()).toEqual({ attempts: 3, cards: 3 });
    await removeChild();
    expect(counts()).toEqual({ attempts: 2, cards: 2 });
    const before = (await store.getBook(bookId))!;
    await store.updateOutline(bookId, { baseOutline: outlineSnapshot(before),
      deleteChapters: [{ id: chapterId, confirmed: true, version: await deletionVersion(deletionScope(before.chapters[0]!).snapshot) }],
      chapters: [{ id: otherChapterId, title: '第二章', summary: '' }] });
    expect(counts()).toEqual({ attempts: 1, cards: 1 });
    expect(store.reviewEngine.getDueSummary().cards.map(c => c.chapterId)).toEqual([otherChapterId]);
    expect((await store.listQuizAttempts(bookId)).map(a => a.chapterId)).toEqual([otherChapterId]);
  });

  it('旧库孤儿记录留存，排除在待复习、评分、导出、画像和历史作答之外', async () => {
    await store.saveQuizAttempt(attempt());
    const id = store.reviewEngine.getDueSummary().cards[0]!.id;
    store.reviewEngine.rateCard(id, 1);
    store.database.prepare('UPDATE review_cards SET chapter_id = ?, due_at = ?').run(otherChapterId, '2000-01-01');
    store.database.prepare('UPDATE quiz_attempts SET chapter_id = ?').run(otherChapterId);
    store.close();
    store = new BookStore(directory);

    expect(store.database.prepare('SELECT id FROM review_cards').get()).toEqual({ id });
    expect(store.database.prepare('SELECT COUNT(*) n FROM quiz_attempts').get()).toEqual({ n: 1 });
    for (const filter of [undefined, bookId]) {
      expect(store.reviewEngine.getDueSummary({ bookId: filter })).toMatchObject({
        totalDue: 0, totalCards: 0, completedToday: 0, deferredCount: 0, cards: [],
      });
      expect(store.reviewEngine.exportAnkiTsv(filter)).not.toContain('哪个选项正确');
      expect(store.reviewEngine.getCrossBookProfile(filter).activeMisconceptions).toEqual([]);
    }
    expect(() => store.reviewEngine.rateCard(id, 3)).toThrow(/找不到/);
    expect(await store.listQuizAttempts(bookId)).toEqual([]);
    expect(await store.listQuizAttempts(bookId, 'child')).toEqual([]);
  });

  it('过期节点、错章和越界选项不能写入答题或错题记录', async () => {
    await expect(store.saveQuizAttempt(attempt('child', otherChapterId))).rejects.toThrow(/找不到/);
    await expect(store.saveQuizAttempt({ ...attempt(), selectedIndex: 2 })).rejects.toThrow(/选项/);
    await expect(store.saveQuizAttempt({ ...attempt(), correctIndex: 2 })).rejects.toThrow(/选项/);
    await removeChild();
    await expect(store.saveQuizAttempt(attempt())).rejects.toThrow(/找不到/);
    expect(store.database.prepare('SELECT COUNT(*) n FROM quiz_attempts').get()).toEqual({ n: 0 });
    expect(store.database.prepare('SELECT COUNT(*) n FROM review_cards').get()).toEqual({ n: 0 });
  });

  it('Anki 把代码、比较符与富文本当作字面文本，只允许应用添加的排版标签', () => {
    store.reviewEngine.enqueueQuizMiss({
      bookId, chapterId, nodeId: 'root', concept: '<i>C++</i>', questionHash: 'code-card',
      question: 'vector<int> 与 a < b\nA & B', options: ['<b>错</b>', 'list<double>'],
      correctIndex: 1, selectedIndex: 0, explanation: 'A & B\t"x" > 0',
    });
    const text = store.reviewEngine.exportAnkiTsv(bookId);
    const line = text.split('\n').find(item => item.includes('vector'))!;
    expect(line.split('\t')).toHaveLength(3);
    const [front, back] = line.split('\t');
    expect(front).toContain('vector&lt;int&gt; 与 a &lt; b<br>A &amp; B');
    expect(front).toContain('A. &lt;b&gt;错&lt;/b&gt;');
    expect(back).toContain('<b>[&lt;i&gt;C++&lt;/i&gt;]</b>');
    expect(back).toContain('list&lt;double&gt;');
    expect(back).toContain('A &amp; B    &quot;x&quot; &gt; 0');
    expect(back).not.toContain('<b>错</b>');
  });

  it('划词可能直接包含正确答案，导出的选择题只在背面显示划词和易错提醒', async () => {
    await store.saveQuizAttempt({ ...attempt(), concept: '划词含答案乙' });
    const row = store.reviewEngine.exportAnkiTsv(bookId).split('\n').find(line => line.includes('哪个选项正确'))!;
    const [front, back] = row.split('\t');
    expect(front).not.toMatch(/划词含答案|正确要点|乙符合条件/);
    expect(back).toContain('划词含答案乙');
    expect(back).toContain('乙符合条件');
  });
});

it('混合小测逐题导出，数字、字母、选项文本和别名使用相同答案规则，保留无法判分的题', () => {
  const items = [
    { question: '数字题', answer: 0 },
    { question: '字母题', correct: 'b. 乙' },
    { question: '缺答案题' },
    { question: '下标题', answerIndex: '1' },
    { question: '选项题', answer: '甲' },
    { question: '末项题', answer: 2 },
    { question: '非法小数题', answer: 0.5 },
  ].map(item => ({ ...item, options: [' 甲 ', '乙'] }));
  for (const payload of [items, { items }]) {
    const md = stripTermMarkers(['```quiz', JSON.stringify(payload), '```'].join('\n'));
    expect(md.match(/\*\*参考答案\*\*：[A-Z]/g)).toEqual(['A', 'B', 'B', 'A', 'B'].map(c => `**参考答案**：${c}`));
    for (const item of items) expect(md).toContain(item.question);
    expect(md).toContain('> - A. 甲');
  }
});

it('题卡恢复历史作答与导出使用同一答案，答前不显示解析', () => {
  const question = '哪个选项正确？';
  const options = ['甲', '乙'];
  const hash = hashQuizQuestion(question, options);
  for (const answer of [1, '1', 'B', 'b、乙', '乙', '2']) {
    const rawJson = JSON.stringify({ question, options, answer, explanation: '逐步推导' });
    const render = (savedAnswers?: Record<string, number>) => renderToStaticMarkup(createElement(QuizCard, {
      rawJson, quizContext: { bookId: 'book_test', chapterId: 'c', nodeId: 'n', savedAnswers },
    }));
    expect(render()).not.toContain('逐步推导');
    expect(render({ [hash]: 2 })).not.toContain('逐步推导');
    expect(render({ [hash]: 0 })).toContain('正确答案是 B');
    expect(render({ [hash]: 1 })).toContain('答对了');
    expect(stripTermMarkers(['```quiz', rawJson, '```'].join('\n'))).toContain('**参考答案**：B — 逐步推导');
  }
});
