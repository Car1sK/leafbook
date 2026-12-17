import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  Eye,
  Loader2,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import { renderExplicitMath, renderInlineCardText } from '../lib/cardMath';
import { useEscapeStack } from '../lib/useEscapeStack';
import type { ReviewCardItem } from '../types';

interface ReviewSessionModalProps {
  open: boolean;
  bookId?: string;
  onJumpToNode?: (target: { bookId: string; chapterId: string; nodeId: string }) => void;
  onSessionChange?: () => void;
  onClose: () => void;
}

const RATINGS: Array<{ value: 1 | 2 | 3 | 4; label: string; hint: string; tone: string }> = [
  { value: 1, label: '没想起', hint: '稍后重来', tone: 'again' },
  { value: 2, label: '有点卡', hint: '缩短间隔', tone: 'hard' },
  { value: 3, label: '记住了', hint: '正常推进', tone: 'good' },
  { value: 4, label: '太简单', hint: '拉长间隔', tone: 'easy' },
];

export function ReviewSessionModal(props: ReviewSessionModalProps) {
  return props.open ? <ReviewSession key={props.bookId} {...props} /> : null;
}

function ReviewSession({
  bookId,
  onJumpToNode,
  onSessionChange,
  onClose,
}: ReviewSessionModalProps) {
  const [loading, setLoading] = useState(true);
  const [cards, setCards] = useState<ReviewCardItem[]>([]);
  const [deferredCount, setDeferredCount] = useState(0);
  const [completedToday, setCompletedToday] = useState(0);
  const [dailyCap, setDailyCap] = useState(10);
  const [totalCards, setTotalCards] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [pickedQuizIdx, setPickedQuizIdx] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEscapeStack(true, onClose, 40);

  async function loadDue() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getDueReviews(bookId ? { bookId } : undefined);
      setCards(res.cards);
      setDeferredCount(res.deferredCount);
      setCompletedToday(res.completedToday);
      setDailyCap(res.dailyCap);
      setTotalCards(res.totalCards);
      setRevealed(false);
      setPickedQuizIdx(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载今日复习队列失败。');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDue();
  }, [bookId]);

  const current = cards[0] ?? null;
  const isQuizCard = Boolean(current?.cardType === 'quiz' && current.prompt.options && current.prompt.options.length >= 2);

  async function handleRate(rating: 1 | 2 | 3 | 4) {
    if (!current || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await api.rateReviewCard(current.id, rating);
      if (result?.card?.id !== current.id) throw new Error('未收到评分确认，请重试。');
      setCards((prev) => prev.slice(1));
      if (!current.ratedToday) setCompletedToday((c) => c + 1);
      setRevealed(false);
      setPickedQuizIdx(null);
      onSessionChange?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存复习评分失败。');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-backdrop review-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="今日复习">
      <div className="modal-card review-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h3>
              <Sparkles size={16} /> 今日复习
            </h3>
            <p className="modal-sub">
              每日上限 {dailyCap} 题，已完成 {completedToday} 题
              {deferredCount > 0 ? ` · 其余 ${deferredCount} 张已自动顺延，不堆复习债` : ''}
            </p>
          </div>
          <div className="review-modal__header-actions">
            {totalCards > 0 && (
              <a
                className="btn btn--ghost btn--xs"
                href={api.exportAnkiTsvUrl(bookId)}
                download
                title="导出为 Anki 可直接导入的 TSV 卡片"
              >
                <Download size={12} /> 导出 Anki
              </a>
            )}
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭复习">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="review-modal__body">
          {error && <div className="inline-alert inline-alert--error">{error}</div>}

          {loading ? (
            <div className="review-modal__empty">
              <Loader2 size={20} className="spin" />
              <span>正在准备今日复习卡片…</span>
            </div>
          ) : error && !current ? (
            <button type="button" className="btn btn--soft btn--sm" onClick={() => void loadDue()}>
              重新加载
            </button>
          ) : !current ? (
            <div className="review-modal__empty">
              <CheckCircle2 size={32} className="review-modal__done-icon" />
              <h4>{totalCards === 0 ? '还没有进入复习队列的知识点' : '今日复习已完成！'}</h4>
              <p>
                {totalCards === 0
                  ? '深学和速查书中的错题、复述和已掌握内容会自动加入这里；复习模式仅保留书内记录。'
                  : deferredCount > 0
                    ? `今日已达 ${dailyCap} 题上限，剩余 ${deferredCount} 张已自动顺延到明天，可放心继续读新章节。`
                    : '到期的知识点都已巩固完毕，继续读下一章吧。'}
              </p>
              <button type="button" className="btn btn--primary btn--sm" onClick={onClose}>
                返回继续学习
              </button>
            </div>
          ) : (
            <div className="review-card">
              <div className="review-card__meta">
                <span className="review-card__book">
                  <BookOpen size={12} /> 《{current.bookTitle}》
                  {current.chapterTitle ? ` · ${current.chapterTitle}` : ''}
                </span>
                <span className="review-card__counter">还剩 {cards.length} 题</span>
              </div>

              {(!isQuizCard || revealed) && <div className="review-card__concept">{renderExplicitMath(current.concept)}</div>}

              {revealed && current.misconception && (
                <div className="review-card__misconception">
                  <AlertTriangle size={13} />
                  <span>上次易错点：{renderInlineCardText(current.misconception)}</span>
                </div>
              )}

              <div className="review-card__question">{renderInlineCardText(current.prompt.question)}</div>

              {isQuizCard && current.prompt.options ? (
                <div className="study-quiz__options">
                  {current.prompt.options.map((opt, idx) => {
                    const answered = pickedQuizIdx !== null;
                    const isRight = idx === current.prompt.correctIndex;
                    const isPicked = pickedQuizIdx === idx;
                    const stateClass = !answered
                      ? ''
                      : isRight
                        ? ' is-correct'
                        : isPicked
                          ? ' is-wrong'
                          : ' is-dim';
                    return (
                      <button
                        key={idx}
                        type="button"
                        className={`study-quiz__option${stateClass}`}
                        disabled={answered}
                        onClick={() => {
                          setPickedQuizIdx(idx);
                          setRevealed(true);
                        }}
                      >
                        <span className="study-quiz__letter">{String.fromCharCode(65 + idx)}</span>
                        <span className="study-quiz__opt-text">{renderInlineCardText(opt)}</span>
                        {answered && isRight && <CheckCircle2 size={15} className="study-quiz__mark is-correct" />}
                        {answered && isPicked && !isRight && <XCircle size={15} className="study-quiz__mark is-wrong" />}
                      </button>
                    );
                  })}
                </div>
              ) : !revealed ? (
                <button
                  type="button"
                  className="btn btn--soft review-card__reveal-btn"
                  onClick={() => setRevealed(true)}
                >
                  <Eye size={14} /> 先自己回忆一下，点击核对要点
                </button>
              ) : null}

              {revealed && (
                <div className="review-card__answer">
                  {current.prompt.answer && (
                    <p>
                      <strong>参考要点：</strong>
                      {renderInlineCardText(current.prompt.answer)}
                    </p>
                  )}
                  {current.prompt.explanation && (
                    <p className="review-card__explain">{renderInlineCardText(current.prompt.explanation)}</p>
                  )}
                </div>
              )}

              <div className="review-card__actions">
                {revealed ? (
                  <div className="review-card__ratings">
                    {RATINGS.map((r) => (
                      <button
                        key={r.value}
                        type="button"
                        className={`review-rate-btn review-rate-btn--${r.tone}`}
                        disabled={submitting}
                        onClick={() => void handleRate(r.value)}
                      >
                        <strong>{r.label}</strong>
                        <span>{r.hint}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="review-card__tip">先作答或查看要点，再选择掌握程度</span>
                )}

                {onJumpToNode && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--xs"
                    onClick={() => {
                      onJumpToNode({
                        bookId: current.bookId,
                        chapterId: current.chapterId,
                        nodeId: current.nodeId,
                      });
                      onClose();
                    }}
                  >
                    跳回原书节点
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
