import { t, useLanguage } from '../lib/language';
import React, { memo, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  HelpCircle,
  Lightbulb,
  RotateCcw,
  Workflow,
} from 'lucide-react';
import { parseQuizPayload, quizIdentity, workedTitle, type ParsedQuizItem } from '../../../server/src/shared/quiz';
import { quizConflict } from '../../../server/src/shared/quality-rules';
import { ChoiceExercise, KeyInformation, RequestReading, useChoiceWork } from './ChoiceExercise';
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
  examReview?: boolean;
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
  const language = useLanguage();
  const theme = useLiveTheme();
  const [svg, setSvg] = useState<string | null>(() =>
    deferRender ? null : getCachedMermaidSvg(codeText, theme),
  );
  const [failure, setFailure] = useState<'stale' | 'parse' | 'display' | null>(null);
  const error = failure === 'stale'
    ? t('页面脚本已过期，刷新页面即可正常显示此图。', 'The diagram viewer is out of date. Reload the page to see this diagram.')
    : failure === 'parse'
      ? t('示意图语法暂未能解析，已保留原始定义', 'Couldn’t parse the diagram. The source is shown below.')
      : failure === 'display'
        ? t('示意图暂时无法显示，已保留原始定义', 'Couldn’t display the diagram. The source is shown below.')
        : null;
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (deferRender) {
      setFailure(null);
      return;
    }
    const cached = getCachedMermaidSvg(codeText, theme);
    if (cached) {
      setSvg(cached);
      setFailure(null);
      return;
    }
    let cancelled = false;
    setFailure(null);
    void renderMermaidSvg(codeText, theme)
      .then((rendered) => {
        if (!cancelled) {
          setSvg(rendered);
          setFailure(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setSvg(null);
          setFailure(err instanceof MermaidChunkStaleError ? 'stale' : 'parse');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [codeText, theme, deferRender, language]);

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
      <div className="study-card study-card--skeleton" aria-label={t('正在绘制结构示意图', 'Drawing diagram')}>
        <div className="study-card__head">
          <span className="study-card__label">
            <Workflow size={13} /> {t('正在绘制结构示意图…', 'Drawing diagram…')}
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
          <Workflow size={13} /> {t('结构示意图', 'Diagram')}
        </span>
        <div className="study-card__tools">
          {failure === 'stale' && (
            <button
              type="button"
              className="study-card__tool-btn"
              onClick={() => window.location.reload()}
              title={t('刷新页面加载最新版渲染脚本', 'Reload the page to update the diagram viewer')}
            >
              <RotateCcw size={12} />
              <span>{t('刷新页面', 'Reload')}</span>
            </button>
          )}
          {!error && (
            <button
              type="button"
              className="study-card__tool-btn"
              onClick={() => setShowSource((v) => !v)}
              title={showSource ? t('查看示意图', 'View diagram') : t('查看 Mermaid 源码', 'View Mermaid source')}
            >
              <Code2 size={12} />
              <span>{showSource ? t('看图', 'Diagram') : t('源码', 'Source')}</span>
            </button>
          )}
          <button
            type="button"
            className="study-card__tool-btn"
            onClick={() => void handleCopy()}
            title={t('复制 Mermaid 源码', 'Copy Mermaid source')}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? t('已复制', 'Copied') : t('复制', 'Copy')}</span>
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
          <img alt={t('结构示意图', 'Diagram')} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
            onError={() => setFailure('display')} />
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
  | { status: 'failed'; selected: number; message?: string };

// These fixed checks also form part of the stored quiz identity. Localize only the display.
function quizCheckMessage(reason: string) {
  switch (reason) {
    case '标出的答案与选项内容不一致。': return t(reason, 'The answer key and option text disagree.');
    case '题目含空白或重复选项。': return t(reason, 'Some options are blank or duplicated.');
    case '相同题目给出了不同的正确选项。': return t(reason, 'The same question has different answer keys.');
    case '答案缺少对应的选项字母或原文。': return t(reason, 'The answer is missing its option letter or text.');
    case '旧题未经独立核对。': return t(reason, 'This older question hasn’t been independently checked.');
    case '未收到有效的核验结果。': return t(reason, 'No valid verification result was returned.');
    case '未能确定唯一答案。': return t(reason, 'Couldn’t identify a single correct answer.');
    case '两次作答不一致，复核未能确认原答案。': return t(reason, 'The solutions disagree. A second check couldn’t confirm the original answer.');
  }
  const choice = /^解析选了 ([A-H])，题目标注的答案是 ([A-H])$/.exec(reason);
  if (choice) return t(reason, `The explanation picks ${choice[1]}, but the answer key gives ${choice[2]}.`);
  const calculation = /^([-+.×÷\d]+) 的结果应为 ([-+.\de]+)，文中写成了 ([-.\d]+)$/.exec(reason);
  if (calculation) return t(reason, `${calculation[1]} equals ${calculation[2]}. The text gives ${calculation[3]}.`);
  const review = /^复核选择了 ([A-H])。([\s\S]*)$/.exec(reason);
  return review ? t(reason, `The second check chose ${review[1]}. ${review[2]}`) : reason;
}

function WorkedExamples({rawJson, deferRender, quizContext: context}: QuizCardProps) {
  const entries = useMemo(() => deferRender ? [] : parseQuizPayload(rawJson), [rawJson, deferRender]);
  if (deferRender) return null;
  if (!entries.length) return <pre className="study-diagram__source">{rawJson}</pre>;
  return <>{entries.map(({item,raw}, i) => {
    if (!item) {
      const question = raw && typeof raw === 'object' && 'question' in raw && raw.question;
      return typeof question === 'string' && question.trim() ? <p key={i}>{renderInlineCardText(question)}</p>
        : <pre key={i} className="study-diagram__source">{JSON.stringify(raw, null, 2)}</pre>;
    }
    const {check, hash} = quizIdentity(item, context?.quality?.quizzes);
    const conflict = !!(item.conflict || quizConflict(item) || check?.status === 'conflict');
    return <WorkedExample key={hash + '/' + i} item={item} conflict={conflict}
      context={context} hash={hash} unverified={!check || check.status === 'unverified'}/>;
  })}</>;
}

function WorkedExample({item, conflict, unverified, context, hash}: {
  item: ParsedQuizItem; conflict: boolean; unverified: boolean;
  context?: QuizPersistenceContext; hash: string;
}) {
  const work = useChoiceWork(hash, item.guide);
  const points = work.guide?.points;
  return <section className="study-card worked-example" aria-label={t('例题讲解','Worked example')}>
    <div className="study-card__head"><span className="study-card__label">{t('题目','Question')}</span></div>
    <div className="study-quiz__question" data-long>{renderInlineCardText(item.question)}</div>
    <div className="worked-example__options">{item.options.map((option, i) =>
      <span key={i}>{String.fromCharCode(65 + i)}. {renderInlineCardText(option)}</span>)}</div>
    {conflict
      ? <div className="study-quiz__hint">{t('答案与解析有分歧，请核对原题。','The answer and explanation disagree. Check the original problem.')}</div>
      : <>
        {points?.length ? <KeyInformation work={work} points={points} expanded/>
          : context?.ready && !context.busy && <RequestReading guide={work.guide} load={signal => {
              if (context.requireModel?.(t('读题要点','Key information')) === false) return;
              return api.readQuiz(context.bookId, context.chapterId, context.nodeId,
                {from:context.version ?? 1, turnId:context.turnId, questionHash:hash}, signal);
            }} onReady={extra => work.update({extra})}/>}
        {item.explanation && <div className="worked-example__reason">{renderRevealParagraphs(item.explanation)}</div>}
        <strong>{unverified ? t('参考答案（未核验）','Suggested answer (unverified)') : t('参考答案','Suggested answer')}
          {' · '}{String.fromCharCode(65 + item.answerIndex)}. {renderInlineCardText(item.options[item.answerIndex]!)}</strong>
      </>}
  </section>;
}

export const QuizCard = memo(function QuizCard(props: QuizCardProps) {
  useLanguage();
  // Keep the current question in view when just its answer or text changes.
  const [activeIdx, setActiveIdx] = useState(0);
  const { bookId, chapterId, nodeId, turnId, version, examReview } = props.quizContext ?? {};
  const key = `${bookId}/${chapterId}/${nodeId}/${turnId}/${version}/${props.rawJson}`;
  if (examReview) return <WorkedExamples key={key} {...props}/>;
  return (
    <QuizQuestions
      key={key}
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
        if (!result?.attempt?.id) throw new Error(t('未收到保存确认。', 'Save not confirmed.'));
        reviewSkipped = !!result.attempt.reviewSkipped;
      } catch (error) {
        update({ status: 'failed', selected, message: error instanceof ApiError ? error.message : undefined });
        return;
      }
    }
    update({ status: 'saved', selected, reviewSkipped });
    quizContext?.onSaved?.(current.hash, selected, selected === current.answerIndex, current.answerIndex);
  }

  const safeIdx = Math.min(activeIdx, items.length - 1);
  const work = useChoiceWork(safeIdx, items[safeIdx]?.guide);

  if (deferRender) {
    return (
      <div className="study-card study-card--skeleton" aria-label={t('正在生成随堂小测', 'Creating quiz')}>
        <div className="study-card__head">
          <span className="study-card__label">
            <HelpCircle size={13} /> {t('正在准备随堂小测…', 'Preparing quiz…')}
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
  const conflict = current.conflict ?? quizConflict(current) ?? (current.check?.status === 'conflict'
    ? current.check.reason || t('两份解答不一致。', 'The two solutions disagree.')
    : undefined);
  const correctLetter = String.fromCharCode(65 + correctIndex);

  return (
    <div className="study-card study-card--quiz" role="region" aria-label={t('随堂互动小测', 'Interactive quiz')}>
      <div className="study-card__head">
        <span className="study-card__label">
          <HelpCircle size={13} /> {t('随堂小测', 'Quiz')}{items.length > 1 ? ` · ${safeIdx + 1} / ${items.length}` : ''}
        </span>
        <div className="study-card__tools">
          {current.hint && !answered && (
            <button
              type="button"
              className="study-card__tool-btn"
              onClick={() => setHintOpenByIdx((prev) => ({ ...prev, [safeIdx]: !prev[safeIdx] }))}
            >
              <Lightbulb size={12} />
              <span>{hintOpenByIdx[safeIdx] ? t('隐藏提示', 'Hide hint') : t('提示', 'Hint')}</span>
            </button>
          )}
          {answered && (
            <button
              type="button"
              className="study-card__tool-btn"
              onClick={() => { work.reset(); setHintOpenByIdx(prev => ({ ...prev, [safeIdx]: false })); setAnswers(prev => ({ ...prev, [safeIdx]: null })); }}
            >
              <RotateCcw size={12} />
              <span>{t('重做', 'Try again')}</span>
            </button>
          )}
        </div>
      </div>

      <ChoiceExercise question={current.question} options={current.options} work={work}
        guide={conflict || corrected ? undefined : work.guide}
        loadGuide={quizContext?.ready && !corrected ? signal => {
          if (quizContext.requireModel?.(t('读题引导', 'Reading guide')) === false) return;
          return api.readQuiz(quizContext.bookId, quizContext.chapterId, quizContext.nodeId,
            {from:quizContext.version ?? 1, turnId:quizContext.turnId, questionHash:current.hash}, signal);
        } : undefined}
        selected={chosen} correct={correctIndex}
        disabled={saving || !!conflict || !!quizContext?.busy || quizContext?.ready === false}
        onChoose={handleSelectOption}>
        {current.hint && hintOpenByIdx[safeIdx] && !answered && (
          <div className="study-quiz__hint">{t('提示：', 'Hint · ')}{renderInlineCardText(current.hint)}</div>
        )}

        {conflict && <QuizConflictPanel key={current.hash} reason={quizCheckMessage(conflict)} item={current} context={quizContext} />}
        {!conflict && current.check?.status === 'unverified' && <div className="quiz-check-state" role="status" title={current.check.reason && quizCheckMessage(current.check.reason)}>{t('未完成核验，仍可作答', 'Unverified · You can still answer')}</div>}
        {!conflict && current.check?.status === 'confirmed' && <div className="quiz-check-state">{t('答案由你确认', 'Answer key confirmed')}</div>}
        {quizContext?.ready === false && <div role="status" className="quiz-check-state">{t('讲解尚未完成，暂不判分', 'Grading starts when the lesson is complete.')}</div>}
      </ChoiceExercise>

      {saving && <div className="study-quiz__hint" role="status">{t('正在保存作答…', 'Saving answer…')}</div>}
      {answer?.status === 'failed' && (
        <div className="inline-alert inline-alert--error" role="alert">
          <span>{answer.message
            ? t(`作答未保存。${answer.message}`, `Answer not saved. ${answer.message}`)
            : t('作答未保存。请检查本地服务后重试。', 'Answer not saved. Check the local service and try again.')}</span>
          <button type="button" className="btn btn--ghost btn--xs" onClick={() => void handleSelectOption(answer.selected)}>
            <RotateCcw size={12} /> {t('重试保存', 'Retry save')}
          </button>
        </div>
      )}

      {answered && (
        <div className={`study-quiz__explain${isCorrect ? ' is-correct' : ' is-wrong'}`}>
          <strong>
            {corrected || (history && conflict)
              ? isCorrect ? t('当时答对了', 'Correct at the time') : t(`当时记录的答案是 ${correctLetter}`, `The answer key was ${correctLetter} at the time`)
              : isCorrect ? t('答对了', 'Correct') : t(`正确答案是 ${correctLetter}`, `The correct answer is ${correctLetter}`)}
            {!isCorrect && quizContext && answer?.status === 'saved' && !answer.reviewSkipped && (
              <span className="study-quiz__fsrs-tag"> · {t('已加入复习', 'Added to review')}</span>
            )}
          </strong>
          <p>{corrected || (history && conflict)
            ? t('这里显示的是当时保存的作答记录。', 'This is the answer saved at the time.')
            : renderInlineCardText(current.explanation || t('正确答案如上所示。', 'The correct answer is shown above.'))}</p>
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
              {t(`第 ${idx + 1} 题`, `Q${idx + 1}`)}
            </button>
          ))}
        </div>
      )}
      {unparsed.length > 0 && (
        <details className="study-quiz__hint">
          <summary>{t('查看无法判分的原题', 'View original ungraded questions')}</summary>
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
        const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : t('思考与揭晓', 'Think and reveal');
        return { label, title, prompt, answer };
      }
    }
  } catch {
    // Graceful non-JSON fallback: title / prompt separated by `---` from answer
    const parts = trimmed.split(/\n---+\n/);
    if (parts.length >= 2) {
      const headLines = parts[0]!.trim().split('\n');
      const title = headLines[0]?.trim() || t('先想一想', 'Think it through');
      const prompt = headLines.slice(1).join('\n').trim() || undefined;
      const answer = parts.slice(1).join('\n---\n').trim();
      if (answer) return { label: t('思考与揭晓', 'Think and reveal'), title, prompt, answer };
    }
  }
  return null;
}

