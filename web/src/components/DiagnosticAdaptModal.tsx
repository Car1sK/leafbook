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
  const [questions, setQuestions] = useState<DiagnosticQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [userNote, setUserNote] = useState('');
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [adapting, setAdapting] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEscapeStack(open, onClose, 38);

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
      setError(err instanceof Error ? err.message : '生成摸底题失败，请重试。');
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
      setError('请先勾选摸底题选项，或写一句你想调整的学习重点。');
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
      onToast('目录已无损调整，所有已学内容完整保留。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '自适应调整目录失败。');
    } finally {
      setAdapting(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="摸底与调整路线">
      <div className="modal-card diagnostic-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h3>
              <Compass size={16} /> 摸底并调整路线
            </h3>
            <p className="modal-sub">
              跳过你已掌握的基础章节、补强薄弱部分；<strong>不会删除</strong>任何已生成的学习笔记。
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭弹窗">
            <X size={16} />
          </button>
        </div>

        <form className="diagnostic-modal__body" onSubmit={handleApplyAdapt}>
          {error && <div className="inline-alert inline-alert--error">{error}</div>}
          {summary && (
            <div className="inline-alert inline-alert--ok">
              <Check size={14} /> {summary}
            </div>
          )}

          {questions.length === 0 ? (
            <div className="diagnostic-modal__intro">
              <p>先做 3 道摸底题定位基础，也可以直接在下方写明你想调整的方向（如：“已熟悉基础语法，想重点补实战架构”）。</p>
              <button
                type="button"
                className="btn btn--soft"
                disabled={loadingQuestions}
                onClick={() => void handleGenerateQuestions()}
              >
                {loadingQuestions ? (
                  <>
                    <Loader2 size={14} className="spin" /> 正在出 3 道摸底题…
                  </>
                ) : (
                  <>
                    <Sparkles size={14} /> 生成 3 道摸底题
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
            <label htmlFor="adapt-note">补充调整说明（选填）</label>
            <input
              id="adapt-note"
              type="text"
              placeholder="例如：跳过基础安装，在状态机之后加一章实战排错…"
              value={userNote}
              onChange={(e) => setUserNote(e.target.value)}
            />
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              {summary ? '完成' : '取消'}
            </button>
            <button type="submit" className="btn btn--primary" disabled={adapting}>
              {adapting ? (
                <>
                  <Loader2 size={14} className="spin" /> 正在调整目录…
                </>
              ) : (
                <>
                  <Sparkles size={14} /> 应用调整
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
