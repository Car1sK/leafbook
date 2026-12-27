import { useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Check, CheckCircle2, XCircle } from 'lucide-react';
import type { QuizGuide, ReadingStep } from '../../../server/src/shared/quiz-guide';
import { renderInlineCardText } from '../lib/cardMath';
import { t, useLanguage } from '../lib/language';
import '../styles/choice-exercise.css';

interface Work {
  reading: boolean;
  step: number;
  picks: Record<number, number>;
  excluded: number[];
}

// This is scratch work, scoped to a question in the current card. Only the
// final option calls the parent's grading / review handler.
export function useChoiceWork(id: string | number, guide?: QuizGuide) {
  const [work, setWork] = useState(() => new Map<string | number, Work>());
  const state: Work = work.get(id) ?? { reading: !!guide?.foreign, step: 0, picks: {}, excluded: [] };
  function update(change: Partial<Work>) {
    setWork(old => new Map(old).set(id, { ...(old.get(id) ?? state), ...change }));
  }
  function reset() {
    setWork(old => {
      const next = new Map(old);
      next.delete(id);
      return next;
    });
  }
  return { state, update, reset };
}

interface Props {
  work: ReturnType<typeof useChoiceWork>;
  question: string;
  options: string[];
  guide?: QuizGuide;
  selected?: number;
  correct?: number;
  disabled?: boolean;
  review?: boolean;
  onChoose: (index: number) => void;
  children?: ReactNode;
}

// Only split text nodes. A quote inside math, bold or code is shown separately,
// so an imperfect model span can never break the original typesetting.
function markedQuestion(question: string, steps: ReadingStep[], current: number, open: (i: number) => void) {
  const marked = new Set<number>();
  const content = renderInlineCardText(question).map((part, index) => {
    if (typeof part !== 'string') return part;
    const ranges = steps.map(({quote}, i) => ({i, quote, start:part.indexOf(quote)}))
      .filter(r => r.start >= 0).sort((a,b) => a.start - b.start);
    let cursor = 0;
    const segments: ReactNode[] = [];
    for (const {i, quote, start} of ranges) {
      marked.add(i);
      segments.push(part.slice(cursor, start), (
        <span key={index + '-' + i} role="button" tabIndex={0} className="read-phrase" aria-pressed={i === current}
          onClick={() => open(i)}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              open(i);
            }
          }}>{quote}</span>
      ));
      cursor = start + quote.length;
    }
    segments.push(part.slice(cursor));
    return segments;
  });
  return { content, marked };
}

export function ChoiceExercise({ work, question, options, guide, selected, correct, disabled, review, onChoose, children }: Props) {
  useLanguage();
  const { state, update } = work;
  const { step, picks, excluded } = state;
  const answered = selected !== undefined;
  const steps = guide?.steps ?? [];
  const active = !answered && state.reading ? steps[step] : undefined;
  const open = (i: number) => update({reading:true, step:i});
  const marked = active ? markedQuestion(question, steps, step, open) : undefined;
  const picked = picks[step];
  const match = active && picked !== undefined && active.options[picked] === active.answerText;
  const last = step === steps.length - 1;
  const feedback = selected === undefined ? undefined : guide?.feedback?.[selected];
  return (
    <>
      <div className={review ? 'review-card__question' : 'study-quiz__question'}>
        {marked ? marked.content : renderInlineCardText(question)}
      </div>
      {children}
      {guide && !answered && (
        <div className={'read-guide' + (active ? ' is-open' : '')}>
          <div className="read-guide__bar">
            {active ? (
              <>
                <span className="read-guide__label"><BookOpen size={14}/>{t('分步读题', 'Read in steps')}</span>
                <span className="read-guide__count">{step + 1} / {steps.length}</span>
                <button type="button" className="link-btn" onClick={() => update({reading:false})}>
                  {t('直接作答', 'Skip to question')}<ArrowRight size={13}/>
                </button>
              </>
            ) : (
              <button type="button" className="link-btn" onClick={() => open(step)}>
                <BookOpen size={14}/>{t('分步读题', 'Read in steps')}<ArrowRight size={13}/>
              </button>
            )}
          </div>
          {active && (
            <div role="group" aria-label={active.prompt} className="read-guide__body">
              {!marked?.marked.has(step) && <div className="read-guide__quote">{renderInlineCardText(active.quote)}</div>}
              <div className="read-guide__prompt">{renderInlineCardText(active.prompt)}</div>
              <div className="read-guide__choices">
                {active.options.map((option, i) => (
                  <button key={i} type="button" aria-pressed={i === picked} disabled={disabled}
                    className={i === picked ? (match ? 'is-match' : 'is-missed') : ''}
                    onClick={() => update({ picks:{...picks,[step]:i} })}>
                    {i === picked && (match ? <Check size={15}/> : <XCircle size={14}/>)}
                    <span>{renderInlineCardText(option)}</span>
                  </button>
                ))}
              </div>
              <div aria-live="polite">
                {picked !== undefined && (
                  <div className="read-guide__reason">
                    <strong>{match ? t('读对了。', 'That’s right. ') : t('再看这句。', 'Look again. ')}</strong>
                    {renderInlineCardText(active.why)}
                  </div>
                )}
              </div>
              <div className="read-guide__nav">
                {step > 0 && <button type="button" className="link-btn" onClick={() => open(step-1)}><ArrowLeft size={13}/>{t('上一步','Back')}</button>}
                <span>{t('读题不计分','Reading practice is ungraded')}</span>
                {picked !== undefined && <button type="button" className="primary-btn" disabled={disabled}
                  onClick={() => last ? update({reading:false}) : open(step+1)}>
                  {last ? t('去作答','Answer the question') : t('下一步','Next')}<ArrowRight size={14}/>
                </button>}
              </div>
            </div>
          )}
        </div>
      )}
      {!active && (
        <div className="study-quiz__options">
          {options.map((option, i) => {
            const letter = String.fromCharCode(65+i);
            const right = i === correct;
            const isOut = !answered && excluded.includes(i);
            const status = !answered ? '' : right ? ' is-correct' : i === selected ? ' is-wrong' : ' is-dim';
            const label = isOut ? t('恢复选项 ', 'Restore option ') : t('排除选项 ', 'Eliminate option ');
            return (
              <div className={'choice-row' + (isOut ? ' is-out' : '')} key={i}>
                <button type="button" disabled={answered || disabled || isOut} className={'study-quiz__option'+status}
                  onClick={() => onChoose(i)}>
                  <span className="study-quiz__letter">{letter}</span>
                  <span className="study-quiz__opt-text">{renderInlineCardText(option)}</span>
                  {answered && right && <CheckCircle2 size={15} className="study-quiz__mark is-correct" />}
                  {answered && !right && selected === i && <XCircle size={15} className="study-quiz__mark is-wrong" />}
                </button>
                {!answered && !disabled && <button type="button" className="choice-row__exclude"
                  aria-label={label+letter} title={label+letter} aria-pressed={isOut}
                  disabled={!isOut && excluded.length === options.length-1}
                  onClick={() => update({excluded:isOut ? excluded.filter(j=>j!==i) : [...excluded,i]})}>
                  {isOut ? t('恢复','Undo') : t('排除','Rule out')}
                </button>}
              </div>
            );
          })}
        </div>
      )}
      {answered && feedback && selected !== correct && (
        <div className="read-miss">
          <strong>{t('你选了 ', 'You chose ')}{String.fromCharCode(65+selected)}</strong>
          <span>{renderInlineCardText(feedback)}</span>
        </div>
      )}
    </>
  );
}
