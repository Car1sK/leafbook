import { randomUUID } from 'node:crypto';
import { uiText } from '../languages.js';
import { stableCardId } from './review-engine.js';
import type { DatabaseSync } from 'node:sqlite';
import type { Book, QuizAttempt } from '../types.js';
import { BackupTooLarge, MAX_BACKUP_BYTES, parseBookBackup, type BookBackup, type LearningHistory } from './backup-schema.js';

// 大书先查正文的字节数下界，避免在已超限时把几百份全文都加载到内存。
export function checkBackupSize(db: DatabaseSync, bookId: string): void {
  const row = db.prepare(`SELECT
    coalesce((SELECT sum(octet_length(content)) FROM sources WHERE book_id = ?), 0) +
    coalesce((SELECT sum(octet_length(content)+coalesce(octet_length(turns_json),0)) FROM nodes WHERE book_id = ?), 0) +
    coalesce((SELECT sum(octet_length(answer_json)) FROM answer_versions WHERE book_id = ?),0) AS bytes`).get(bookId, bookId, bookId);
  if (Number(row?.bytes) > MAX_BACKUP_BYTES) throw new BackupTooLarge();
}

export function readBackup(db: DatabaseSync, book: Book, maxChapters: number): BookBackup {
  // 不走有条数限制的答题列表或只含到期卡片的今日队列。
  const quizAttempts = db.prepare(`SELECT id, book_id AS bookId, chapter_id AS chapterId, node_id AS nodeId,
      question_hash AS questionHash, question_text AS questionText, selected_index AS selectedIndex,
      correct_index AS correctIndex, is_correct AS isCorrect, created_at AS createdAt, review_skipped AS reviewSkipped
    FROM quiz_attempts AS qa WHERE book_id = ? AND EXISTS (
      SELECT 1 FROM nodes n WHERE n.book_id=qa.book_id AND n.chapter_id=qa.chapter_id AND n.id=qa.node_id
    ) ORDER BY rowid`).all(book.id)
    .map(({ reviewSkipped, ...row }) => ({
      ...row, isCorrect: Boolean(row.isCorrect), ...(reviewSkipped ? { reviewSkipped: true } : {}),
    }));
  const reviewCards = db.prepare(`SELECT id, book_id AS bookId, chapter_id AS chapterId, node_id AS nodeId,
      concept, card_type AS cardType, prompt_json AS prompt, misconception, due_at AS dueAt,
      stability, difficulty, elapsed_days AS elapsedDays, scheduled_days AS scheduledDays, reps, lapses,
      state, learning_steps AS learningSteps, last_review_at AS lastReviewAt,
      last_rated_at AS lastRatedAt, created_at AS createdAt, updated_at AS updatedAt
    FROM review_cards AS rc WHERE book_id = ? AND EXISTS (
      SELECT 1 FROM nodes n WHERE n.book_id=rc.book_id AND n.chapter_id=rc.chapter_id AND n.id=rc.node_id
    ) ORDER BY rowid`).all(book.id)
    .map(row => ({ ...row, prompt: JSON.parse(String(row.prompt)) as unknown }));
  const answerVersions = db.prepare(`SELECT chapter_id AS chapterId,node_id AS nodeId,turn_id,number,answer_json
    FROM answer_versions WHERE book_id=? ORDER BY chapter_id,node_id,turn_id,number`).all(book.id)
    .map(({turn_id,answer_json,...row})=>({...row,...(turn_id?{turnId:turn_id}:{}),answer:JSON.parse(String(answer_json))}));
  return prepareBackup({ ...book, backupVersion: 1, quizAttempts, reviewCards,
    ...(answerVersions.length?{answerVersions}:{}) }, maxChapters);
}

