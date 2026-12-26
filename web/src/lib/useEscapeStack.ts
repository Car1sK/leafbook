import { useLayoutEffect, useRef } from 'react';

interface StackEntry {
  id: number;
  priority: number;
  handler: () => void;
  dialog: HTMLElement | null;
}

const stack: StackEntry[] = [];
let nextId = 1;
let listenerAttached = false;

function onGlobalKeyDown(e: KeyboardEvent) {
  if (!stack.length || e.defaultPrevented || e.isComposing || e.keyCode === 229 ||
      (e.key !== 'Escape' && e.key !== 'Tab')) return;
  // Pick the highest-priority entry; break ties by most-recently mounted (LIFO)
  let top = stack[0]!;
  for (let i = 1; i < stack.length; i += 1) {
    const cur = stack[i]!;
    if (cur.priority >= top.priority) {
      top = cur;
    }
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    top.handler();
    return;
  }
  const { dialog } = top;
  if (!dialog) return;
  const items = focusable(dialog);
  const index = items.indexOf(document.activeElement as HTMLElement);
  if (index < 0 || (e.shiftKey ? index === 0 : index === items.length - 1)) {
    e.preventDefault();
    (items[e.shiftKey ? items.length - 1 : 0] ?? dialog).focus();
  }
}

function focusable(dialog: HTMLElement) {
  return [...dialog.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href], summary, [tabindex]')]
    .filter(el => el.tabIndex >= 0 && !el.matches(':disabled, [inert] *') && el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility !== 'hidden');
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
export function useEscapeStack<T extends HTMLElement = HTMLDivElement>(active: boolean, onEscape: () => void, priority = 10) {
  const handlerRef = useRef(onEscape);
  const dialogRef = useRef<T>(null);
  handlerRef.current = onEscape;

  useLayoutEffect(() => {
    if (!active) return;
    ensureListener();
    // Only modal overlays attach this ref. Inline editors and reading panels
    // still participate in Escape handling without taking keyboard focus.
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    const entry: StackEntry = {
      id: nextId++,
      priority,
      dialog,
      handler: () => handlerRef.current(),
    };
    stack.push(entry);
    if (dialog) (focusable(dialog)[0] ?? dialog).focus({preventScroll:true});
    return () => {
      const restore = dialog && (dialog.contains(document.activeElement) || document.activeElement === document.body);
      const idx = stack.findIndex((item) => item.id === entry.id);
      if (idx >= 0) stack.splice(idx, 1);
      if (restore && previous instanceof HTMLElement) queueMicrotask(() => {
        if (previous.isConnected && document.activeElement === document.body) previous.focus({preventScroll:true});
      });
    };
  }, [active, priority]);
  return dialogRef;
}
