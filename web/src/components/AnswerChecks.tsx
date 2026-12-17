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
  const [picking, setPicking] = useState(false);
  const [index, setIndex] = useState<number>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const locked = pending || context?.busy || context?.ready === false;
  async function change(edit: QuizEdit) {
    if (!context?.onEdit || locked) return;
    if (edit.action === 'replace' && context.requireModel?.('重出此题') === false) return;
    setPending(true);
    setError('');
    try {
      await context.onEdit(edit);
      setPicking(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : '暂时无法更新，已保留原题。');
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="quiz-conflict">
      <div className="quiz-conflict__title" role="status">
        <AlertCircle size={15} />
        答案存疑，暂不判分
      </div>
      <details>
        <summary>查看分歧与原解析</summary>
        <p>{reason}</p>
        <p>
          原先标注 {String.fromCharCode(65 + item.answerIndex)} · {renderInlineCardText(item.explanation)}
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
            {pending ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}重出此题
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
            {picking ? '取消确认' : '手动确认答案'}
          </button>
        </div>
      )}
      {picking && (
        <div className="quiz-conflict__picker">
          <div>选择你核实过的正确选项。确认后保留旧版，重新作答。</div>
          <div className="check-actions">
            {item.options.map((_, i) => (
              <button
                key={i}
                type="button"
                disabled={locked}
                aria-pressed={i === index}
                aria-label={'选 ' + String.fromCharCode(65 + i)}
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
                确认选 {String.fromCharCode(65 + index)}
              </button>
            )}
          </div>
        </div>
      )}
      {error && <div role="alert">{error}</div>}
    </div>
  );
}

const labels = {
  clear: '核对未发现明确冲突',
  corrected: '已局部修正',
  deduction: '仅核对了文内推导',
  conflict: '需要核对',
  uncertain: '依据不足',
  unverified: '未完成核验',
};
export function LessonChecks({ context, streaming }: { context: QuizPersistenceContext; streaming: boolean }) {
  const [manual, setManual] = useState<LessonNote>();
  const [busy, setBusy] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  const check = async () => {
    if (ctrl.current || context.busy || context.requireModel?.('核对出处与推导') === false) return;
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
        setManual({ status: 'unverified', name: '本段', reason: e instanceof Error ? e.message : '请稍后重试。' });
    } finally {
      ctrl.current = null;
      setBusy(false);
    }
  };
  if (streaming)
    return context.checking ? (
      <div className="lesson-check" role="status">
        <Loader2 className="spin" size={14} />
        {context.checking === 'quiz' ? '正在核对小测答案…' : '正在核对推导与出处…'}
      </div>
    ) : null;
  if (context.ready === false) return null;
  const checks = context.quality?.review ?? [];
  const notes = checks.filter(n => n.status !== 'clear');
  if (!context.allowCheck && !checks.length) return null;
  return (
    <div className="lesson-check">
      {checks.length > 0 && notes.length === 0 && (
        <span className="lesson-check__pass">
          <Check size={13} />
          已独立核对
        </span>
      )}
      {notes.map((n, i) => (
        <div key={i} className={n.status === 'corrected' || n.status === 'deduction' ? '' : 'lesson-check__warn'}>
          {n.name} · {labels[n.status]}
          {n.reason ? '。' + n.reason : ''}
        </div>
      ))}
      {manual && (
        <div
          role="status"
          className={manual.status === 'clear' || manual.status === 'deduction' ? '' : 'lesson-check__warn'}
        >
          {labels[manual.status]}
          {manual.reason ? '。' + manual.reason : ''}
        </div>
      )}
      {(context.allowCheck || notes.some(n => n.status !== 'deduction')) && (
        <button
          type="button"
          disabled={busy || context.busy}
          className="link-btn"
          title="使用当前模型核对这段正文及其引用的原文，不改变原稿"
          onClick={() => void check()}
        >
          {busy ? <Loader2 size={14} className="spin" /> : <SearchCheck size={14} />}
          {busy ? '正在核对…' : manual ? '重新核对' : '核对出处与推导'}
        </button>
      )}
    </div>
  );
}
