import { useLayoutEffect, useRef, useState } from 'react';
import type { Book, Chapter, KnowledgeNode, StreamSseEvent } from '../types';
import { groupedExercises } from './tree';

type Draft = { text: string; pending?: symbol };
const emptyDraft: Draft = { text: '' };
export type AcceptQuestion = () => boolean;

// Keep drafts local to the open book. A late start may clear only the exact
// revision submitted, and may navigate only while its composer is still active.
export function useQuestionDraft(scope: string) {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const latest = useRef(drafts);
  const active = useRef<string | null>(null);
  useLayoutEffect(() => {
    active.current = scope;
    return () => { active.current = null; };
  }, [scope]);

  function update(draft: Draft) {
    const next = new Map(latest.current);
    if (draft.text || draft.pending) next.set(scope, draft);
    else next.delete(scope);
    latest.current = next;
    setDrafts(next);
  }

  async function submit(send: (accept: AcceptQuestion) => Promise<void>) {
    const draft = latest.current.get(scope) ?? emptyDraft;
    if (draft.pending) return;
    const sent = { ...draft, pending: Symbol() };
    update(sent);
    try {
      await send(() => {
        const current = latest.current.get(scope);
        if (current?.pending !== sent.pending) return false;
        update(current === sent ? emptyDraft : { text: current.text });
        return current === sent && active.current === scope;
      });
    } finally {
      const current = latest.current.get(scope);
      if (current?.pending === sent.pending) update({ text: current.text });
    }
  }

  const draft = drafts.get(scope) ?? emptyDraft;
  return {
    text: draft.text, pending: !!draft.pending, submit,
    edit: (text: string) => update({ text, pending: latest.current.get(scope)?.pending }),
  };
}

export type StreamChannel = { signal: AbortSignal; onEvent: (event: StreamSseEvent) => void };
type Result = 'finished' | 'cancelled' | 'discarded';

export type TextDelta = { chapterId: string; turnId?: string; text: string };

// One frame may carry multiple answers. Copy only the chapters receiving text.
export function appendFrame(book: Book, batch: ReadonlyMap<string, TextDelta>): Book {
  const pending = new Map<string, typeof book.chapters[number]['nodes']>();
  for (const [id, delta] of batch) {
    const nodes = pending.get(delta.chapterId) ?? book.chapters.find(ch => ch.id === delta.chapterId)?.nodes;
    const node = nodes?.[id];
    if (!node || !nodes) continue;
    const copy = pending.get(delta.chapterId) ?? { ...nodes };
    copy[id] = delta.turnId
      ? { ...node, turns: node.turns?.map(turn => turn.id === delta.turnId
        ? { ...turn, content: turn.content + delta.text } : turn) }
      : { ...node, content: node.content + delta.text };
    pending.set(delta.chapterId, copy);
  }
  if (!pending.size) return book;
  return { ...book, chapters: book.chapters.map(ch => {
    const nodes = pending.get(ch.id);
    return nodes ? { ...ch, nodes } : ch;
  }) };
}

// One instance per open book, including the interval before a new node receives its ID.
export class ReaderStreams {
  readonly #pending = new Set<AbortController>();
  readonly #owners = new Map<string, AbortController>();
  constructor(private readonly changed?: (ids: Set<string>) => void) {}

