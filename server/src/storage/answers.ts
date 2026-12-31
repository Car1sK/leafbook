import type { DatabaseSync } from 'node:sqlite';
import { MissingItemError, uiText } from '../languages.js';
import { studyText, type StudyLanguages } from '../shared/language.js';
import type { KnowledgeNode, DiscussionTurn } from '../types.js';

export type Answer = KnowledgeNode | DiscussionTurn;
export interface VersionChange {
  version: number;
  from: number;
  turnId?: string;
}

export function getAnswer(node: KnowledgeNode, turnId?: string): Answer {
  if (!turnId) return node;
  const turn = node.turns?.find((t) => t.id === turnId);
  if (!turn) throw new MissingItemError('找不到这轮追问，请刷新后再试。', 'Follow-up not found. Refresh and try again.');
  return turn;
}

const fields = ['content', 'status', 'citations', 'errorMessage', 'modelUsed', 'providerUsed', 'usage', 'quality', 'generationLanguages', 'reviewFocus'] as const;
function snapshot(answer: Answer) {
  return Object.fromEntries(fields.filter((k) => answer[k] !== undefined).map((k) => [k, answer[k]]));
}

// The live answer stays on its owner. Older answers are only loaded on demand or for a backup.
// Called inside the same transaction that changes the active answer.
function saveCurrent(db: DatabaseSync, bookId: string, chapterId: string, node: KnowledgeNode, turnId?: string) {
  const current = getAnswer(node, turnId);
  if (current.status === 'streaming' || !current.content.trim()) throw new Error(uiText('当前回答尚未保存。', 'The current answer has not been saved yet.'));
  db.prepare(
    'INSERT INTO answer_versions(book_id, chapter_id, node_id, turn_id, number, answer_json) VALUES (?,?,?,?,?,?)',
  ).run(bookId, chapterId, node.id, turnId ?? '', current.version ?? 1, JSON.stringify(snapshot(current)));
  return current;
}

export function archiveAnswer(
  db: DatabaseSync,
  bookId: string,
  chapterId: string,
  node: KnowledgeNode,
  turnId?: string,
) {
  const current = saveCurrent(db, bookId, chapterId, node, turnId);
  current.versionCount = (current.versionCount ?? 1) + 1;
  current.version = current.versionCount;
}

export function switchAnswer(
  db: DatabaseSync,
  bookId: string,
  chapterId: string,
  node: KnowledgeNode,
  change: VersionChange,
) {
  const { turnId, version, from } = change;
  const current = getAnswer(node, turnId);
  const total = current.versionCount ?? 1;
  if (from !== (current.version ?? 1)) throw new Error(uiText('当前回答已变化，请刷新后再切换版本。', 'The current answer has changed. Refresh before switching versions.'));
  if (!Number.isInteger(version) || version < 1 || version > total) throw new MissingItemError('找不到要查看的版本。', 'The requested answer version was not found.');
  if (from === version) return;
  const stored = db
    .prepare(
      `DELETE FROM answer_versions
    WHERE book_id=? AND chapter_id=? AND node_id=? AND turn_id=? AND number=? RETURNING answer_json`,
    )
    .get(bookId, chapterId, node.id, turnId ?? '', version);
  if (!stored) throw new MissingItemError('找不到已保存的版本。', 'The saved answer version was not found.');
  saveCurrent(db, bookId, chapterId, node, turnId);
  const payload = JSON.parse(String(stored.answer_json));
  for (const key of fields) Reflect.deleteProperty(current, key);
  Object.assign(current, payload, { version, versionCount: total, updatedAt: new Date().toISOString() });
}

// These exact messages are also safe to keep in a shared backup.
export const interruptedMessages = {
  chapter: [
    '上次生成未完成（服务已重启），可点击重试继续。',
    'Generation stopped when the service restarted. Select Retry to continue.',
  ],
  node: [
    '上次生成未完成（服务已重启），已保留已生成的片段，可点击重试。',
    'Generation stopped when the service restarted. The partial text was saved. You can try again.',
  ],
  turn: [
    '上次追问中断，已保留收到的内容，可以重试。',
    'The follow-up was interrupted. The partial answer was saved. You can try again.',
  ],
} as const;

export function recoverTurns(turns?: DiscussionTurn[], study?: StudyLanguages) {
  let changed = false;
  for (const t of turns ?? []) {
    if (t.status !== 'streaming') continue;
    t.status = 'error';
    t.errorMessage = studyText(study, ...interruptedMessages.turn);
    changed = true;
  }
  return changed;
}
