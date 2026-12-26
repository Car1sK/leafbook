import { t, useLanguage } from '../lib/language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, CheckCircle2, CornerDownLeft, Loader2, Search, X } from 'lucide-react';
import { api } from '../lib/api';
import { useEscapeStack } from '../lib/useEscapeStack';
import type { NodeSearchHit } from '../types';

interface GlobalSearchModalProps {
  open: boolean;
  currentBookId?: string;
  onJumpToHit: (hit: NodeSearchHit) => void;
  onClose: () => void;
}

// Search excerpts are short, incomplete fragments. Keep them plain text and
// strip paired formatting without invoking the reader or loading linked images.
function excerpt(fragment: string, term: string) {
  const text = fragment.replace(/^#{1,6}\s+/, '').replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\$(?!\s)([\d\[\],.\s+-]+)(?<!\s)\$(?!\d)/g, '$1');
  const start = text.toLowerCase().indexOf(term.toLowerCase());
  if (start < 0) return text;
  const end = start + term.length;
  return <>{text.slice(0, start)}<strong>{text.slice(start, end)}</strong>{text.slice(end)}</>;
}

export function GlobalSearchModal({ open, currentBookId, onJumpToHit, onClose }: GlobalSearchModalProps) {
  const language = useLanguage();
  const [query, setQuery] = useState('');
  const [scopeCurrentBook, setScopeCurrentBook] = useState(false);
  const [composing, setComposing] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const resultsRef = useRef<HTMLDivElement>(null);
  const term = query.trim();
  const bookId = scopeCurrentBook ? currentBookId : undefined;
  // Even reopening the same query must wait for its own response.
  const request = useMemo(() => open && term && !composing ? { term, bookId } : null, [open, term, bookId, composing]);
  const [result, setResult] = useState<{ request: NonNullable<typeof request>; hits: NodeSearchHit[] | null }>();
  const current = result?.request === request ? result : undefined;
  const hits = current?.hits ?? [];

  const dialogRef = useEscapeStack(open, onClose, 45);

  useEffect(() => {
    if (!open) setComposing(false);
    if (!request) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api
        .searchNodes(request.term, { bookId: request.bookId, limit: 24, signal: controller.signal })
        .then(({ hits }) => {
          if (controller.signal.aborted) return;
          setResult({ request, hits });
          setActiveIdx(0);
        })
        .catch(() => {
          if (!controller.signal.aborted) setResult({ request, hits: null });
        });
    }, 120);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, request]);

  if (!open) return null;

  function openHit(hit: NodeSearchHit) {
    onJumpToHit(hit);
    onClose();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (composing || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
      e.stopPropagation();
      return;
    }
    if (!hits.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (activeIdx + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length;
      setActiveIdx(next);
      resultsRef.current?.children[next]?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    } else if (e.key === 'Enter' && hits[activeIdx]) {
      e.preventDefault();
      openHit(hits[activeIdx]);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('全局知识搜索', 'Search all books')}>
      <div className="modal-card search-modal" onClick={(e) => e.stopPropagation()}>
        <div className="search-modal__input-row">
          <Search size={17} className="search-modal__icon" />
          <input
            type="text"
            className="search-modal__input"
            aria-label={t('搜索关键词', 'Search terms')}
            placeholder={t('搜索所有书本的正文、旁支概念叶或代码关键词…', 'Search lessons, side questions and code…')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(e) => {
              setQuery(e.currentTarget.value);
              setComposing(false);
            }}
            onKeyDown={handleKeyDown}
          />
          {request && !current && <Loader2 size={15} className="spin search-modal__spinner" />}
          {currentBookId && (
            <button
              type="button"
              className={`search-modal__scope-btn${scopeCurrentBook ? ' is-active' : ''}`}
              onClick={() => setScopeCurrentBook((v) => !v)}
              title={t('切换仅搜当前书或搜全部书本', 'Switch between this book and all books')}
            >
              {scopeCurrentBook ? t('仅本书', 'This book') : t('全部书', 'All books')}
            </button>
          )}
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('关闭搜索', 'Close search')}>
            <X size={16} />
          </button>
        </div>

        <div className="search-modal__results" ref={resultsRef}>
          {!term ? (
            <div className="search-modal__hint">
              {language === 'en'
                ? <>Type keywords in English or Chinese. Use <kbd>↑</kbd> <kbd>↓</kbd> to select and <kbd>Enter</kbd> to open.</>
                : <>输入中英文关键词，按 <kbd>↑</kbd> <kbd>↓</kbd> 选择，<kbd>Enter</kbd> 直达对应节点。</>}
            </div>
          ) : current?.hits === null ? (
            <div className="search-modal__hint" role="alert">{t('搜索失败，请重试。', 'Search failed. Please try again.')}</div>
          ) : current && hits.length === 0 ? (
            <div className="search-modal__hint">{t(`没有找到与「${term}」匹配的知识点。`, `No results for “${term}”.`)}</div>
          ) : (
            hits.map((hit, idx) => (
              <button
                key={`${hit.bookId}:${hit.chapterId}:${hit.nodeId}`}
                type="button"
                className={`search-modal__item${idx === activeIdx ? ' is-active' : ''}`}
                onMouseMove={() => setActiveIdx(idx)}
                onFocus={() => setActiveIdx(idx)}
                onClick={() => openHit(hit)}
              >
                <div className="search-modal__item-top">
                  <span className="search-modal__item-title">{hit.title}</span>
                  <div className="search-modal__item-badges">
                    <span className={`search-modal__role search-modal__role--${hit.role}`}>
                      {hit.role === 'trunk' ? t('主干', 'Main path') : t('概念叶', 'Side question')}
                    </span>
                    {hit.mastery === 'mastered' && (
                      <span className="search-modal__mastered">
                        <CheckCircle2 size={11} /> {t('已吃透', 'Mastered')}
                      </span>
                    )}
                  </div>
                </div>
                <div className="search-modal__item-meta">
                  <BookOpen size={11} />
                  <span>
                    {t(`《${hit.bookTitle}》 · 第 ${hit.chapterIndex} 章 ${hit.chapterTitle}`, `${hit.bookTitle} · Chapter ${hit.chapterIndex} · ${hit.chapterTitle}`)}
                  </span>
                </div>
                {hit.snippet && <p className="search-modal__item-snippet">{excerpt(hit.snippet, term)}</p>}
              </button>
            ))
          )}
        </div>

        <div className="search-modal__foot">
          <span>
            <CornerDownLeft size={11} /> {language === 'en' ? <>Enter to open · <kbd>Esc</kbd> to close</> : <>回车跳转 · <kbd>Esc</kbd> 关闭</>}
          </span>
          <span>{t('本机即时检索', 'Local search')}</span>
        </div>
      </div>
    </div>
  );
}
