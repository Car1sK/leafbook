import { t, useLanguage } from '../lib/language';
import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Loader2, RefreshCw, SearchCheck } from 'lucide-react';
import type { LessonNote } from '../types';
import type { QuizEdit, QuizPersistenceContext } from './StudyBlocks';
import type { ParsedQuizItem } from '../../../server/src/shared/quiz';
import { renderInlineCardText } from '../lib/cardMath';
import { api } from '../lib/api';
import '../styles/answer-checks.css';

export function QuizConflictPanel({
  reason,
  item,
  context,
}: {
  reason: string;
  item: ParsedQuizItem & { hash: string };
  context?: QuizPersistenceContext;
}) {
  useLanguage();
  const [picking, setPicking] = useState(false);
  const [index, setIndex] = useState<number>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | Parameters<typeof t> | null>(null);
  const locked = pending || context?.busy || context?.ready === false;
  async function change(edit: QuizEdit) {
    if (!context?.onEdit || locked) return;
    if (edit.action === 'replace' && context.requireModel?.(t('重出此题', 'Replace question')) === false) return;
    setPending(true);
    setError(null);
    try {
      await context.onEdit(edit);
      setPicking(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : ['暂时无法更新，已保留原题。', 'Couldn’t update this question. The original is unchanged.']);
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="quiz-conflict">
      <div className="quiz-conflict__title" role="status">
        <AlertCircle size={15} />
        {t('答案存疑，暂不判分', 'Answer in dispute · Grading paused')}
      </div>
      <details>
        <summary>{t('查看分歧与原解析', 'See the conflict and original explanation')}</summary>
        <p>{reason}</p>
        <p>
          {t(`原先标注 ${String.fromCharCode(65 + item.answerIndex)}`, `Original answer ${String.fromCharCode(65 + item.answerIndex)}`)} · {renderInlineCardText(item.explanation || t('正确答案如上所示。', 'The answer is shown above.'))}
        </p>
      </details>
      {context?.onEdit && (
        <div className="check-actions">
          <button
            type="button"
            className="link-btn"
            disabled={locked}
            onClick={() => void change({ action: 'replace', questionHash: item.hash })}
          >
            {pending ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}{t('重出此题', 'Replace question')}
          </button>
          <button
            type="button"
            className="link-btn"
            disabled={locked}
            onClick={() => {
              setIndex(undefined);
              setPicking(!picking);
            }}
          >
            {picking ? t('取消确认', 'Cancel') : t('手动确认答案', 'Set correct answer')}
          </button>
        </div>
      )}
      {picking && (
        <div className="quiz-conflict__picker">
          <div>{t('选择你核实过的正确选项。确认后保留旧版，重新作答。', 'Choose the answer you’ve verified. After you confirm, the old version is kept and you can answer again.')}</div>
          <div className="check-actions">
            {item.options.map((_, i) => (
              <button
                key={i}
                type="button"
                disabled={locked}
                aria-pressed={i === index}
                aria-label={t(`选 ${String.fromCharCode(65 + i)}`, `Select ${String.fromCharCode(65 + i)}`)}
                onClick={() => setIndex(i)}
              >
                {String.fromCharCode(65 + i)}
              </button>
            ))}
            {index !== undefined && (
              <button
                type="button"
                className="primary-btn"
                disabled={locked}
                onClick={() => void change({ action: 'confirm', questionHash: item.hash, index })}
              >
                {t(`确认选 ${String.fromCharCode(65 + index)}`, `Confirm ${String.fromCharCode(65 + index)}`)}
              </button>
            )}
          </div>
        </div>
      )}
      {error && <div role="alert">{typeof error === 'string' ? error : t(...error)}</div>}
    </div>
  );
}

export function LessonChecks({ context, streaming }: { context: QuizPersistenceContext; streaming: boolean }) {
  useLanguage();
  const labels = {
    clear: t('核对未发现明确冲突', 'No clear conflicts found'),
    corrected: t('已改写，仍需核对', 'Revised · Check again'),
    deduction: t('仅核对了文内推导', 'Only the reasoning was checked'),
    conflict: t('需要核对', 'Needs review'),
    uncertain: t('依据不足', 'Insufficient evidence'),
    unverified: t('未完成核验', 'Verification incomplete'),
  };
  const [manual, setManual] = useState<Pick<LessonNote, 'status'> & { reason?: string | Parameters<typeof t> }>();
  const [busy, setBusy] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  const check = async () => {
    if (ctrl.current || context.busy || context.requireModel?.(t('核对出处与推导', 'Check sources and reasoning')) === false) return;
    const controller = new AbortController();
    ctrl.current = controller;
    setBusy(true);
    try {
      const { note } = await api.checkAnswer(
        context.bookId,
        context.chapterId,
        context.nodeId,
        { from: context.version ?? 1, turnId: context.turnId },
        controller.signal,
      );
      if (!controller.signal.aborted) setManual(note);
    } catch (e) {
      if (!controller.signal.aborted)
        setManual({ status: 'unverified', reason: e instanceof Error ? e.message : ['请稍后重试。', 'Try again later.'] });
    } finally {
      ctrl.current = null;
      setBusy(false);
    }
  };
  if (streaming)
    return context.checking ? (
      <div className="lesson-check" role="status">
        <Loader2 className="spin" size={14} />
        {context.checking === 'quiz' ? t('正在核对小测答案…', 'Checking quiz answers…') : t('正在核对推导与出处…', 'Checking reasoning and sources…')}
      </div>
    ) : null;
  if (context.ready === false) return null;
  const checks = context.quality?.review ?? [];
  const notes = checks.filter(n => n.status !== 'clear');
  if (!context.allowCheck && !checks.length) return null;
  const manualReason = Array.isArray(manual?.reason) ? t(...manual.reason) : manual?.reason;
  return (
    <div className="lesson-check">
      {checks.length > 0 && notes.length === 0 && (
        <span className="lesson-check__pass">
          <Check size={13} />
          {t('已独立核对', 'Independently checked')}
        </span>
      )}
      {notes.map((n, i) => (
        <div key={i} className={n.status === 'deduction' ? '' : 'lesson-check__warn'}>
          {n.name} · {labels[n.status]}
          {n.reason ? t(`。${n.reason}`, `. ${n.reason}`) : ''}
        </div>
      ))}
      {manual && (
        <div
          role="status"
          className={manual.status === 'clear' || manual.status === 'deduction' ? '' : 'lesson-check__warn'}
        >
          {labels[manual.status]}
          {manualReason ? t(`。${manualReason}`, `. ${manualReason}`) : ''}
        </div>
      )}
      {(context.allowCheck || notes.some(n => n.status !== 'deduction')) && (
        <button
          type="button"
          disabled={busy || context.busy}
          className="link-btn"
          title={t('使用当前模型核对这段正文及其引用的原文，不改变原稿', 'Use the current model to check this passage and its sources. The text stays unchanged.')}
          onClick={() => void check()}
        >
          {busy ? <Loader2 size={14} className="spin" /> : <SearchCheck size={14} />}
          {busy ? t('正在核对…', 'Checking…') : manual ? t('重新核对', 'Check again') : t('核对出处与推导', 'Check sources and reasoning')}
        </button>
      )}
    </div>
  );
}
