import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, Trash2 } from 'lucide-react';
import type { AnswerVersion, DiscussionTurn, KnowledgeNode } from '../types';
import { t, useLanguage } from '../lib/language';
import { renderExplicitMath } from '../lib/cardMath';

export type PickVersion = (nodeId: string, version: number, from: number, turnId?: string) => Promise<void>;

export function VersionPicker({
  nodeId,
  answer,
  turnId,
  onPick,
  disabled,
}: {
  nodeId: string;
  answer: AnswerVersion;
  turnId?: string;
  onPick: PickVersion;
  disabled: boolean;
}) {
  useLanguage();
  const [saving, setSaving] = useState(false);
  const count = answer.versionCount ?? 1;
  const selected = answer.version ?? 1;
  if (count < 2) return null;
  const pick = async (number: number) => {
    setSaving(true);
    try {
      await onPick(nodeId, number, selected, turnId);
    } finally {
      setSaving(false);
    }
  };
  return (
    <span className="answer-versions" role="group" aria-label={t('回答版本', 'Answer versions')}>
      <button
        type="button"
        disabled={disabled || saving || selected <= 1}
        onClick={() => void pick(selected - 1)}
        aria-label={t('上一版', 'Previous version')}
        title={t('上一版', 'Previous version')}
      >
        <ChevronLeft size={14} />
      </button>
      <span aria-live="polite">
        {selected} / {count}
      </span>
      <button
        type="button"
        disabled={disabled || saving || selected >= count}
        onClick={() => void pick(selected + 1)}
        aria-label={t('下一版', 'Next version')}
        title={t('下一版', 'Next version')}
      >
        <ChevronRight size={14} />
      </button>
    </span>
  );
}

export function Discussion({
  node,
  busy,
  onPick,
  onRetry,
  onRemove,
  render,
}: {
  node: KnowledgeNode;
  busy: boolean;
  onPick: PickVersion;
  onRetry: (turn: DiscussionTurn, resume?: boolean) => void;
  onRemove: (turn: DiscussionTurn) => void;
  render: (turn: DiscussionTurn) => ReactNode;
}) {
  useLanguage();
  const end = useRef<HTMLDivElement>(null);
  const last = node.turns?.at(-1);
  const turnCount = node.turns?.length ?? 0;
  const previous = useRef(turnCount);
  useLayoutEffect(() => {
    if (turnCount > previous.current) {
      end.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
    previous.current = turnCount;
  }, [turnCount]);
  if (!node.turns?.length) return null;
  return (
    <div className="discussion" aria-label={t('本节点对话', 'Discussion')}>
      {node.turns.map((turn, i) => (
        <div key={turn.id} className="discussion-turn" ref={turn === last ? end : undefined}>
          <div className="discussion-question">{renderExplicitMath(turn.question)}</div>
          <div className="discussion-actions">
            <VersionPicker nodeId={node.id} answer={turn} turnId={turn.id} onPick={onPick} disabled={busy} />
            <button
              type="button"
              disabled={busy}
              className="link-btn"
              onClick={() => onRetry(turn)}
              aria-label={t(`重新生成第 ${i + 1} 轮回答`, `Regenerate answer ${i + 1}`)}
            >
              <RotateCcw size={12} />
              {turn.status === 'error' ? t('重试', 'Retry') : t('重新生成', 'Regenerate')}
            </button>
            <button
              type="button"
              disabled={busy}
              className="icon-btn"
              title={t('删除这轮问答', 'Delete this question and answer')}
              aria-label={t(`删除第 ${i + 1} 轮问答`, `Delete question ${i + 1} and its answers`)}
              onClick={() => onRemove(turn)}
            >
              <Trash2 size={13} />
            </button>
          </div>
          {turn.content ? render(turn) : turn.status === 'streaming' ? <span role="status">{t('正在回答…', 'Writing answer…')}</span> : null}
          {turn.status === 'error' && (
            <div className="inline-retry-line" role="status">
              {turn.content.trim() ? (
                <>
                  <span>{t('回答中断，已保留正文。', 'Answer interrupted. The partial answer was saved.')}</span>
                  <button type="button" className="link-btn" disabled={busy} onClick={() => onRetry(turn, true)}>
                    {t('从断点继续', 'Resume')}
                  </button>
                </>
              ) : (
                turn.errorMessage || t('本轮回答中断，可以重试。', 'Answer interrupted. Try again.')
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