  get live() { return new Set(this.#owners.keys()); }

  stop(nodeId: string) {
    this.#owners.get(nodeId)?.abort();
  }

  dispose() {
    for (const request of this.#pending) request.abort();
    this.#pending.clear();
    this.#owners.clear();
  }

  async run(send: (channel: StreamChannel) => Promise<void>, receive: StreamChannel['onEvent'], nodeId?: string,
    ctrl = new AbortController()): Promise<Result> {
    this.#pending.add(ctrl);
    const claim = (id: string) => {
      const old = this.#owners.get(id);
      if (old === ctrl) return;
      if (old) {
        this.#pending.delete(old);
        old.abort();
      }
      if (nodeId && this.#owners.get(nodeId) === ctrl) this.#owners.delete(nodeId);
      nodeId = id;
      this.#owners.set(id, ctrl);
      this.changed?.(this.live);
    };
    if (nodeId) claim(nodeId);
    try {
      await send({
        signal: ctrl.signal,
        onEvent: event => {
          if (ctrl.signal.aborted) return;
          if (event.type === 'started') claim(event.nodeId);
          receive(event);
        },
      });
      if (!this.#pending.has(ctrl)) return 'discarded';
      return ctrl.signal.aborted ? 'cancelled' : 'finished';
    } catch (error) {
      if (!this.#pending.has(ctrl)) return 'discarded';
      if (ctrl.signal.aborted) return 'cancelled';
      throw error;
    } finally {
      this.#pending.delete(ctrl);
      if (nodeId && this.#owners.get(nodeId) === ctrl) {
        this.#owners.delete(nodeId);
        this.changed?.(this.live);
      }
    }
  }
}

// Both a new stream and a snapshot that predates it must attach the node to the
// same route. The caller owns the new nodes object, never the old chapter's nodes.
export function connectTrunkOrLeaf(ch: Chapter, nodes: Chapter['nodes'], node: KnowledgeNode): Chapter {
  const splicedChildIds = new Set(node.childrenIds ?? []);
  // If server spliced a later planned part under this newly generated node (out-of-order back-fill),
  // mirror the exact atomic reparenting in frontend state immediately (even if stream later aborts).
  for (const splicedId of splicedChildIds) {
    const splicedChild = nodes[splicedId];
    if (splicedChild && splicedChild.parentId !== node.id) {
      nodes[splicedId] = { ...splicedChild, parentId: node.id };
    }
  }
  if (node.parentId && nodes[node.parentId]) {
    const parent = nodes[node.parentId]!;
    const cleanedParentChildren =
      splicedChildIds.size > 0
        ? parent.childrenIds.filter((cid) => !splicedChildIds.has(cid))
        : parent.childrenIds;
    const nextChildIds = cleanedParentChildren.includes(node.id)
      ? cleanedParentChildren
      : node.outlinePartId
        ? [node.id, ...cleanedParentChildren]
        : [...cleanedParentChildren, node.id];
    nodes[node.parentId] = {
      ...parent,
      childrenIds: nextChildIds,
    };
  }
  const nextOutline =
    node.outlinePartId && ch.outline
      ? {
          ...ch.outline,
          parts: ch.outline.parts.map((p) =>
            p.id === node.outlinePartId ? { ...p, nodeId: node.id } : p,
          ),
        }
      : ch.outline;
  return {
    ...ch,
    ...(nextOutline ? { outline: nextOutline } : {}),
    ...(node.parentId === null ? { rootNodeId: node.id, status: 'generating' as const, errorMessage: undefined } : {}),
    nodes,
  };
}

// Each request can carry an older view of the chain. A late "started"
// must not undo the insertion of a sibling that arrived first.
export function orderExerciseParts(chapter: Chapter): Chapter {
  if (!groupedExercises(chapter) || !chapter.rootNodeId) return chapter;
  const nodes = { ...chapter.nodes };
  const byPart = new Map(Object.values(nodes).filter(n => n.outlinePartId).map(n=>[n.outlinePartId,n.id]));
  const outline = chapter.outline!;
  const parts = outline.parts.map(part => {
    const id = byPart.get(part.id);
    return id && id !== part.nodeId ? { ...part, nodeId:id } : part;
  });
  const ids = parts.flatMap(p=>p.nodeId && nodes[p.nodeId] ? [p.nodeId] : []);
  if (ids[0] !== chapter.rootNodeId) return chapter;
  const planned = new Set(ids);
  ids.forEach((id,i)=>{
    const node = nodes[id]!;
    const parentId = ids[i-1] ?? null;
    const childrenIds = node.childrenIds.filter(child=>!planned.has(child));
    if (ids[i+1]) childrenIds.unshift(ids[i+1]!);
    if (node.parentId !== parentId || node.childrenIds.length !== childrenIds.length ||
        childrenIds.some((child,j)=>child !== node.childrenIds[j])) {
      nodes[id] = { ...node, parentId, childrenIds };
    }
  });
  return {...chapter, nodes, outline:{...outline,parts}};
}

export function preserveStreams(incoming: Book, current: Book, live: ReadonlySet<string>): Book {
  if (!live.size) return incoming;
  const local = new Map(current.chapters.map(ch => [ch.id, ch]));
  return { ...incoming, chapters: incoming.chapters.map(ch => {
    const previous = local.get(ch.id);
    if (!previous) return ch;
    let result = ch;
    for (const id of live) {
      const active = previous.nodes[id];
      if (!active) continue;
      const nodes = result === ch ? { ...ch.nodes } : result.nodes;
      const exists = Boolean(nodes[id]);
      nodes[id] = active;
      if (active.parentId === null && !result.outline && previous.outline) {
        result = { ...result, outline: previous.outline };
      }
      result = exists ? { ...result, nodes } : connectTrunkOrLeaf(result, nodes, active);
    }
    return result === ch ? result : orderExerciseParts(result);
  }) };
}

// A response for a metadata edit may arrive after a stream advanced or a node was deleted.
// Keep all unrelated data from the live book, even on the node being edited.
export function applyNodeEdit(book: Book, chapterId: string, node: KnowledgeNode, field: 'title' | 'mastery' | 'feynman' | 'answer'): Book {
  const chapter = book.chapters.find(ch => ch.id === chapterId);
  const current = chapter?.nodes[node.id];
  if (!chapter || !current) return book;
  const latest = (timestamp: string) => node.updatedAt > timestamp ? node.updatedAt : timestamp;
  const patch = field === 'answer'
    ? {
        turns: node.turns, version: node.version, versionCount: node.versionCount,
        content: node.content, status: node.status, errorMessage: node.errorMessage,
        citations: node.citations, modelUsed: node.modelUsed, providerUsed: node.providerUsed, usage: node.usage, quality: node.quality,
      }
    : field === 'feynman'
    ? { mastery: node.mastery, feynman: node.feynman }
    : { [field]: node[field] };
  const updated = { ...current, ...patch, updatedAt: latest(current.updatedAt) };
  return {
    ...book, updatedAt: latest(book.updatedAt),
    chapters: book.chapters.map(ch => ch.id !== chapterId ? ch : {
      ...ch, ...(field === 'answer' && node.parentId === null ? {
        status: node.status === 'error' ? 'error' as const : 'ready' as const, errorMessage: node.errorMessage,
      } : {}),
      updatedAt: latest(ch.updatedAt), nodes: { ...ch.nodes, [node.id]: updated },
    }),
  };
}
