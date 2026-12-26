import type { GroundedSourceContext } from './source-context.js';
import type { Book, Chapter, NodeCitation, ReviewGuide } from '../types.js';
import type { ReviewLesson } from './review-lesson.js';
import { normalized } from './review-materials.js';

export interface MissingEvidence {
  index: number;
  reason: string;
}

// Inspect each planned task, not just whether the chapter has any sources.
// Translation and paraphrase are allowed: a missing literal label alone is
// not a gap unless its numbered siblings were matched in this language.
export function reviewNeeds(
  book: Book,
  chapter: Chapter,
  guide: ReviewGuide,
  lesson: ReviewLesson,
  evidence: string,
) {
  const needs: MissingEvidence[] = [];
  if (!lesson.hasSources) return needs;
  const originalsOnly = /(?:不要|禁止|不得|不许|不用|不准).{0,8}(?:自拟|编题)|(?:只能|仅用|只用).{0,5}原题/.test(
    [book.goal, book.title, book.focusDirective].join(' '),
  );
  const blocks = evidence.split(/(?=【\[S\d+)/);
  for (const [index, task] of lesson.tasks.entries()) {
    const method = guide.methods[index];
    if (!method) continue;
    if (lesson.paper) {
      if (!task.examples.length) needs.push({ index, reason: '缺少指定原题的题面，请只查原题及出处' });
      continue;
    }
    const manual =
      guide.methods.length === 1 &&
      method.name === chapter.title.slice(0, 100) &&
      !method.questions?.length &&
      !method.pages?.length;
    const objectives = task.scope.length ? task.scope : manual ? chapter.keyConcepts : [];
    let reason = '';
    if (!task.examples.length && !task.support.length) reason = '未定位到解题依据或原题';
    else if (!task.examples.length && (originalsOnly || method.questions?.length)) reason = '缺少要求使用的原题';
    else if (method.questions?.some(q => q.contrast) && !task.contrasts?.length) reason = '缺少改变条件的对照题';
    else if (objectives.length > 1) {
      const tags = [...task.examples, ...task.support];
      const text = normalized(blocks.filter(b => tags.some(t => b.startsWith('【[' + t + ']'))).join(' '));
      const missed = objectives.filter(s => !text.includes(normalized(s)));
      if (missed.length && missed.length < objectives.length) reason = '请核对其余考点的依据 ' + missed.join('、');
    }
    if (reason) needs.push({ index, reason });
  }
  return needs;
}

export function supplementRoom(budget: number, evidence: string) {
  const room = budget - evidence.length - 2;
  return room >= 160 ? room : 0;
}

// Only the unfilled tasks compete for the remaining context. An already
// grounded question must not be displaced by a newly found multi-topic page.
export async function supplementReview(
  first: { review: ReviewLesson; evidence: string; availableCitations: NodeCitation[] },
  needs: MissingEvidence[],
  guide: ReviewGuide,
  budget: number,
  lookup: (partial: ReviewGuide, room: number) => Promise<GroundedSourceContext>,
): Promise<GroundedSourceContext | undefined> {
  const room = supplementRoom(budget, first.evidence);
  if (!room || !needs.length) return;
  const extra = await lookup({ ...guide, methods: needs.map(n => guide.methods[n.index]!) }, room);
  if (!extra.promptText || !extra.evidence) return;
  const evidence = first.review.tasks.map(({ examples, support, answers, contrasts, unreadable }) => ({
    examples,
    support,
    answers,
    contrasts,
    unreadable,
  }));
  const combine = (a?: string[], b?: string[]) => [...new Set([...(a ?? []), ...(b ?? [])])];
  for (const [i, need] of needs.entries()) {
    const prev = evidence[need.index]!;
    const added = extra.evidence[i]!;
    evidence[need.index] = {
      examples: combine(prev.examples, added.examples),
      support: combine(prev.support, added.support),
      answers: combine(prev.answers, added.answers),
      contrasts: combine(prev.contrasts, added.contrasts),
      unreadable: prev.unreadable ?? added.unreadable,
    };
  }
  const seen = new Set(first.availableCitations.map(c => c.tag));
  return {
    evidence,
    usedFts: extra.usedFts,
    promptText: [first.evidence, extra.promptText].filter(Boolean).join('\n\n'),
    citations: [...first.availableCitations, ...extra.citations.filter(c => !seen.has(c.tag))],
  };
}

// A later regeneration runs the whole plan together. Preserve the exact
// numbered problems that were previously found by keywords alone.
export function rememberQuestions(
  guide: ReviewGuide,
  lesson: ReviewLesson,
  citations: NodeCitation[],
): ReviewGuide {
  const methods = guide.methods.map((method, i) => {
    const examples = lesson.tasks[i]?.examples;
    if (method.questions?.length || examples?.length !== 1) return method;
    const hit = citations.find(c => c.tag === examples[0]);
    if (!hit?.pageNum || !method.sourceIds.includes(hit.sourceId)) return method;
    const label = hit.snippet.match(
      /^(?:#+\s*)?((?:problem|question|exercise|example|q|题目|例题|习题|第)\s*#?\s*\d+题?)/im,
    )?.[1];
    if (!label || label.length > 100) return method;
    return {
      ...method,
      questions: [{ sourceId: hit.sourceId, pageNum: hit.pageNum, lineStart: hit.lineStart, label }],
    };
  });
  return { ...guide, methods };
}

export function improvesCoverage(before: ReviewLesson, after: ReviewLesson) {
  let improved = false;
  for (const [i, old] of before.tasks.entries()) {
    const next = after.tasks[i];
    if (!next || next.name !== old.name) return false;
    for (const key of ['examples', 'support', 'contrasts', 'answers'] as const) {
      if (old[key]?.some(tag => !next[key]?.includes(tag))) return false;
      if ((next[key]?.length ?? 0) > (old[key]?.length ?? 0)) improved = true;
    }
  }
  return improved;
}
