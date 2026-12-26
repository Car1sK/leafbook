import { t, useLanguage } from '../lib/language';
import { useEffect, useState } from 'react';
import { Check, Compass, Loader2, Sparkles, X } from 'lucide-react';
import { api } from '../lib/api';
import { useEscapeStack } from '../lib/useEscapeStack';
import type { Book, DiagnosticQuestion } from '../types';

interface DiagnosticAdaptModalProps {
  book: Book;
  open: boolean;
  onUpdated: (book: Book) => void;
  onToast: (message: string) => void;
  onClose: () => void;
}

export function DiagnosticAdaptModal({
  book,
  open,
  onUpdated,
  onToast,
  onClose,
}: DiagnosticAdaptModalProps) {
  const language = useLanguage();
  const [questions, setQuestions] = useState<DiagnosticQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [userNote, setUserNote] = useState('');
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [adapting, setAdapting] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | Parameters<typeof t> | null>(null);

  const dialogRef = useEscapeStack(open, onClose, 38);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSummary(null);
  }, [open]);

  if (!open) return null;

  async function handleGenerateQuestions() {
    setLoadingQuestions(true);
    setError(null);
    setSummary(null);
    try {
      const res = await api.generateDiagnosticQuestions({
        title: book.title,
        background: book.background,
        goal: book.goal,
        bookId: book.id,
      });
      setQuestions(res.questions);
      setAnswers({});
    } catch (err) {
      setError(err instanceof Error ? err.message : ['生成摸底题失败，请重试。', 'Couldn’t create the placement quiz. Try again.']);
    } finally {
      setLoadingQuestions(false);
    }
  }

  async function handleApplyAdapt(e: React.FormEvent) {
    e.preventDefault();
    const answeredList = questions
      .filter((q) => answers[q.id] !== undefined)
      .map((q) => {
        const idx = answers[q.id]!;
        return {
          questionId: q.id,
          question: q.question,
          topicTag: q.topicTag,
          selectedIndex: idx,
          selectedText: q.options[idx] ?? '',
        };
      });

    if (answeredList.length === 0 && !userNote.trim()) {
      setError(['请先勾选摸底题选项，或写一句你想调整的学习重点。', 'Answer at least one question or describe what you’d like to focus on.']);
      return;
    }

    setAdapting(true);
    setError(null);
    try {
      const res = await api.adaptOutline(book.id, {
        ...(answeredList.length > 0 ? { diagnosticAnswers: answeredList, questions } : {}),
        ...(userNote.trim() ? { userNote: userNote.trim() } : {}),
      });
      onUpdated(res.book);
      setSummary(res.summary);
      onToast(t('目录已无损调整，所有已学内容完整保留。', 'Outline updated. All your previous lessons are intact.'));
    } catch (err) {
      setError(err instanceof Error ? err.message : ['自适应调整目录失败。', 'Couldn’t update the outline.']);
    } finally {
      setAdapting(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('摸底与调整路线', 'Placement quiz and study path')}>
      <div className="modal-card diagnostic-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h3>
              <Compass size={16} /> {t('摸底并调整路线', 'Adjust your study path')}
            </h3>
            <p className="modal-sub">
              {language === 'en'
                ? <>Skip the basics you know and focus on weaker areas. <strong>All your study notes are kept.</strong></>
                : <>跳过你已掌握的基础章节、补强薄弱部分；<strong>不会删除</strong>任何已生成的学习笔记。</>}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('关闭弹窗', 'Close dialog')}>
            <X size={16} />
          </button>
        </div>

        <form className="diagnostic-modal__body" onSubmit={handleApplyAdapt}>
          {error && <div className="inline-alert inline-alert--error">{typeof error === 'string' ? error : t(...error)}</div>}
          {summary && (
            <div className="inline-alert inline-alert--ok">
              <Check size={14} /> {summary}
            </div>
          )}

          {questions.length === 0 ? (
            <div className="diagnostic-modal__intro">
              <p>{t('先做 3 道摸底题定位基础，也可以直接在下方写明你想调整的方向（如：“已熟悉基础语法，想重点补实战架构”）。', 'Take a 3-question quiz or describe what you want to change below. For example, “I know basic syntax and want to focus on real-world architecture.”')}</p>
              <button
                type="button"
                className="btn btn--soft"
                disabled={loadingQuestions}
                onClick={() => void handleGenerateQuestions()}
              >
                {loadingQuestions ? (
                  <>
                    <Loader2 size={14} className="spin" /> {t('正在出 3 道摸底题…', 'Preparing 3 questions…')}
                  </>
                ) : (
                  <>
                    <Sparkles size={14} /> {t('生成 3 道摸底题', 'Create a 3-question quiz')}
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="diagnostic-modal__questions">
              {questions.map((q, idx) => (
                <div key={q.id} className="diagnostic-q">
                  <div className="diagnostic-q__head">
                    <span className="diagnostic-q__tag">{q.topicTag}</span>
                    <span className="diagnostic-q__num">
                      {idx + 1} / {questions.length}
                    </span>
                  </div>
                  <div className="diagnostic-q__title">{q.question}</div>
                  <div className="diagnostic-q__opts">
                    {q.options.map((opt, optIdx) => {
                      const active = answers[q.id] === optIdx;
                      return (
                        <button
                          key={optIdx}
                          type="button"
                          className={`diagnostic-opt${active ? ' is-active' : ''}`}
                          onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: optIdx }))}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="field-group">
            <label htmlFor="adapt-note">{t('补充调整说明（选填）', 'What would you like to change? (optional)')}</label>
            <input
              id="adapt-note"
              type="text"
              placeholder={t('例如：跳过基础安装，在状态机之后加一章实战排错…', 'Skip setup and add a hands-on troubleshooting chapter after state machines…')}
              value={userNote}
              onChange={(e) => setUserNote(e.target.value)}
            />
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              {summary ? t('完成', 'Done') : t('取消', 'Cancel')}
            </button>
            <button type="submit" className="btn btn--primary" disabled={adapting}>
              {adapting ? (
                <>
                  <Loader2 size={14} className="spin" /> {t('正在调整目录…', 'Updating outline…')}
                </>
              ) : (
                <>
                  <Sparkles size={14} /> {t('应用调整', 'Apply changes')}
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
