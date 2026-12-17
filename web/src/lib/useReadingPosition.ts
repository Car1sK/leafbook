import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { KnowledgeNode } from '../types';

// One set of locations per open book. A hidden reader has no layout and reports zero.
export function useLeafPosition(chapterId: string | undefined, leafId: string | undefined, hidden: boolean) {
  const positions = useRef(new Map<string, number>());
  return useCallback((el: HTMLDivElement | null) => {
    if (!el || !chapterId || !leafId || hidden) return;
    const key = JSON.stringify([chapterId, leafId]);
    el.scrollTop = positions.current.get(key) ?? 0;
    // A ref detaches while the previous body still has its own layout, including
    // a last scroll that the browser has not delivered to its listeners yet.
    return () => {
      if (el.clientHeight) positions.current.set(key, el.scrollTop);
    };
  }, [chapterId, leafId, hidden]);
}

type Destination = { nodeId: string; align: 'resume' | 'start' | 'end' };
type ChapterPosition = { last?: string; offsets: Map<string, number> };

// Mainline nodes share one scrolling article. Measure the reader's position relative
// to the current section so a change in a previous section doesn't shift the target.
export function useTrunkPosition(
  chapterId: string | undefined,
  chain: KnowledgeNode[],
  hidden: boolean,
  onActive: (id: string) => void,
) {
  const reader = useRef<HTMLDivElement>(null);
  const sections = useRef(new Map<string, HTMLElement>());
  const chapters = useRef(new Map<string, ChapterPosition>());
  const [destination, navigate] = useState<Destination>();
  const applied = useRef<Destination>(undefined);
  const recordedTop = useRef<number>(undefined);

  const lastRead = useCallback((id: string) => chapters.current.get(id)?.last, []);

  function remember() {
    const el = reader.current;
    if (hidden || !chapterId || !el || !chain.length || el.scrollTop === recordedTop.current || !el.clientHeight) return;
    const viewTop = el.getBoundingClientRect().top;
    const eye = viewTop + Math.min(220, el.clientHeight * 0.28);
    const maxScroll = el.scrollHeight - el.clientHeight;
    let current = chain[0]!.id;
    if (maxScroll > 20 && maxScroll - el.scrollTop <= 24) {
      current = chain.at(-1)!.id;
    } else {
      for (const node of chain) {
        const section = sections.current.get(node.id);
        if (!section) continue;
        if (section.getBoundingClientRect().top > eye) break;
        current = node.id;
      }
    }
    const section = sections.current.get(current);
    if (!section) return;
    const position = chapters.current.get(chapterId);
    if (!position) return;
    recordedTop.current = el.scrollTop;
    position.offsets.set(current, viewTop - section.getBoundingClientRect().top);
    position.last = current;
    onActive(current);
  }

  const firstId = chain[0]?.id;
  useLayoutEffect(() => {
    const el = reader.current;
    if (!el || !chapterId || hidden) return;
    let position = chapters.current.get(chapterId);
    if (!position) {
      position = { offsets: new Map() };
      chapters.current.set(chapterId, position);
    }
    const target = destination !== applied.current ? destination : undefined;
    applied.current = destination;
    const id = target?.nodeId ?? position.last;
    const section = id && sections.current.get(id);
    if (!section) {
      if (!target) el.scrollTop = 0;
      recordedTop.current = undefined;
      return;
    }
    const box = section.getBoundingClientRect();
    const viewTop = el.getBoundingClientRect().top;
    const offset = target?.align === 'end' ? box.height - el.clientHeight
      : target?.align === 'start' ? 0 : position.offsets.get(id) ?? 0;
    if (id === firstId && target?.align !== 'end' && (target?.align === 'start' || !position.offsets.has(id))) {
      el.scrollTop = 0;
    } else {
      el.scrollTop += box.top - viewTop + offset;
    }
    // Ignore only the native scroll event for this change. A user can scroll again immediately.
    recordedTop.current = el.scrollTop;
    position.last = id;
    position.offsets.set(id, viewTop - section.getBoundingClientRect().top);
    onActive(id);
  }, [chapterId, firstId, hidden, destination, onActive]);

  return { reader, sections, remember, lastRead, navigate };
}
