import React, { memo, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  HelpCircle,
  Lightbulb,
  RotateCcw,
  Workflow,
  XCircle,
} from 'lucide-react';
import { parseQuizPayload, quizIdentity } from '../../../server/src/shared/quiz';
import { quizConflict } from '../../../server/src/shared/quality-rules';
import { QuizConflictPanel } from './AnswerChecks';
import { api, ApiError } from '../lib/api';
import { renderInlineCardText } from '../lib/cardMath';
import { getCachedMermaidSvg, MermaidChunkStaleError, readCurrentTheme, renderMermaidSvg } from '../lib/mermaid';
import type { ThemeId, AnswerQuality, SavedQuizAnswer } from '../types';
export type QuizEdit = { questionHash: string } & ({ action: 'replace' } | { action: 'confirm'; index: number });

export interface QuizPersistenceContext {
  bookId: string;
  chapterId: string;
  nodeId: string;
  nodeTitle?: string;
  savedAnswers?: Record<string, SavedQuizAnswer | number>;
  version?: number;
  turnId?: string;
  quality?: AnswerQuality;
  checking?: 'quiz' | 'lesson';
  busy?: boolean;
  allowCheck?: boolean;
  requireModel?: (action: string) => boolean;
  ready?: boolean;
  reviewPaused?: boolean;
  onSaved?: (questionHash: string, selectedIndex: number, isCorrect: boolean, correctIndex: number) => void;
  onEdit?: (edit: QuizEdit) => Promise<void>;
}

export { hashQuizQuestion } from '../../../server/src/shared/quiz';
export { renderInlineCardText };

