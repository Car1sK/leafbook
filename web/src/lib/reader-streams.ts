import { useLayoutEffect, useRef, useState } from 'react';
import type { Book, KnowledgeNode, StreamSseEvent } from '../types';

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

  async run(send: (channel: StreamChannel) => Promise<void>, receive: StreamChannel['onEvent'], nodeId?: string): Promise<Result> {
    const ctrl = new AbortController();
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
