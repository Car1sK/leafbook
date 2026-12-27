import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Check, CheckCircle2, ChevronDown, ChevronUp, ListFilter, Quote, XCircle } from 'lucide-react';
import { ApiError } from '../lib/api';
import { extendQuizGuide, type QuizGuide, type ReadingPoint, type ReadingStep } from '../../../server/src/shared/quiz-guide';
import { renderInlineCardText } from '../lib/cardMath';
import { t, useLanguage } from '../lib/language';
import '../styles/choice-exercise.css';

interface Work {
  extra?: QuizGuide;
  pointsOpen?: boolean;
  source?: number;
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
      const extra = old.get(id)?.extra;
      if (extra) next.set(id, { extra, reading: extra.foreign, step: 0, picks: {}, excluded: [] });
      else next.delete(id);
      return next;
    });
  }
  return { id, state, update, reset, guide: state.extra ?? guide };
}

interface Props {
  work: ReturnType<typeof useChoiceWork>;
  question: string;
  options: string[];
  guide?: QuizGuide;
  loadGuide?: LoadGuide;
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

type LoadGuide = (signal: AbortSignal) => Promise<{ guide: QuizGuide }> | undefined;

export function RequestReading({load, guide, onReady}: {
  load: LoadGuide; guide?: QuizGuide; onReady: (guide: QuizGuide) => void;
}) {
  const controller = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => controller.current?.abort(), []);

  async function request() {
    if (controller.current) return;
    const ctrl = new AbortController();
    controller.current = ctrl;
    setError('');
    setLoading(true);
    try {
      const result = await load(ctrl.signal);
      if (!result || ctrl.signal.aborted) return;
      const combined = extendQuizGuide(guide, result.guide);
      if (combined) onReady(combined);
      else setError(t('这次没能补全读题引导，原题已保留。', 'Could not complete the reading guide. The original question is unchanged.'));
    } catch (e) {
      if (!ctrl.signal.aborted) setError(e instanceof ApiError ? e.message : t('暂时无法加载读题引导，原题已保留。','Could not load the reading guide. The original question is unchanged.'));
    } finally {
      controller.current = null;
      setLoading(false);
    }
  }
  return <>
    <button type="button" className="link-btn request-reading"
      title={t('将本题题干和选项发给当前模型，只在这次阅读中使用。','Send the question and options to your model for this reading session.')}
      onClick={() => loading ? controller.current?.abort() : void request()}>
      {loading ? t('正在整理 · 取消','Preparing guide · Cancel')
        : guide?.points ? t('用 AI 分步读题','Read in steps with AI') : t('用 AI 整理要点','Summarize with AI')}
    </button>
    {error && <div role="alert" className="study-quiz__hint">{error}</div>}
  </>;
}

export function KeyInformation({work, points, expanded}: {
  work: Props['work']; points: ReadingPoint[]; expanded: boolean;
}) {
  const {state, update} = work;
  const open = state.pointsOpen ?? expanded;
  const labels = {goal:t('问什么', 'Goal'), given:t('已知', 'Given'), constraint:t('限制', 'Limits')};
  return <div className="read-points">
    <button type="button" aria-expanded={open} className="read-points__toggle"
      onClick={() => update({pointsOpen:!open})}>
      <ListFilter size={16}/>{t('读题要点', 'Key information')}
      {open && <span aria-hidden="true">{t('点要点看原句', 'Select to see original wording')}</span>}
      {open ? <ChevronUp size={15}/> : <ChevronDown size={15}/>}
    </button>
    {open && points.map(({role, text, quote}, i) => {
      const showing = state.source === i;
      const first = role !== points[i-1]?.role;
      return <div key={i}>
        <button className="read-points__row" type="button" aria-expanded={showing}
          onClick={() => update({source:showing ? undefined : i})}>
          <span className="read-points__label">{first && labels[role]}</span>
          <span>{renderInlineCardText(text)}</span>
          <Quote size={13} aria-hidden="true"/>
        </button>
        {showing && <div className="read-points__source">{renderInlineCardText(quote)}</div>}
      </div>;
    })}
  </div>;
}

export function WorkedReading({ points }: {points: ReadingPoint[]}) {
  const work = useChoiceWork(0);
  return <KeyInformation work={work} points={points} expanded/>;
}

export function ChoiceExercise({ work, question, options, guide, loadGuide, selected, correct, disabled, review, onChoose, children }: Props) {
  useLanguage();
  const { state, update } = work;
  const { step, picks, excluded } = state;
  const answered = selected !== undefined;
  const long = question.length >= 180 || (question.length >= 90 && /[\u3400-\u9fff]/.test(question));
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
      {guide?.points?.length && <KeyInformation work={work} points={guide.points}
        expanded={guide.foreign || guide.points.length >= 3 || long}/>}
      {!answered && !disabled && loadGuide && (!guide?.points || !steps.length) && (
        <RequestReading key={work.id} load={loadGuide} guide={guide} onReady={extra => {
          update({extra, source:undefined, pointsOpen:!!extra.points,
            ...(!steps.length && extra.steps.length ? {reading:true, step:0} : {})});
        }}/>
      )}
      <div className={review ? 'review-card__question' : 'study-quiz__question'} data-long={long || undefined}>
        {marked ? marked.content : renderInlineCardText(question)}
      </div>
      {children}
      {steps.length > 0 && !answered && (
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
