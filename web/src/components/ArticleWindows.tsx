import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { workedReadingBlocks } from '../lib/worked-reading';

type Blocks = ReturnType<typeof workedReadingBlocks>;
type Group = { start: number; end: number; lines: number; text: string; interactive: boolean };
type Render = (block: Blocks[number], index: number) => ReactNode;

// Split only at existing Markdown boundaries. Never truncate an equation,
// a table or a list to fit a window.
function groups(blocks: Blocks) {
  const result: Group[] = [];
  let current: Group | undefined;
  for (const [i, block] of blocks.entries()) {
    const text = typeof block === 'string' ? block : block.map(p => p.text + '\n' + p.quote).join('\n');
    const interactive = typeof block !== 'string' || /(?:```|~~~|!\[)/.test(text);
    if (!current || interactive || current.interactive || current.text.length >= 960 || i - current.start >= 12) {
      current = {start:i, end:i, lines:0, text:'', interactive};
      result.push(current);
    }
    current.end++;
    current.lines += Math.max(Math.ceil(text.length / 50), text.split('\n').length, 1) + 0.5;
    current.text += text + '\n\n';
  }
  return result;
}

// Only heights survive chapter changes. The key carries no question or
// manuscript text. Bound this tiny cache even when browsing many books.
const heights = new Map<string,number>();
function ReadingWindow({group, identity, enabled, forced, blocks, render}: {
  group: Group; identity: string; enabled: boolean; forced: boolean; blocks: Blocks; render: Render;
}) {
  const element = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(!enabled || group.start === 0);
  const shown = !enabled || near || forced;
  const key = identity + '/' + group.start;
  const sticky = useRef(false);
  const bottom = useRef<{root: HTMLElement; top: number} | undefined>(undefined);
  useLayoutEffect(() => {
    if (!enabled) return;
    const el = element.current!;
    const root = el.closest<HTMLElement>('.reader-scroll, .leaf-panel__body');
    bottom.current = undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      if (entry.isIntersecting) {
        // On End or a scrollbar jump the last unmeasured windows can grow
        // together. Keep the bottom only if the reader hasn't moved away.
        if (root && el.style.height && root.scrollTop > 0 &&
            root.scrollHeight - root.clientHeight - root.scrollTop <= 1)
          bottom.current = {root, top:root.scrollTop};
        setNear(true);
      }
      else if (!sticky.current && !el.contains(document.activeElement) &&
          !window.getSelection()?.containsNode(el,true)) setNear(false);
    }, { root, rootMargin: '950px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled]);
  useLayoutEffect(() => {
    if (!enabled || !shown) return;
    if (group.interactive && !forced) {
      sticky.current = true;
      setNear(true);
    }
    const pin = bottom.current;
    bottom.current = undefined;
    if (pin && Math.abs(pin.root.scrollTop - pin.top) <= 1) pin.root.scrollTop = pin.root.scrollHeight;
    const el = element.current!;
    const measure = () => {
      const height = el.getBoundingClientRect().height;
      if (!height) return;
      heights.set(key,height);
      if (heights.size > 2048) heights.delete(heights.keys().next().value!);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [key,enabled,shown,forced,group.interactive]);

  return <div ref={element} className={enabled ? 'prose-window' : 'prose-inline'} data-pending={shown ? undefined : ''}
    style={shown ? undefined : {height:heights.get(key) ?? group.lines*1.85 + 'em'}}>
    {shown ? blocks.slice(group.start,group.end).map((block,i) => render(block,group.start+i))
      : !group.interactive && <span className="prose-window__text">{group.text}</span>}
  </div>;
}

export function ArticleWindows({blocks, identity, focus, render, enabled, container}: {
  blocks: Blocks; identity: string; focus?: string; render: Render; enabled: boolean;
  container: RefObject<HTMLDivElement | null>;
}) {
  const chunks = useMemo(() => groups(blocks), [blocks]);
  // A quote is copied from rendered text. Markdown emphasis and links can
  // split it in the source. Mount its neighbours before centring the quote.
  const target = useMemo(() => {
    if (!enabled || !focus) return -1;
    const plain = (s: string) => s.replace(/^\s*(?:>\s*|[-*+]\s+|\d+[.)]\s+)/gm,'')
      .replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/\[S\d+(?::[^\]]+)?\]/gi,'')
      .replace(/[\s*_~\x60[\]\\]/g,'');
    const phrase = plain(focus);
    return chunks.findIndex(c => c.text.includes(focus) || (!!phrase && plain(c.text).includes(phrase)));
  }, [chunks,focus,enabled]);
  const [expanded,setExpanded] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let reset: number | undefined;
    const open = () => {
      window.clearTimeout(reset);
      flushSync(() => setExpanded(true));
    };
    const close = () => setExpanded(false);
    // The browser serializes the selection just after the copy event.
    // Keep its own formatting and don't put raw placeholders on the clipboard.
    const copy = () => {
      const selection = window.getSelection();
      if (!container.current || !selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      if (!range.intersectsNode(container.current)) return;
      for (const el of container.current.querySelectorAll('.prose-window[data-pending]')) {
        if (!range.intersectsNode(el)) continue;
        open();
        reset = window.setTimeout(close, 0);
        break;
      }
    };
    document.addEventListener('copy',copy);
    window.addEventListener('beforeprint',open);
    window.addEventListener('afterprint',close);
    return () => {
      window.clearTimeout(reset);
      document.removeEventListener('copy',copy);
      window.removeEventListener('beforeprint',open);
      window.removeEventListener('afterprint',close);
    };
  }, [enabled,container]);
  return chunks.map((group,i) => <ReadingWindow key={group.start} group={group} identity={identity} enabled={enabled}
    forced={expanded || (target >= 0 && Math.abs(i-target) <= 2)} blocks={blocks} render={render}/>);
}
