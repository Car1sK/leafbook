import type { ExternalSourceChunkHit as Hit } from './source-context.js';
import { answerBook, answerHeading, answerNumber, answerWord, exerciseWord, ordinalDigits, printedLabel } from './exercise-markers.js';

export type Neighbor = (hit: Hit, offset: number) => Hit | undefined;
type Row = Pick<Hit, 'pageNum' | 'text' | 'lineStart' | 'lineEnd' | 'chunkIndex'>;
export interface ExercisePart { hit: Hit; answer: boolean }

const continuation = /^(?:[ \t#.:：()（）—–-]*(?:cont(?:inued|['’]?d)\b|续(?:上页|前页)?|接上页|続き|suite\b|fortsetzung\b)|\s*[（(][a-z][)）])/i;
const answerSuffix = new RegExp('^[ \\t]*[.:：()（—–-]?[ \\t]*' + answerWord + '(?=[ \\t:：.。)）]|$)', 'im');
const unnumbered = new RegExp('^[ \\t#>*•-]*(?:' + exerciseWord + '|题目|原题|题干|例题|习题)[ \\t]*(?:[:：]|$)', 'im');
const boundary = /^[ \t#>*•-]*(?:(?:chapter|lecture|unit|section|part)[ \t]+(?:\d+(?:\.\d+)*|[ivx]+)(?=[ \t:：]|$)|第\s*[\d一二三四五六七八九十]+\s*[章节](?![的中，,])|考纲|考试范围|评分标准|rubric\b|marking scheme\b)/im;

// A page label is not a topic match. Follow only actual printed boundaries
// in this document. In particular, never inherit a heading from the index.
function pieces<T extends Row>(row: T) {
  const starts = [...ordinalDigits(row.text).matchAll(printedLabel)];
  const parts = [];
  for (let i = starts[0]?.index === 0 ? 0 : -1; i < starts.length; i++) {
    const mark = starts[i];
    const start = mark?.index ?? 0;
    const end = starts[i + 1]?.index;
    const text = row.text.slice(start, end).trimEnd();
    if (!text.trim()) continue;
    const lineStart = (row.lineStart ?? 1) + row.text.slice(0, start).split('\n').length - 1;
    const hit = start || end ? {
      ...row, heading: undefined, text, lineStart, lineEnd: lineStart + text.split('\n').length - 1,
    } : row;
    const rest = text.slice(mark?.[0].length ?? 0);
    const key = answerNumber(rest);
    const startsAnswer = key !== undefined || answerHeading.exec(rest.trimStart())?.index === 0 ||
      (!!mark && answerSuffix.exec(rest)?.index === 0);
    parts.push({hit, number:mark ? Number(mark[1] ?? mark[2] ?? mark[3] ?? mark[4]) : key,
      continues:continuation.test(rest), startsAnswer, hasAnswer:startsAnswer || answerHeading.test(rest)});
  }
  return parts;
}

// The question-only filter walks the original in order. It must recognise
// the same continuation even if the search omitted the page with "Solution".
export function exerciseReader() {
  let active: {number?: number; answering: boolean; page?: number} | undefined;
  return function read<T extends Row>(row: T) {
    if (boundary.test(row.text) || answerBook.test(row.text) ||
        (active?.page && row.pageNum && row.pageNum > active.page + 1)) active = undefined;
    return pieces(row).map(({hit, number, continues, startsAnswer, hasAnswer}) => {
      if (number) {
        if (active?.number !== number || !(continues || startsAnswer))
          active = {number, answering:false};
      } else if (unnumbered.exec(hit.text)?.index === 0 && !startsAnswer) {
        active = {answering:false};
      } else if (active?.page !== hit.pageNum && !continues && !startsAnswer) {
        active = undefined;
      }
      const answer = startsAnswer || !!active?.answering;
      if (active) {
        active.page = hit.pageNum;
        active.answering ||= hasAnswer;
      }
      return {hit, answer, group:active};
    });
  };
}

// Work backwards from an answer as well as forwards from the question.
// A finite window limits database work even for an unnumbered textbook.
export function linkedExercise(seed: Hit, neighbor: Neighbor, excluded: string[] = []): ExercisePart[] {
  if (!seed.pageNum || seed.sourceKind === 'local-file') return [];
  function adjacent(from: Hit, direction: number) {
    const hit = neighbor(from, direction);
    if (!hit?.pageNum || hit.sourceId !== seed.sourceId || hit.chunkIndex !== from.chunkIndex + direction ||
        ![0, 1].includes((hit.pageNum - from.pageNum!) * direction) ||
        answerBook.test(hit.text) || excluded.some(t => hit.text.toLowerCase().includes(t.toLowerCase()))) return;
    return hit;
  }
  const window = [seed];
  const maxSteps = 20;
  for (let i = 0; i < maxSteps; i++) {
    const first = window[0]!;
    if (boundary.test(first.text)) break;
    const lead = pieces(first)[0];
    const connects = lead?.continues || lead?.startsAnswer;
    if (lead?.number && !connects) break;
    const prev = adjacent(first,-1);
    if (!prev || (prev.pageNum !== first.pageNum && !connects)) break;
    window.unshift(prev);
  }
  const read = exerciseReader();
  const parts = window.flatMap(row => read(row));
  const matches = new Set(parts.filter(p => p.hit.chunkIndex === seed.chunkIndex && p.group).map(p => p.group));
  // With two distinct questions in the same search hit, don't guess which
  // one the reader meant. Exact question lookup can still disambiguate.
  if (matches.size !== 1) return [];
  const result = parts.filter(p => matches.has(p.group));
  let cursor = seed;
  for (let i = 0; i < maxSteps; i++) {
    const next = adjacent(cursor,1);
    if (!next || boundary.test(next.text)) break;
    const more = read(next).filter(p => matches.has(p.group));
    if (!more.length) break;
    result.push(...more);
    cursor = next;
  }
  return result;
}

// Keep a direct match first when space is tight. The excerpt renderer
// restores page order after deciding which chunks fit.
export function withExerciseContext(hits: Hit[], neighbor: Neighbor, excluded?: string[]) {
  const seen = new Set<string>();
  const result: Hit[] = [];
  function add(hit: Hit) {
    const key = hit.sourceId + '#' + hit.chunkIndex;
    if (seen.has(key)) return false;
    seen.add(key);
    result.push(hit);
    return true;
  }
  for (const [rank, hit] of hits.entries()) {
    if (!add(hit) || rank >= 8) continue;
    for (const part of linkedExercise(hit, neighbor, excluded)) add(part.hit);
  }
  return result;
}
