import { useEffect, useRef, useState } from 'react';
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

export function GlobalSearchModal({ open, currentBookId, onJumpToHit, onClose }: GlobalSearchModalProps) {
  const [query, setQuery] = useState('');
  const [scopeCurrentBook, setScopeCurrentBook] = useState(false);
  const [hits, setHits] = useState<NodeSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEscapeStack(open, onClose, 45);

  useEffect(() => {
    if (!open) return;
    setActiveIdx(0);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void api
        .searchNodes(trimmed, {
          ...(scopeCurrentBook && currentBookId ? { bookId: currentBookId } : {}),
          limit: 24,
        })
        .then((res) => {
          if (!cancelled) {
            setHits(res.hits);
            setActiveIdx(0);
          }
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, scopeCurrentBook, currentBookId]);

  if (!open) return null;

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => (hits.length > 0 ? (i + 1) % hits.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => (hits.length > 0 ? (i - 1 + hits.length) % hits.length : 0));
    } else if (e.key === 'Enter' && hits[activeIdx]) {
      e.preventDefault();
      onJumpToHit(hits[activeIdx]!);
      onClose();
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="全局知识搜索">
      <div className="modal-card search-modal" onClick={(e) => e.stopPropagation()} onKeyDown={handleKeyDown}>
        <div className="search-modal__input-row">
          <Search size={17} className="search-modal__icon" />
          <input
            ref={inputRef}
            type="text"
            className="search-modal__input"
            placeholder="搜索所有书本的正文、旁支概念叶或代码关键词…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {loading && <Loader2 size={15} className="spin search-modal__spinner" />}
          {currentBookId && (
            <button
              type="button"
              className={`search-modal__scope-btn${scopeCurrentBook ? ' is-active' : ''}`}
              onClick={() => setScopeCurrentBook((v) => !v)}
              title="切换仅搜当前书或搜全部书本"
            >
              {scopeCurrentBook ? '仅本书' : '全部书'}
            </button>
          )}
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭搜索">
            <X size={16} />
          </button>
        </div>

        <div className="search-modal__results">
          {!query.trim() ? (
            <div className="search-modal__hint">
              输入中英文关键词，按 <kbd>↑</kbd> <kbd>↓</kbd> 选择，<kbd>Enter</kbd> 直达对应节点。
            </div>
          ) : hits.length === 0 && !loading ? (
            <div className="search-modal__hint">没有找到与「{query.trim()}」匹配的知识点。</div>
          ) : (
            hits.map((hit, idx) => (
              <button
                key={`${hit.bookId}:${hit.chapterId}:${hit.nodeId}`}
                type="button"
                className={`search-modal__item${idx === activeIdx ? ' is-active' : ''}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => {
                  onJumpToHit(hit);
                  onClose();
                }}
              >
                <div className="search-modal__item-top">
                  <span className="search-modal__item-title">{hit.title}</span>
                  <div className="search-modal__item-badges">
                    <span className={`search-modal__role search-modal__role--${hit.role}`}>
                      {hit.role === 'trunk' ? '主干' : '概念叶'}
                    </span>
                    {hit.mastery === 'mastered' && (
                      <span className="search-modal__mastered">
                        <CheckCircle2 size={11} /> 已吃透
                      </span>
                    )}
                  </div>
                </div>
                <div className="search-modal__item-meta">
                  <BookOpen size={11} />
                  <span>
                    《{hit.bookTitle}》 · 第 {hit.chapterIndex} 章 {hit.chapterTitle}
                  </span>
                </div>
                {hit.snippet && <p className="search-modal__item-snippet">{hit.snippet}</p>}
              </button>
            ))
          )}
        </div>

        <div className="search-modal__foot">
          <span>
            <CornerDownLeft size={11} /> 回车跳转 · <kbd>Esc</kbd> 关闭
          </span>
          <span>本机即时检索</span>
        </div>
      </div>
    </div>
  );
}
