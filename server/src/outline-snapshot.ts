import type { Book, Chapter, KnowledgeNode } from './types.js';

// 浏览器与存储层共用。正文及其检查点不属于手调目录，写入时保留库里的最新值。
export function outlineSnapshot(book: Book): string {
  return JSON.stringify([
    book.id, book.title, book.overview, book.background, book.goal,
    book.chapters.map(ch => [ch.id, ch.title, ch.summary, ch.keyConcepts, ch.sourceRefs, ch.archived]),
  ]);
}

// A model plan also depends on the learner's direction and the order of the numbered material.
export function adaptationSnapshot(book: Book): string {
  return JSON.stringify([
    outlineSnapshot(book), book.learningMode, book.focusDirective,
    (book.sources ?? []).map(source => [source.id, source.meta?.contentHash]),
  ]);
}

export interface DeleteConfirmation {
  confirmed: true;
  version: string;
}

function subtree(chapter: Chapter, nodeId: string): KnowledgeNode[] {
  const nodes: KnowledgeNode[] = [];
  const seen = new Set<string>();
  const pending = [nodeId];
  while (pending.length) {
    const id = pending.pop()!;
    const node = Object.hasOwn(chapter.nodes, id) ? chapter.nodes[id] : undefined;
    if (!node) throw new Error('找不到对应的知识节点，请刷新后重试。');
    if (chapter.rootNodeId === id || node.parentId === null) {
      throw new Error('章节主讲根节点不能删除，如需重写请点击重新生成本章。');
    }
    if (seen.has(id) || node.childrenIds.some(child => chapter.nodes[child]?.parentId !== id)) {
      throw new Error('分支结构异常，无法确认删除范围。');
    }
    seen.add(id);
    nodes.push(node);
    pending.push(...node.childrenIds);
  }
  return nodes;
}

// 确认提示与实际删除必须遍历同一范围。只传摘要，不把整章正文回传给服务端。
export function deletionScope(chapter: Chapter, nodeId?: string) {
  const nodes = nodeId === undefined
    ? Object.keys(chapter.nodes).sort().map(id => chapter.nodes[id]!)
    : subtree(chapter, nodeId);
  const snapshot = JSON.stringify([
    chapter.id, chapter.title, nodeId,
    nodeId === undefined ? [chapter.rootNodeId,
      chapter.rootNodeId && chapter.nodes[chapter.rootNodeId]?.generationToken ? 'generating' : chapter.status,
      chapter.outline] : undefined,
    nodes.map(n => [
      n.id, n.parentId, n.childrenIds, n.kind, n.branchStyle, n.outlinePartId, n.title,
      n.question, n.anchor, n.mastery, n.feynman, n.citations, n.generationToken ? 'streaming' : n.status,
      // 同一次生成的浏览器增量和落盘进度可能不同。重试、完成及失败都会使确认失效。
      n.generationToken ?? n.content, n.version, n.versionCount,
      n.turns?.map(t => [t.id,t.question,t.version,t.versionCount,t.status === 'streaming' ? n.generationToken : t.content]),
    ]),
  ]);
  return { nodes, snapshot };
}

export async function deletionVersion(snapshot: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function verifiedDeletion(
  chapter: Chapter, confirmation: DeleteConfirmation | undefined, nodeId?: string,
): Promise<KnowledgeNode[]> {
  const { nodes, snapshot } = deletionScope(chapter, nodeId);
  if (confirmation?.confirmed !== true || confirmation.version !== await deletionVersion(snapshot)) {
    const title = nodeId === undefined ? chapter.title : nodes[0]!.title;
    throw new Error(`「${title}」内容已变化或未经确认，请刷新后重新确认删除。`);
  }
  return nodes;
}
