import type { DatabaseSync } from 'node:sqlite';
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
  if (!turn) throw new Error('找不到这轮追问，请刷新后再试。');
  return turn;
}

const fields = ['content', 'status', 'citations', 'errorMessage', 'modelUsed', 'providerUsed', 'usage', 'quality', 'generationLanguages'] as const;
function snapshot(answer: Answer) {
  return Object.fromEntries(fields.filter((k) => answer[k] !== undefined).map((k) => [k, answer[k]]));
}

// The live answer stays on its owner. Older answers are only loaded on demand or for a backup.
// Called inside the same transaction that changes the active answer.
function saveCurrent(db: DatabaseSync, bookId: string, chapterId: string, node: KnowledgeNode, turnId?: string) {
  const current = getAnswer(node, turnId);
  if (current.status === 'streaming' || !current.content.trim()) throw new Error('当前回答尚未保存。');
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
  if (from !== (current.version ?? 1)) throw new Error('当前回答已变化，请刷新后再切换版本。');
  if (!Number.isInteger(version) || version < 1 || version > total) throw new Error('找不到要查看的版本。');
  if (from === version) return;
  const stored = db
    .prepare(
      `DELETE FROM answer_versions
    WHERE book_id=? AND chapter_id=? AND node_id=? AND turn_id=? AND number=? RETURNING answer_json`,
    )
    .get(bookId, chapterId, node.id, turnId ?? '', version);
  if (!stored) throw new Error('找不到已保存的版本。');
  saveCurrent(db, bookId, chapterId, node, turnId);
  const payload = JSON.parse(String(stored.answer_json));
  for (const key of fields) Reflect.deleteProperty(current, key);
  Object.assign(current, payload, { version, versionCount: total, updatedAt: new Date().toISOString() });
}

export function recoverTurns(turns?: DiscussionTurn[]) {
  let changed = false;
  for (const t of turns ?? []) {
    if (t.status !== 'streaming') continue;
    t.status = 'error';
    t.errorMessage = '上次追问中断，已保留收到的内容，可以重试。';
    changed = true;
  }
  return changed;
}