function useLiveTheme(): ThemeId {
  const [theme, setTheme] = useState<ThemeId>(() => readCurrentTheme());
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setTheme(readCurrentTheme());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/* ============================================================================
 * 1. Mermaid Diagram Card (```mermaid)
 * ========================================================================== */
export const MermaidCard = memo(function MermaidCard({
  codeText,
  deferRender,
}: {
  codeText: string;
  deferRender?: boolean;
}) {
  const theme = useLiveTheme();
  const [svg, setSvg] = useState<string | null>(() =>
    deferRender ? null : getCachedMermaidSvg(codeText, theme),
  );
  const [error, setError] = useState<string | null>(null);
  const [chunkStale, setChunkStale] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (deferRender) {
      setError(null);
      setChunkStale(false);
      return;
    }
    const cached = getCachedMermaidSvg(codeText, theme);
    if (cached) {
      setSvg(cached);
      setError(null);
      setChunkStale(false);
      return;
    }
    let cancelled = false;
    setError(null);
    setChunkStale(false);
    void renderMermaidSvg(codeText, theme)
      .then((rendered) => {
        if (!cancelled) {
          setSvg(rendered);
          setError(null);
          setChunkStale(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setSvg(null);
          if (err instanceof MermaidChunkStaleError) {
            setChunkStale(true);
            setError('页面脚本已过期，刷新页面即可正常显示此图。');
          } else {
            setChunkStale(false);
            setError('示意图语法暂未能解析，已保留原始定义');
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [codeText, theme, deferRender]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  }

  if (deferRender) {
    return (
      <div className="study-card study-card--skeleton" aria-label="正在绘制结构示意图">
        <div className="study-card__head">
          <span className="study-card__label">
            <Workflow size={13} /> 正在绘制结构示意图…
          </span>
        </div>
        <div className="skeleton-lines" style={{ marginTop: 10 }}>
          <span style={{ width: '72%' }} />
          <span style={{ width: '54%' }} />
        </div>
      </div>
    );
  }

  return (
    <figure className="study-card study-card--diagram">
      <div className="study-card__head">
        <span className="study-card__label">
          <Workflow size={13} /> 结构示意图
        </span>
        <div className="study-card__tools">
          {chunkStale && (
            <button
              type="button"
              className="study-card__tool-btn"
              onClick={() => window.location.reload()}
              title="刷新页面加载最新版渲染脚本"
            >
              <RotateCcw size={12} />
              <span>刷新页面</span>
            </button>
          )}
          {!error && (
            <button
              type="button"
              className="study-card__tool-btn"
              onClick={() => setShowSource((v) => !v)}
              title={showSource ? '查看示意图' : '查看 Mermaid 源码'}
            >
              <Code2 size={12} />
              <span>{showSource ? '看图' : '源码'}</span>
            </button>
          )}
          <button
            type="button"
            className="study-card__tool-btn"
            onClick={() => void handleCopy()}
            title="复制 Mermaid 源码"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
      </div>

      {showSource || error ? (
        <div className="study-diagram__source-wrap">
          {error && <div className="study-diagram__fallback-note">{error}</div>}
          <pre className="study-diagram__source">
            <code>{codeText}</code>
          </pre>
        </div>
      ) : svg ? (
        <div className="study-diagram__canvas">
          {/* 图片模式不会把图中的链接、样式或脚本挂到阅读页。 */}
          <img alt="结构示意图" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
            onError={() => setError('示意图暂时无法显示，已保留原始定义')} />
        </div>
      ) : (
        <div className="skeleton-lines" style={{ padding: '14px 4px' }}>
          <span style={{ width: '68%' }} />
          <span style={{ width: '48%' }} />
        </div>
      )}
    </figure>
  );
});

/* ============================================================================
 * 2. Interactive Quiz Card (```quiz)
 * ========================================================================== */
interface QuizCardProps {
  rawJson: string;
  deferRender?: boolean;
  quizContext?: QuizPersistenceContext;
}

type AnswerState =
  | { status: 'saving' | 'saved'; selected: number; reviewSkipped?: boolean }
  | { status: 'failed'; selected: number; message: string };

export const QuizCard = memo(function QuizCard(props: QuizCardProps) {
  // Keep the current question in view when just its answer or text changes.
  const [activeIdx, setActiveIdx] = useState(0);
  const { bookId, chapterId, nodeId, turnId, version } = props.quizContext ?? {};
  return (
    <QuizQuestions
      key={`${bookId}/${chapterId}/${nodeId}/${turnId}/${version}/${props.rawJson}`}
      {...props}
      activeIdx={activeIdx}
      setActiveIdx={setActiveIdx}
    />
  );
});

function QuizQuestions({
  rawJson,
  deferRender,
  quizContext,
  activeIdx,
  setActiveIdx,
}: QuizCardProps & { activeIdx: number; setActiveIdx: (index: number) => void }) {
  const { items, unparsed } = useMemo(() => {
    const entries = deferRender ? [] : parseQuizPayload(rawJson);
    const items = entries.flatMap(({ item }) => item ? [{
      ...item,
      explanation: item.explanation || '正确答案如上所示。',
      ...quizIdentity(item, quizContext?.quality?.quizzes),
    }] : []);
    return { items, unparsed: entries.filter(entry => !entry.item).map(entry => entry.raw) };
  }, [rawJson, deferRender, quizContext?.quality]);
  const [hintOpenByIdx, setHintOpenByIdx] = useState<Record<number, boolean>>({});
  // 未操作时读取已保存答案。点击重做后用 null 避免旧答案随其他题的保存重新出现。
  const [answers, setAnswers] = useState<Record<number, AnswerState | null>>({});

  function chosenAt(idx: number) {
    const answer = answers[idx];
    if (answer !== undefined) return answer?.status === 'saved' ? answer.selected : undefined;
    const { hash, options } = items[idx]!;
    const saved = quizContext?.savedAnswers?.[hash];
    const chosen = typeof saved === 'number' ? saved : saved?.selectedIndex;
    return chosen !== undefined && options[chosen] !== undefined ? chosen : undefined;
  }

  async function handleSelectOption(selected: number) {
    if (conflict || quizContext?.ready === false || quizContext?.busy) return;
    let reviewSkipped = false;
    const update = (answer: AnswerState) => setAnswers(prev => ({ ...prev, [safeIdx]: answer }));
    if (quizContext) {
      update({ status: 'saving', selected });
      try {
        const result = await api.saveQuizAttempt(quizContext.bookId, {
          chapterId: quizContext.chapterId,
          nodeId: quizContext.nodeId,
          turnId: quizContext.turnId,
          version: quizContext.version,
          questionHash: current.hash,
          questionText: current.question,
          options: current.options,
          selectedIndex: selected,
          correctIndex: current.answerIndex,
          explanation: current.explanation,
          concept: quizContext.nodeTitle,
        });
        if (!result?.attempt?.id) throw new Error('未收到保存确认。');
        reviewSkipped = !!result.attempt.reviewSkipped;
      } catch (error) {
        update({ status: 'failed', selected, message: error instanceof ApiError ? error.message : '请检查本地服务后重试。' });
        return;
      }
    }
    update({ status: 'saved', selected, reviewSkipped });
    quizContext?.onSaved?.(current.hash, selected, selected === current.answerIndex, current.answerIndex);
  }

  if (deferRender) {
    return (
      <div className="study-card study-card--skeleton" aria-label="正在生成随堂小测">
        <div className="study-card__head">
          <span className="study-card__label">
            <HelpCircle size={13} /> 正在准备随堂小测…
          </span>
        </div>
        <div className="skeleton-lines" style={{ marginTop: 10 }}>
          <span style={{ width: '80%' }} />
          <span style={{ width: '60%' }} />
        </div>
      </div>
    );
  }

  if (!items.length) {
    return (
      <pre className="study-diagram__source">
        <code>{rawJson}</code>
      </pre>
    );
  }

  const safeIdx = Math.min(activeIdx, items.length - 1);
  const current = items[safeIdx]!;
  const answer = answers[safeIdx];
  const saving = answer?.status === 'saving';
  const chosen = chosenAt(safeIdx);
  const answered = chosen !== undefined;
  const saved = quizContext?.savedAnswers?.[current.hash];
  const history = answer === undefined && typeof saved === 'object' && answered ? saved : undefined;
  const corrected = !!history && history.correctIndex !== current.answerIndex;
  const correctIndex = history?.correctIndex ?? current.answerIndex;
  const isCorrect = history?.isCorrect ?? (answered && chosen === correctIndex);
  const conflict = current.conflict ?? quizConflict(current) ?? (current.check?.status === 'conflict' ? current.check.reason || '两份解答不一致。' : undefined);

  return (
    <div className="study-card study-card--quiz" role="region" aria-label="随堂互动小测">
      <div className="study-card__head">
        <span className="study-card__label">
          <HelpCircle size={13} /> 随堂小测{items.length > 1 ? ` · ${safeIdx + 1} / ${items.length}` : ''}
        </span>
        <div className="study-card__tools">
          {current.hint && !answered && (
            <button
              type="button"
              className="study-card__tool-btn"
              onClick={() => setHintOpenByIdx((prev) => ({ ...prev, [safeIdx]: !prev[safeIdx] }))}
            >
              <Lightbulb size={12} />
              <span>{hintOpenByIdx[safeIdx] ? '隐藏提示' : '提示'}</span>
            </button>
          )}
          {answered && (
            <button
              type="button"
              className="study-card__tool-btn"
              onClick={() => setAnswers(prev => ({ ...prev, [safeIdx]: null }))}
            >
              <RotateCcw size={12} />
              <span>重做</span>
            </button>
          )}
        </div>
      </div>

      <div className="study-quiz__question">{renderInlineCardText(current.question)}</div>

      {current.hint && hintOpenByIdx[safeIdx] && !answered && (
        <div className="study-quiz__hint">提示：{renderInlineCardText(current.hint)}</div>
      )}

      {conflict && <QuizConflictPanel key={current.hash} reason={conflict} item={current} context={quizContext} />}
      {!conflict && current.check?.status === 'unverified' && <div className="quiz-check-state" role="status" title={current.check.reason}>未完成核验，仍可作答</div>}
      {!conflict && current.check?.status === 'confirmed' && <div className="quiz-check-state">答案由你确认</div>}
      {quizContext?.ready === false && <div role="status" className="quiz-check-state">讲解尚未完成，暂不判分</div>}
      <div className="study-quiz__options">
        {current.options.map((opt, idx) => {
          const letter = String.fromCharCode(65 + idx);
          const isPicked = chosen === idx;
          const isRightOption = idx === correctIndex;
          const stateClass = !answered
            ? ''
            : isRightOption
              ? ' is-correct'
              : isPicked
                ? ' is-wrong'
                : ' is-dim';
          return (
            <button
              key={idx}
              type="button"
              className={`study-quiz__option${stateClass}`}
              disabled={answered || saving || !!conflict || !!quizContext?.busy || quizContext?.ready === false}
              onClick={() => void handleSelectOption(idx)}
            >
              <span className="study-quiz__letter">{letter}</span>
              <span className="study-quiz__opt-text">{renderInlineCardText(opt)}</span>
              {answered && isRightOption && <CheckCircle2 size={15} className="study-quiz__mark is-correct" />}
              {answered && isPicked && !isRightOption && <XCircle size={15} className="study-quiz__mark is-wrong" />}
            </button>
          );
        })}
      </div>

      {saving && <div className="study-quiz__hint" role="status">正在保存作答…</div>}
      {answer?.status === 'failed' && (
        <div className="inline-alert inline-alert--error" role="alert">
          <span>作答未保存。{answer.message}</span>
          <button type="button" className="btn btn--ghost btn--xs" onClick={() => void handleSelectOption(answer.selected)}>
            <RotateCcw size={12} /> 重试保存
          </button>
        </div>
      )}

      {answered && (
        <div className={`study-quiz__explain${isCorrect ? ' is-correct' : ' is-wrong'}`}>
          <strong>
            {corrected || (history && conflict)
              ? isCorrect ? '当时答对了' : '当时记录的答案是 ' + String.fromCharCode(65 + correctIndex)
              : isCorrect ? '答对了' : `正确答案是 ${String.fromCharCode(65 + correctIndex)}`}
            {!isCorrect && quizContext && !quizContext.reviewPaused && answer?.status === 'saved' && !answer.reviewSkipped && (
              <span className="study-quiz__fsrs-tag"> · 已加入复习</span>
            )}
          </strong>
          <p>{corrected || (history && conflict) ? '这里显示的是当时保存的作答记录。' : renderInlineCardText(current.explanation)}</p>
        </div>
      )}

      {items.length > 1 && (
        <div className="study-quiz__pager">
          {items.map((_, idx) => (
            <button
              key={idx}
              type="button"
              className={`study-quiz__dot${idx === safeIdx ? ' is-active' : ''}${chosenAt(idx) !== undefined ? ' is-done' : ''}`}
              disabled={saving}
              onClick={() => setActiveIdx(idx)}
            >
              第 {idx + 1} 题
            </button>
          ))}
        </div>
      )}
      {unparsed.length > 0 && (
        <details className="study-quiz__hint">
          <summary>查看无法判分的原题</summary>
          <pre className="study-diagram__source"><code>{JSON.stringify(unparsed, null, 2)}</code></pre>
        </details>
      )}
    </div>
  );
}

/* ============================================================================
 * 3. Click-to-Reveal / Think-First Card (```reveal)
 * ========================================================================== */
interface ParsedRevealPayload {
  label: string;
  title: string;
  prompt?: string;
  answer: string;
}

// 先识别完整公式，只在公式外换段。
function renderRevealParagraphs(text: string) {
  const lines: React.ReactNode[][] = [[]];
  for (const part of renderInlineCardText(text)) {
    const [first, ...rest] = typeof part === 'string' ? part.split('\n') : [part];
    lines.at(-1)!.push(first);
    for (const line of rest) lines.push([line]);
  }
  return lines.map((line, i) => <p key={i}>{line}</p>);
}

function parseRevealPayload(raw: string): ParsedRevealPayload | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    if (obj && typeof obj === 'object') {
      const title = typeof obj.title === 'string' ? obj.title.trim() : '';
      const answer = typeof obj.answer === 'string' ? obj.answer.trim() : '';
      if (title && answer) {
        const prompt = typeof obj.prompt === 'string' && obj.prompt.trim() ? obj.prompt.trim() : undefined;
        const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : '思考与揭晓';
        return { label, title, prompt, answer };
      }
    }
  } catch {
    // Graceful non-JSON fallback: title / prompt separated by `---` from answer
    const parts = trimmed.split(/\n---+\n/);
    if (parts.length >= 2) {
      const headLines = parts[0]!.trim().split('\n');
      const title = headLines[0]?.trim() || '先想一想';
      const prompt = headLines.slice(1).join('\n').trim() || undefined;
      const answer = parts.slice(1).join('\n---\n').trim();
      if (answer) return { label: '思考与揭晓', title, prompt, answer };
    }
  }
  return null;
}

export const RevealCard = memo(function RevealCard({
  rawText,
  deferRender,
}: {
  rawText: string;
  deferRender?: boolean;
}) {
  const payload = useMemo(() => (deferRender ? null : parseRevealPayload(rawText)), [rawText, deferRender]);
  const [revealed, setRevealed] = useState(false);

  if (deferRender) {
    return (
      <div className="study-card study-card--skeleton" aria-label="正在整理思考提示">
        <div className="study-card__head">
          <span className="study-card__label">
            <Lightbulb size={13} /> 正在整理思考提示…
          </span>
        </div>
        <div className="skeleton-lines" style={{ marginTop: 10 }}>
          <span style={{ width: '76%' }} />
        </div>
      </div>
    );
  }

  if (!payload) {
    return (
      <pre className="study-diagram__source">
        <code>{rawText}</code>
      </pre>
    );
  }

  return (
    <div className="study-card study-card--reveal" role="region" aria-label={payload.label}>
      <div className="study-card__head">
        <span className="study-card__label">
          <Lightbulb size={13} /> {payload.label}
        </span>
      </div>

      <div className="study-reveal__title">{renderInlineCardText(payload.title)}</div>

      {payload.prompt && (
        <div className="study-reveal__prompt">
          {renderRevealParagraphs(payload.prompt)}
        </div>
      )}

      <button
        type="button"
        className={`study-reveal__toggle${revealed ? ' is-open' : ''}`}
        aria-expanded={revealed}
        onClick={() => setRevealed((v) => !v)}
      >
        {revealed ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span>{revealed ? '收起解析' : '点击揭晓答案'}</span>
      </button>

      {revealed && (
        <div className="study-reveal__answer">
          {renderRevealParagraphs(payload.answer)}
        </div>
      )}
    </div>
  );
});
