import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, Trash2 } from 'lucide-react';
import type { AnswerVersion, DiscussionTurn, KnowledgeNode } from '../types';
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
    <span className="answer-versions" role="group" aria-label="回答版本">
      <button
        type="button"
        disabled={disabled || saving || selected <= 1}
        onClick={() => void pick(selected - 1)}
        aria-label="上一版"
        title="上一版"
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
        aria-label="下一版"
        title="下一版"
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
    <div className="discussion" aria-label="本节点对话">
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
              aria-label={`重新生成第 ${i + 1} 轮回答`}
            >
              <RotateCcw size={12} />
              {turn.status === 'error' ? '重试' : '重新生成'}
            </button>
            <button
              type="button"
              disabled={busy}
              className="icon-btn"
              title="删除这轮问答"
              aria-label={`删除第 ${i + 1} 轮问答`}
              onClick={() => onRemove(turn)}
            >
              <Trash2 size={13} />
            </button>
          </div>
          {turn.content ? render(turn) : turn.status === 'streaming' ? <span role="status">正在回答…</span> : null}
          {turn.status === 'error' && (
            <div className="inline-retry-line" role="status">
              {turn.content.trim() ? (
                <>
                  <span>回答中断，已保留正文。</span>
                  <button type="button" className="link-btn" disabled={busy} onClick={() => onRetry(turn, true)}>
                    从断点继续
                  </button>
                </>
              ) : (
                turn.errorMessage || '本轮回答中断，可以重试。'
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