export function prepareBackup(raw: unknown, maxChapters: number, newId?: string): BookBackup {
  const data = parseBookBackup(raw, maxChapters);
  const chapters = new Map(data.chapters.map(ch => [ch.id, ch]));
  const ids = new Set<string>();
  const misses = new Map<string, QuizAttempt>();
  const legacy = new Map<string, string>();
  function checkLink(row: Pick<QuizAttempt, 'id' | 'bookId' | 'chapterId' | 'nodeId'>) {
    const chapter = chapters.get(row.chapterId);
    if (row.bookId !== data.id || !chapter || !Object.hasOwn(chapter.nodes, row.nodeId) || ids.has(row.id)) {
      throw new Error(uiText('答题或复习记录重复，或与备份的书本、章节、节点不匹配。', 'An answer or review record is duplicated or does not match the book, chapter, or node in the backup.'));
    }
    ids.add(row.id);
  }
  for (const attempt of data.quizAttempts) {
    checkLink(attempt);
    if (attempt.isCorrect !== (attempt.selectedIndex === attempt.correctIndex)) {
      throw new Error(uiText('答题记录的正误不一致。', 'A recorded quiz result does not match the selected answer.'));
    }
    if (attempt.reviewSkipped && attempt.isCorrect) throw new Error(uiText('只有错题可以标记为跳过长期复习。', 'Only incorrect answers can be marked to skip long-term review.'));
    // 同一题可跨档多次作答，卡片只与最近一次参与长期计划的错答匹配。
    if (!attempt.isCorrect && !attempt.reviewSkipped) {
      const id = stableCardId(['quiz', data.id, attempt.chapterId, attempt.nodeId, attempt.questionHash]);
      misses.set(id, attempt);
      legacy.set(stableCardId(['quiz', data.id, attempt.nodeId, attempt.questionHash]), id);
    }
  }
  for (const card of data.reviewCards) {
    checkLink(card);
    const { cardType, chapterId, nodeId, prompt } = card;
    let parts: string[];
    if (cardType === 'quiz') {
      const key = legacy.get(card.id) ?? card.id;
      const miss = misses.get(key);
      if (!miss || miss.chapterId !== chapterId || miss.nodeId !== nodeId || !prompt.options ||
          miss.questionText !== prompt.question || miss.correctIndex !== prompt.correctIndex ||
          miss.correctIndex >= prompt.options.length || miss.selectedIndex >= prompt.options.length) {
        throw new Error(uiText('复习卡与对应的错题记录不匹配。', 'A review card does not match the recorded mistake.'));
      }
      misses.delete(key);
      parts = [chapterId, nodeId, miss.questionHash];
    } else {
      parts = [chapterId, nodeId];
      if (card.id !== stableCardId([cardType, data.id, ...parts])) throw new Error(uiText('复习卡编号与所属节点不匹配。', 'A review card ID does not match its node.'));
    }
    if (newId) {
      card.id = stableCardId([cardType, newId, ...parts]);
      card.bookId = newId;
    }
  }
  if (misses.size) throw new Error(uiText('备份缺少与错题对应的复习卡。', 'The backup is missing a review card for an incorrect answer.'));
  if (newId) {
    data.id = newId;
    for (const row of data.quizAttempts) {
      row.bookId = newId;
      row.id = 'qa_' + randomUUID().replace(/-/g, '').slice(0, 12);
    }
  }
  return data;
}

// 由 BookStore 在写入书本和全文索引的事务内调用。重放答题会改变排期和掌握度。
export function insertHistory(db: DatabaseSync, bookId: string, history: LearningHistory): void {
  const saveVersion = db.prepare('INSERT INTO answer_versions(book_id,chapter_id,node_id,turn_id,number,answer_json) VALUES(?,?,?,?,?,?)');
  for (const v of history.answerVersions ?? []) {
    saveVersion.run(bookId,v.chapterId,v.nodeId,v.turnId ?? '',v.number,JSON.stringify(v.answer));
  }
  const saveQuiz = db.prepare(`INSERT INTO quiz_attempts
    (id, book_id, chapter_id, node_id, question_hash, question_text, selected_index, correct_index, is_correct, created_at, review_skipped)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const q of history.quizAttempts) {
    saveQuiz.run(q.id, q.bookId, q.chapterId, q.nodeId, q.questionHash, q.questionText,
      q.selectedIndex, q.correctIndex, Number(q.isCorrect), q.createdAt, q.reviewSkipped ? 1 : 0);
  }
  const saveCard = db.prepare(`INSERT INTO review_cards
    (id, book_id, chapter_id, node_id, concept, card_type, prompt_json, misconception, due_at, stability, difficulty,
     elapsed_days, scheduled_days, reps, lapses, state, learning_steps, last_review_at, created_at, updated_at, last_rated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const c of history.reviewCards) {
    saveCard.run(c.id, c.bookId, c.chapterId, c.nodeId, c.concept, c.cardType, JSON.stringify(c.prompt), c.misconception,
      c.dueAt, c.stability, c.difficulty, c.elapsedDays, c.scheduledDays, c.reps, c.lapses, c.state, c.learningSteps,
      c.lastReviewAt, c.createdAt, c.updatedAt, c.lastRatedAt);
  }
}
