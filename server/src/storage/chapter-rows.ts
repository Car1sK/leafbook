import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { uiText } from '../languages.js';
import { getNodeRole } from '../ai/prompts.js';
import type { Chapter, KnowledgeNode } from '../types.js';
import { buildFtsIndexText } from './sqlite-db.js';

type SearchableNode = Pick<KnowledgeNode, 'id' | 'title' | 'question' | 'content' | 'turns'>;

export function syncNodeFts(db: DatabaseSync, bookId: string, chapterId: string, node: SearchableNode, existing = true): void {
  if (existing) {
    db.prepare('DELETE FROM nodes_fts WHERE book_id = ? AND chapter_id = ? AND node_id = ?').run(bookId, chapterId, node.id);
  }
  const body = [node.content, ...(node.turns ?? []).flatMap(t => [t.question, t.content])].join('\n');
  db.prepare('INSERT INTO nodes_fts (node_id, book_id, chapter_id, title, question, content) VALUES (?, ?, ?, ?, ?, ?)')
    .run(node.id, bookId, chapterId, buildFtsIndexText(node.title), buildFtsIndexText(node.question ?? ''), buildFtsIndexText(body));
}

// 首次写入、重排和续写共用同一份列映射。调用方持有事务，范围以传入的章节为准。
export function writeChapterChanges(db: DatabaseSync, bookId: string, before: Chapter[], after: Chapter[]): void {
  const old = new Map(before.map(c => [c.id, c]));
  const ids = new Set(after.map(c => c.id));
  if (ids.size !== after.length) throw new Error(uiText('目录中不能重复使用同一章节。', 'A chapter can appear only once in the outline.'));
  for (const id of old.keys()) {
    if (ids.has(id)) continue;
    db.prepare('DELETE FROM nodes_fts WHERE book_id = ? AND chapter_id = ?').run(bookId, id);
    db.prepare('DELETE FROM chapters WHERE book_id = ? AND id = ?').run(bookId, id);
  }

  const saveChapter = db.prepare(`INSERT INTO chapters
    (id, book_id, idx, title, summary, key_concepts_json, status, archived, error_message, root_node_id, outline_json, source_refs_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(book_id, id) DO UPDATE SET idx=excluded.idx, title=excluded.title, summary=excluded.summary,
      key_concepts_json=excluded.key_concepts_json, status=excluded.status, archived=excluded.archived,
      error_message=excluded.error_message, root_node_id=excluded.root_node_id, outline_json=excluded.outline_json,
      source_refs_json=excluded.source_refs_json, updated_at=excluded.updated_at`);
  const saveNode = db.prepare(`INSERT INTO nodes
    (id, book_id, chapter_id, parent_id, children_ids_json, kind, role, branch_style, outline_part_id, title,
     anchor_json, question, content, status, mastery, feynman_json, citations_json, error_message, generation_token,
     model_used, provider_used, usage_json, created_at, updated_at, turns_json, answer_number, answer_count, quality_json, generation_languages_json, review_focus_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(book_id, chapter_id, id) DO UPDATE SET
      parent_id=excluded.parent_id, children_ids_json=excluded.children_ids_json, kind=excluded.kind, role=excluded.role,
      branch_style=excluded.branch_style, outline_part_id=excluded.outline_part_id, title=excluded.title,
      anchor_json=excluded.anchor_json, question=excluded.question, content=excluded.content, status=excluded.status,
      mastery=excluded.mastery, feynman_json=excluded.feynman_json, citations_json=excluded.citations_json,
      error_message=excluded.error_message, generation_token=excluded.generation_token, model_used=excluded.model_used,
      provider_used=excluded.provider_used, usage_json=excluded.usage_json, turns_json=excluded.turns_json, answer_number=excluded.answer_number,
      answer_count=excluded.answer_count, quality_json=excluded.quality_json, generation_languages_json=excluded.generation_languages_json, review_focus_json=excluded.review_focus_json, created_at=excluded.created_at, updated_at=excluded.updated_at`);

  for (const chapter of after) {
    const prev = old.get(chapter.id);
    if (prev && isDeepStrictEqual(prev, chapter)) continue;
    saveChapter.run(chapter.id, bookId, chapter.index, chapter.title, chapter.summary, JSON.stringify(chapter.keyConcepts ?? []),
      chapter.status, chapter.archived ? 1 : 0, chapter.errorMessage ?? null, chapter.rootNodeId ?? null,
      jsonField(chapter.outline), jsonField(chapter.sourceRefs), chapter.updatedAt);

    for (const nid of Object.keys(prev?.nodes ?? {})) {
      if (Object.hasOwn(chapter.nodes, nid)) continue;
      db.prepare('DELETE FROM nodes_fts WHERE book_id = ? AND chapter_id = ? AND node_id = ?').run(bookId, chapter.id, nid);
      db.prepare('DELETE FROM nodes WHERE book_id = ? AND chapter_id = ? AND id = ?').run(bookId, chapter.id, nid);
    }
    for (const [id, node] of Object.entries(chapter.nodes)) {
      if (id !== node.id) throw new Error(uiText('节点编号与目录记录不一致。', 'The node ID does not match the outline.'));
      const prior = prev?.nodes[id];
      if (prior && isDeepStrictEqual(prior, node)) continue;
      saveNode.run(node.id, bookId, chapter.id, node.parentId ?? null, JSON.stringify(node.childrenIds ?? []),
        node.kind, getNodeRole(node), node.branchStyle ?? null, node.outlinePartId ?? null, node.title, jsonField(node.anchor),
        node.question ?? null, node.content ?? '', node.status, node.mastery ?? null, jsonField(node.feynman),
        jsonField(node.citations), node.errorMessage ?? null, node.generationToken ?? null, node.modelUsed ?? null,
        node.providerUsed ?? null, jsonField(node.usage), node.createdAt, node.updatedAt,
        jsonField(node.turns), node.version ?? 1, node.versionCount ?? 1, jsonField(node.quality), jsonField(node.generationLanguages), jsonField(node.reviewFocus));
      // Checkpoints persist text without indexing. Even identical final text must become searchable.
      if (!prior || prior.status === 'streaming' || prior.title !== node.title ||
          prior.question !== node.question || prior.content !== node.content || !isDeepStrictEqual(prior.turns, node.turns)) {
        syncNodeFts(db, bookId, chapter.id, node, Boolean(prior));
      }
    }
  }
}

function jsonField(value: unknown): SQLInputValue {
  return value == null ? null : JSON.stringify(value);
}
