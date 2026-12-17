import { useEffect, useRef } from 'react';

interface StackEntry {
  id: number;
  priority: number;
  handler: () => void;
}

const stack: StackEntry[] = [];
let nextId = 1;
let listenerAttached = false;

function onGlobalKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || stack.length === 0) return;
  // Pick the highest-priority entry; break ties by most-recently mounted (LIFO)
  let top = stack[0]!;
  for (let i = 1; i < stack.length; i += 1) {
    const cur = stack[i]!;
    if (cur.priority >= top.priority) {
      top = cur;
    }
  }
  e.preventDefault();
  top.handler();
}

function ensureListener() {
  if (listenerAttached || typeof window === 'undefined') return;
  window.addEventListener('keydown', onGlobalKeyDown);
  listenerAttached = true;
}

/**
 * Registers a layered Escape handler so pressing Escape closes ONLY the top-most
 * active overlay (e.g. AskPopover / Modal / Drawer) without closing panels underneath.
 */
export function useEscapeStack(active: boolean, onEscape: () => void, priority = 10) {
  const handlerRef = useRef(onEscape);
  handlerRef.current = onEscape;

  useEffect(() => {
    if (!active) return;
    ensureListener();
    const entry: StackEntry = {
      id: nextId++,
      priority,
      handler: () => handlerRef.current(),
    };
    stack.push(entry);
    return () => {
      const idx = stack.findIndex((item) => item.id === entry.id);
      if (idx >= 0) stack.splice(idx, 1);
    };
  }, [active, priority]);
}