export const RevealCard = memo(function RevealCard({
  rawText,
  deferRender,
  examReview,
}: {
  rawText: string;
  examReview?: boolean;
  deferRender?: boolean;
}) {
  const language = useLanguage();
  const payload = useMemo(() => (deferRender ? null : parseRevealPayload(rawText)), [rawText, deferRender, language]);
  const [revealed, setRevealed] = useState(false);

  if (examReview) {
    if (deferRender) return null;
    if (!payload) return <pre className="study-diagram__source">{rawText}</pre>;
    const title = workedTitle(payload.title);
    return <section className="study-card worked-example">
      <div className="study-card__head"><span className="study-card__label">{t('例题讲解','Worked example')}</span></div>
      {title && renderRevealParagraphs(title)}
      {payload.prompt && renderRevealParagraphs(payload.prompt)}
      <div className="worked-example__reason">{renderRevealParagraphs(payload.answer)}</div>
    </section>;
  }

  if (deferRender) {
    return (
      <div className="study-card study-card--skeleton" aria-label={t('正在整理思考提示', 'Preparing prompt')}>
        <div className="study-card__head">
          <span className="study-card__label">
            <Lightbulb size={13} /> {t('正在整理思考提示…', 'Preparing prompt…')}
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
        <span>{revealed ? t('收起解析', 'Hide explanation') : t('点击揭晓答案', 'Reveal answer')}</span>
      </button>

      {revealed && (
        <div className="study-reveal__answer">
          {renderRevealParagraphs(payload.answer)}
        </div>
      )}
    </div>
  );
});
