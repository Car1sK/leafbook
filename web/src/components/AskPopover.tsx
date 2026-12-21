import { useEffect, useRef, useState } from 'react';
import { Compass, CornerDownRight, X } from 'lucide-react';
import { useQuestionDraft, type AcceptQuestion } from '../lib/reader-streams';
import { useEscapeStack } from '../lib/useEscapeStack';
import type { AnchorQuote, BranchStyle } from '../types';

export interface AskPopoverState {
  anchor: AnchorQuote;
  rect: DOMRect;
}

interface AskPopoverProps {
  state: AskPopoverState;
  onSubmit: (question: string, branchStyle: BranchStyle, accept: AcceptQuestion, customTitle?: string) => Promise<void>;
  onClose: () => void;
}

interface AskPreset {
  label: string;
  question: string;
  titleSuffix?: string;
}

const CHILD_PRESETS: AskPreset[] = [
  {
    label: '这是什么',
    question: '这是什么？请先给出准确的定义，再结合原文简要解释关键词。如果是定理，请说清它的前提和结论。',
    titleSuffix: '定义',
  },
  {
    label: '通俗讲，举个例子',
    question: '请先用通俗易懂的话解释这段内容，再举一个具体的例子，说明例子中的细节怎样对应原文。',
    titleSuffix: '通俗举例',
  },
  {
    label:'画图讲',
    titleSuffix:'图解',
    question:'请画一张最能解释选中内容的图，带我从图上读出关键一步和结论。若只有定性条件就画无刻度示意图，不能编造数据。若图不能说明问题，用简短对照表。',
  },
  { label: '深挖原理', question: '请深挖这背后的底层原因和推导逻辑' },
];

const DIVERGENT_PRESETS: AskPreset[] = [
  { label: '跨界类比', question: '跳出当前章节，用完全不同领域的例子类比这个概念' },
  { label: '反面思考', question: '如果反过来思考或打破这个前提，会怎样？' },
  { label: '延展视野', question: '顺着这个词向外延伸，它还通向哪些有意思的知识领域？' },
];

export function AskPopover({ state, onSubmit, onClose }: AskPopoverProps) {
  const draft = useQuestionDraft('selection');
  const [branchStyle, setBranchStyle] = useState<BranchStyle>('child');
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEscapeStack(true, onClose, 20);

  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 10);
    const onMouseDown = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('.toast-settings, .conn-btn, .drawer-backdrop')) return;
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [state, onClose]);

  const { anchor, rect } = state;
  const preferredTop = rect.top - 150;
  const top = preferredTop >= 58 ? preferredTop : Math.min(window.innerHeight - 168, rect.bottom + 10);
  const left = Math.min(window.innerWidth - 368, Math.max(12, rect.left + rect.width / 2 - 178));

  const presets = branchStyle === 'divergent' ? DIVERGENT_PRESETS : CHILD_PRESETS;

  function submit(question: string, title?: string) {
    if (!question) return;
    void draft.submit(accept => onSubmit(question, branchStyle, () => {
      // A preset can start a separate question while the reader is still typing.
      if (draft.text.trim() && draft.text.trim() !== question) return false;
      if (!accept()) return false;
      onClose();
      return true;
    }, title));
  }

  return (
    <div
      ref={boxRef}
      className="ask-popover"
      role="dialog"
      aria-label="追问选中知识点"
      style={{ top, left }}
    >
      <div className="ask-popover__quote">
        <div className="ask-popover__quote-text">
          针对：<span>{anchor.quote.length > 26 ? `${anchor.quote.slice(0, 26)}…` : anchor.quote}</span>
        </div>
        <button type="button" className="icon-btn" style={{ width: 22, height: 22 }} onClick={onClose} aria-label="关闭">
          <X size={13} />
        </button>
      </div>

      {/* Quiet Child vs Divergent mode switcher */}
      <div className="ask-popover__mode" role="group" aria-label="选择对话类型">
        <button
          type="button"
          className={`ask-mode-pill${branchStyle === 'child' ? ' is-active' : ''}`}
          onClick={() => setBranchStyle('child')}
          title="紧扣当前正文深挖，独立保存在右侧知识树，不打断正文阅读"
        >
          <CornerDownRight size={11} /> 深挖本节
        </button>
        <button
          type="button"
          className={`ask-mode-pill${branchStyle === 'divergent' ? ' is-active' : ''}`}
          onClick={() => setBranchStyle('divergent')}
          title="跳出本章范围做跨领域联想，独立留在右侧知识树，不打断正文阅读"
        >
          <Compass size={11} /> 发散 · 跳出本章
        </button>
      </div>

      <form className="ask-popover__row" onSubmit={e => { e.preventDefault(); submit(draft.text.trim()); }}>
        <input
          ref={inputRef}
          type="text"
          value={draft.text}
          onChange={(e) => draft.edit(e.target.value)}
          placeholder={
            branchStyle === 'divergent'
              ? '跳出本章，输入想跨界联想或延伸的问题…'
              : '针对这段文字追问（挂右侧知识树，不打断主线）…'
          }
        />
        <button type="submit" className="primary-btn" style={{ padding: '6px 12px' }} disabled={draft.pending || !draft.text.trim()}>
          {branchStyle === 'divergent' ? '发散' : '追问'}
        </button>
      </form>

      <div className="ask-popover__presets">
        {presets.map((preset) => (
          <button
            key={preset.label}
            type="button"
            className="preset-chip"
            disabled={draft.pending}
            onClick={() => {
              const quote = anchor.quote.trim().replace(/\s+/g, ' ');
              const subject = quote.length > 16 ? `${quote.slice(0, 16)}…` : quote;
              const title = preset.titleSuffix ? `${subject} · ${preset.titleSuffix}` : undefined;
              submit(preset.question, title);
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>
    </div>
  );
}
