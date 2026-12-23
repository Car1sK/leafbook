import { useEffect, useRef, useState } from 'react';
import { Compass, CornerDownRight, X } from 'lucide-react';
import { languageOf, studyText, t, useLanguage, type StudyLanguages } from '../lib/language';
import { useQuestionDraft, type AcceptQuestion } from '../lib/reader-streams';
import { useEscapeStack } from '../lib/useEscapeStack';
import type { AnchorQuote, BranchStyle } from '../types';

export interface AskPopoverState {
  anchor: AnchorQuote;
  rect: DOMRect;
}

interface AskPopoverProps {
  state: AskPopoverState;
  study?: StudyLanguages;
  onSubmit: (question: string, branchStyle: BranchStyle, accept: AcceptQuestion, customTitle?: string) => Promise<void>;
  onClose: () => void;
}

interface AskPreset {
  label: string;
  question: string;
  titleSuffix: string;
}

function questionPresets(style: BranchStyle, study?: StudyLanguages): AskPreset[] {
  // Empty suffixes keep the original automatic titles for Chinese books.
  if (style === 'divergent') return [
    {
      label: t('跨界类比', 'Find an analogy'),
      question: studyText(study, '跳出当前章节，用完全不同领域的例子类比这个概念', 'Explain this concept using an analogy from a completely different field.'),
      titleSuffix: studyText(study, '', 'Analogy'),
    },
    {
      label: t('反面思考', 'What if?'),
      question: studyText(study, '如果反过来思考或打破这个前提，会怎样？', 'What would change if we reversed this idea or dropped the assumption behind it?'),
      titleSuffix: studyText(study, '', 'What if?'),
    },
    {
      label: t('延展视野', 'Related fields'),
      question: studyText(study, '顺着这个词向外延伸，它还通向哪些有意思的知识领域？', 'What other fields does this term connect to, and what makes those connections interesting?'),
      titleSuffix: studyText(study, '', 'Connections'),
    },
  ];
  return [
    {
      label: t('这是什么', 'Define it'),
      question: studyText(study,
        '这是什么？请先给出准确的定义，再结合原文简要解释关键词。如果是定理，请说清它的前提和结论。',
        'What is this? Give a precise definition, then briefly explain the key terms in context. For a theorem, state its assumptions and conclusion.',
      ),
      titleSuffix: studyText(study, '定义', 'Definition'),
    },
    {
      label: t('通俗讲，举个例子', 'Example'),
      question: studyText(study,
        '请先用通俗易懂的话解释这段内容，再举一个具体的例子，说明例子中的细节怎样对应原文。',
        'Explain this passage in plain language. Give a concrete example and show how its details match the text.',
      ),
      titleSuffix: studyText(study, '通俗举例', 'Example'),
    },
    {
      label: t('画图讲', 'Diagram'),
      titleSuffix: studyText(study, '图解', 'Diagram'),
      question: studyText(study,
        '请画一张最能解释选中内容的图，带我从图上读出关键一步和结论。若只有定性条件就画无刻度示意图，不能编造数据。若图不能说明问题，用简短对照表。',
        'Draw a diagram to explain the selection. Walk me through the key step and the conclusion. If the information is qualitative, use an unscaled sketch and never invent data. If a diagram would not help, use a short comparison table.',
      ),
    },
    {
      label: t('深挖原理', 'Why it works'),
      question: studyText(study, '请深挖这背后的底层原因和推导逻辑', 'Explain the underlying principles and walk me through the reasoning step by step.'),
      titleSuffix: studyText(study, '', 'Principles'),
    },
  ];
}

function presetTitle(quote: string, suffix: string, study?: StudyLanguages) {
  const subject = quote.trim().replace(/\s+/g, ' ');
  // The server caps custom titles at 42 characters. Keep the suffix and the original anchor intact.
  const english = languageOf(study) === 'en';
  const full = `${subject} · ${suffix}`;
  if (english ? full.length <= 42 : subject.length <= 16) return full;
  const limit = english ? 42 - suffix.length - '… · '.length : 16;
  const end = english && subject[limit] !== ' ' ? subject.lastIndexOf(' ', limit) : -1;
  const prefix = subject.slice(0, end > limit / 2 ? end : limit).replace(/[\uD800-\uDBFF]$/, '');
  return `${prefix}… · ${suffix}`;
}

export function AskPopover({ state, study, onSubmit, onClose }: AskPopoverProps) {
  const language = useLanguage();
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
  const excerpt = language === 'en' || anchor.quote.length <= 26 ? anchor.quote : `${anchor.quote.slice(0, 26)}…`;
  const preferredTop = rect.top - 150;
  const top = preferredTop >= 58 ? preferredTop : Math.min(window.innerHeight - 168, rect.bottom + 10);
  const left = Math.min(window.innerWidth - 368, Math.max(12, rect.left + rect.width / 2 - 178));

  const presets = questionPresets(branchStyle, study);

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
      aria-label={t('追问选中知识点', 'Ask about the selection')}
      style={{ top, left }}
    >
      <div className="ask-popover__quote">
        <div className="ask-popover__quote-text">
          {t('针对：', 'About ')}<span title={anchor.quote}>{excerpt}</span>
        </div>
        <button type="button" className="icon-btn" style={{ width: 22, height: 22 }} onClick={onClose} aria-label={t('关闭', 'Close')}>
          <X size={13} />
        </button>
      </div>

      {/* Quiet Child vs Divergent mode switcher */}
      <div className="ask-popover__mode" role="group" aria-label={t('选择对话类型', 'Choose a question type')}>
        <button
          type="button"
          className={`ask-mode-pill${branchStyle === 'child' ? ' is-active' : ''}`}
          onClick={() => setBranchStyle('child')}
          title={t('紧扣当前正文深挖，独立保存在右侧知识树，不打断正文阅读', 'Explore this section in a side question saved in the knowledge tree.')}
        >
          <CornerDownRight size={11} /> {t('深挖本节', 'This section')}
        </button>
        <button
          type="button"
          className={`ask-mode-pill${branchStyle === 'divergent' ? ' is-active' : ''}`}
          onClick={() => setBranchStyle('divergent')}
          title={t('跳出本章范围做跨领域联想，独立留在右侧知识树，不打断正文阅读', 'Explore other fields in a side question saved in the knowledge tree.')}
        >
          <Compass size={11} /> {t('发散 · 跳出本章', 'Beyond this chapter')}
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
              ? t('跳出本章，输入想跨界联想或延伸的问题…', 'Explore a connection or new idea…')
              : t('针对这段文字追问（挂右侧知识树，不打断主线）…', 'Ask about this passage…')
          }
        />
        <button type="submit" className="primary-btn" style={{ padding: '6px 12px' }} disabled={draft.pending || !draft.text.trim()}>
          {branchStyle === 'divergent' ? t('发散', 'Explore') : t('追问', 'Ask')}
        </button>
      </form>

      <div className="ask-popover__presets">
        {presets.map((preset, index) => (
          <button
            key={`${branchStyle}-${index}`}
            type="button"
            className="preset-chip"
            disabled={draft.pending}
            onClick={() => {
              const title = preset.titleSuffix ? presetTitle(anchor.quote, preset.titleSuffix, study) : undefined;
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
