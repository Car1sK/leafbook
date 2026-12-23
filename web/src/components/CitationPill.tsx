import { t, useLanguage } from '../lib/language';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import { useEscapeStack } from '../lib/useEscapeStack';
import type { NodeCitation } from '../types';

interface CitationPillProps {
  citations: NodeCitation[];
  children: ReactNode;
  footer?: boolean;
  onSelect?: (citation: NodeCitation) => void;
}

export function CitationPill({ citations, children, footer, onSelect }: CitationPillProps) {
  useLanguage();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const first = citations[0]!;
  const multiple = citations.length > 1;
  const title = multiple
    ? t(`选择引用页 · ${first.sourceTitle}`, `Choose a cited page · ${first.sourceTitle}`)
    : footer
      ? first.sourceTitle + (first.heading ? ` · ${first.heading}` : '')
      : t(`查看原文溯源：${first.sourceTitle}`, `View source · ${first.sourceTitle}`);
  return (
    <>
      <button
        type="button"
        className={footer ? 'citation-pill citation-pill--footer' : 'citation-pill'}
        data-citation-tag={multiple ? undefined : first.tag}
        data-citation-tags={multiple ? citations.map(c => c.tag).join(' ') : undefined}
        title={title}
        aria-haspopup={multiple ? 'dialog' : undefined}
        aria-expanded={multiple ? !!anchor : undefined}
        onClick={event => {
          event.stopPropagation();
          if (multiple) setAnchor(anchor ? null : event.currentTarget);
          else onSelect?.(first);
        }}
      >
        <span>
          {children}
          {footer && ` · ${first.sourceTitle.slice(0, 16)}`}
        </span>
        {multiple && <ChevronDown size={12} aria-hidden />}
      </button>
      {anchor &&
        multiple &&
        createPortal(
          <CitationPages anchor={anchor} citations={citations} onSelect={onSelect} onClose={setAnchor} />,
          document.body,
        )}
    </>
  );
}

function CitationPages({
  anchor,
  citations,
  onSelect,
  onClose,
}: Pick<CitationPillProps, 'citations' | 'onSelect'> & {
  anchor: HTMLButtonElement;
  onClose: (value: null) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  function dismiss() {
    onClose(null);
    anchor.focus({ preventScroll: true });
  }
  useEscapeStack(true, dismiss, 20);

  useLayoutEffect(() => {
    const box = panel.current!;
    function position(event?: Event) {
      if (event?.target instanceof Node && !event.target.contains(anchor)) return;
      const rect = anchor.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) return onClose(null);
      // A citation at the end of a short line has room beside it on desktop.
      // Leave the question immediately below that line readable.
      const container = anchor.closest('p, li')?.getBoundingClientRect();
      const beside =
        container &&
        !anchor.nextSibling?.textContent?.trim() &&
        rect.right + box.offsetWidth + 8 <= Math.min(container.right, window.innerWidth - 8) &&
        box.scrollHeight <= 56;
      if (beside) {
        box.style.left = rect.right + 8 + 'px';
        box.style.maxHeight = '56px';
        box.style.top =
          Math.max(
            8,
            Math.min(window.innerHeight - box.offsetHeight - 8, rect.top + (rect.height - box.offsetHeight) / 2),
          ) + 'px';
        return;
      }
      const left = rect.left + (rect.width - box.offsetWidth) / 2;
      const below = window.innerHeight - rect.bottom - 14;
      const above = rect.top - 14;
      const up = box.scrollHeight + 2 > below && above > below;
      box.style.left = `${Math.max(8, Math.min(left, window.innerWidth - box.offsetWidth - 8))}px`;
      box.style.maxHeight = `${Math.min(240, up ? above : below)}px`;
      box.style.top = `${up ? rect.top - box.offsetHeight - 6 : rect.bottom + 6}px`;
    }
    position();
    box.querySelector('button')?.focus({ preventScroll: true });

    function closeOutside(event: Event) {
      const target = event.target as Node;
      if (!box.contains(target) && !anchor.contains(target)) onClose(null);
    }
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('focusin', closeOutside, true);
    document.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('focusin', closeOutside, true);
      document.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
    };
  }, [anchor, onClose]);

  return (
    <div
      ref={panel}
      className="citation-pages"
      role="dialog"
      aria-label={t(`选择引用页 · ${citations[0]!.sourceTitle}`, `Choose a cited page · ${citations[0]!.sourceTitle}`)}
    >
      {citations.map((citation, index) => (
        <button
          key={citation.tag}
          type="button"
          data-citation-tag={citation.tag}
          aria-label={t(`第 ${citation.pageNum} 页`, `Page ${citation.pageNum}`)}
          title={citation.heading}
          onKeyDown={event => {
            const next = {
              ArrowRight: index + 1,
              ArrowDown: index + 1,
              ArrowLeft: index - 1,
              ArrowUp: index - 1,
              Home: 0,
              End: citations.length - 1,
            }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            panel.current!.querySelectorAll('button')[next]?.focus();
          }}
          onClick={event => {
            event.stopPropagation();
            dismiss();
            onSelect?.(citation);
          }}
        >
          {citation.pageNum}
        </button>
      ))}
    </div>
  );
}
