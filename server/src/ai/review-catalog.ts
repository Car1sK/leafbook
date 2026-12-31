import {
  answerBook,
  answerHeading,
  answerWord,
  numberedLine,
  ordinalDigits,
  printedLabel,
} from './exercise-markers.js';
import { partLabels, solutionLabel } from './question-parts.js';
import { spreadIndexes, type SourceChunkInput } from './source-chunks.js';
import { explicitSelection } from './numbered-recall.js';
import { numericQuestions } from './review-location.js';

const otherExercises =
  /^(?:#+\s*)?(?:(?:example|case|q)\s*[\d一二三四五六七八九十]+(?:[.:-]|\b)|(?:第\s*)?[\d一二三四五六七八九十]+\s*题)/;
export const question = new RegExp(numberedLine.source + '|' + otherExercises.source, 'iu');
const printed = new RegExp(printedLabel.source, 'iu');
const continuation =
  /^[\s.:：()（）—–-]*(?:cont(?:inued|['’]?d)\b|续(?:上页|前页)?|接上页|続き|suite\b|fortsetzung\b)/i;
const answerSuffix = new RegExp('^[\\s.:：()（）—–-]*' + answerWord + '(?=[\\s:：.。)）]|$)', 'i');
const inlineAnswer = new RegExp(
  '(?:^|(?<=[\\s。？！?!；;）)】]))(?:\\*\\*|【)?(?:' + answerWord + '|解法|解|答)(?:\\*\\*|】|\\s*[:：])',
  'i',
);
const prompt =
  /[?？]|已知|给定|假设|求|计算|判断|分析|说明|比较|证明|下列|请选择|写出|给出|画出|推导|推断|填空|\b(?:given|suppose|assume|let|consider|find|calculate|determine|compute|verify|evaluate|solve|explain|compare|choose|prove|show|draw|identify|describe|estimate|derive|test|predict|write|what|which|how|why)\b/i;

export type Stem = {
  parts?: { pageNum?: number; label: string }[];
  continued?: { pageNum: number; label: string }[];
  label: string;
  position: string;
  excerpt: string;
  pageNum?: number;
  lineStart?: number;
};

function heading(line: string, lists: boolean) {
  const hit = question.exec(line);
  if (hit) return hit[0].trim().replace(/[.:-]$/, '');
  if (!lists && !/^[-*•]/.test(line)) return;
  const match = printed.exec(ordinalDigits(line));
  if (!match || (!lists && match[4])) return;
  return line.slice(0, match[0].length).replace(/^[-*•]\s*/, '');
}

// Consume rows in physical order. A heading may end a chunk, so keep the
// open stem until the next boundary, never the full surrounding passage.
export function collectStems(
  chunks: Iterable<SourceChunkInput>,
  options: { lists: boolean; solutions: boolean; scenarios?: Map<number, { label: string; excerpt: string }> },
) {
  const items: Stem[] = [];
  let solutions = options.solutions;
  let pending: Stem | undefined;
  let lastLine = 0;
  let active: Stem | undefined;
  function finish() {
    if (!pending) return;
    const stem = pending;
    pending = undefined;
    const rest = stem.excerpt.slice(stem.label.length).replace(/^[\s.:：、—–*-]+/, '');
    // An answer key may reprint the entire task, or just its number and result.
    if (continuation.test(rest)) {
      const current = items.at(-1);
      if (
        current &&
        current.label.toLowerCase() === stem.label.toLowerCase() &&
        stem.pageNum &&
        stem.pageNum !== current.pageNum
      )
        (current.continued ??= []).push({ pageNum: stem.pageNum, label: stem.label });
      return;
    }
    if (!rest || answerSuffix.test(rest) || (solutions && !prompt.test(rest))) return;
    items.push(stem);
  }

  for (const { text, pageNum, lineStart } of chunks) {
    if (!lineStart) continue;
    const position = pageNum ? 'p.' + pageNum : '';
    for (const [offset, raw] of text.split('\n').entries()) {
      const line = lineStart + offset;
      // Long physical lines are split into several chunks with the same
      // line number. An interior fragment is never a new printed heading.
      if (line === lastLine) continue;
      if (pending && (pageNum !== pending.pageNum || line > pending.lineStart! + 5)) finish();
      lastLine = line;
      const scenario = options.scenarios?.get(line);
      const value = raw.trim().replace(/^#+\s*/, '');
      const label = heading(value, options.lists);
      const division = answerBook.test(raw);
      if (label || scenario || answerHeading.test(raw) || division || /^#+\s/.test(raw)) finish();
      if (division) solutions = true;
      if (scenario) {
        items.push({ ...scenario, position, lineStart: line, ...(pageNum ? { pageNum } : {}) });
        continue;
      }
      if (label) {
        pending = { label, position, lineStart: line, ...(pageNum ? { pageNum } : {}), excerpt: '' };
        if (!continuation.test(value.slice(label.length))) active = pending;
      }
      if (division || solutionLabel.test(raw) || scenario) active = undefined;
      if (active && prompt.test(value) && (active.parts?.length ?? 0) < 40) {
        const markers = partLabels(value);
        for (const [j, marker] of markers.entries()) {
          const label = value
            .slice(marker.start, markers[j + 1]?.start)
            .split(inlineAnswer, 1)[0]!
            .trim()
            .slice(0, 100);
          if (prompt.test(label)) (active.parts ??= []).push({ pageNum, label });
        }
      }
      if (!pending) continue;
      const end = value.search(inlineAnswer);
      const part = (end < 0 ? value : value.slice(0, end)).trim().replace(/^[-*•]\s+/, '');
      pending.excerpt = (pending.excerpt + ' ' + part).trim().slice(0, 180);
      if (end >= 0 || pending.excerpt.length === 180 || (options.scenarios && !label && part)) finish();
    }
  }
  finish();
  return items;
}

export type CatalogQuestion = Stem & { code: string };
function questionRow(q: CatalogQuestion) {
  const parts = (q.parts ?? [])
    .filter((p) => !q.excerpt.includes(p.label))
    .map((p) => (p.pageNum && p.pageNum !== q.pageNum ? 'p.' + p.pageNum + ' ' : '') + p.label);
  return [q.code, q.position, q.excerpt, ...parts, ...(q.continued ?? []).map((p) => '+p.' + p.pageNum)]
    .filter(Boolean)
    .join(' ');
}

// HTML extraction changes line breaks. Only use an original location if
// the visible heading can be matched unambiguously in the pasted source.
export function htmlLocations(stems: Stem[], raw: string, plain: string) {
  if (raw === plain || !stems.length) return stems;
  const key = (line: string) =>
    line
      .replace(/<[^<>]*>/g, '')
      .replace(/^[#\s]+/, '')
      .trim();
  const lines = plain.split('\n');
  const locations = new Map<string, number>();
  for (const [i, line] of raw.split('\n').entries()) {
    const text = key(line);
    locations.set(text, locations.has(text) ? 0 : i + 1);
  }
  return stems.map((q) => ({ ...q, lineStart: locations.get(key(lines[q.lineStart! - 1]!)) || undefined }));
}

// Chapter recovery indexes body by the original line number. Keep the gaps,
// not the intervening book text or unrelated scope snippets at those lines.
export function catalogBody(questions: Stem[], opening: string, scope: string) {
  if (!questions.length) return scope || opening;
  const lines: string[] = [];
  if (opening) lines[0] = opening.split('\n', 1)[0]!;
  for (const q of questions) if (q.lineStart) lines[q.lineStart - 1] = q.excerpt;
  return lines.join('\n');
}

// Resolve positive and negative ordinals within the same source mention.
// "S1 skip Problem 2, S2 Problem 2" must not suppress the second paper.
export function questionRequest(text: string) {
  const target = explicitSelection(text);
  const wanted = new Set(target?.kind === 'problem' ? target.numbers : []);
  const pages = new Set(target?.kind === 'page' ? target.numbers : target?.pages);
  // Reuse the reader's range expansion, including exclusions after a number.
  const unsigned = text.replace(
    /(?:不(?:要|用)?(?:看|讲|读|查|考)|别(?:看|讲|读|查)|跳过|略过|忽略|排除|除去|去掉|除外|不含|不包括|不需要|except|exclude|skip|omit)/gi,
    ' ',
  );
  const all = unsigned === text ? undefined : explicitSelection(unsigned);
  const omitted = new Set(all?.kind === 'problem' ? all.numbers.filter((n) => !wanted.has(n)) : []);
  const omittedPages = new Set((all?.kind === 'page' ? all.numbers : all?.pages)?.filter((n) => !pages.has(n)));
  const number = (q: Stem) => Number(numericQuestions(ordinalDigits(q.label)).match(/\d+/)?.[0]);
  return {
    omitted: (q: Stem) => (!!omitted.size && omitted.has(number(q))) || (!!q.pageNum && omittedPages.has(q.pageNum)),
    requested: (q: Stem) => {
      if (!target) return false;
      if (pages.size && (!q.pageNum || !pages.has(q.pageNum))) return false;
      return target.kind === 'page' || wanted.has(number(q));
    },
  };
}

// Only the prompt is sampled. Allocate whole rows across sheets and across
// each sheet's beginning, end and middle, then restore the printed order.
export function questionDigest(
  sheets: { named: boolean; questions: CatalogQuestion[]; requested: (q: CatalogQuestion) => boolean }[],
  budget: number,
) {
  const queues = sheets.map(({ questions, requested, named }) => {
    const priority: number[] = [],
      other: number[] = [];
    for (const index of spreadIndexes(questions.length, questions.length))
      (requested(questions[index]!) ? priority : other).push(index);
    const sample = named ? other.splice(0, 3) : [];
    return { questions, priority, sample, other, selected: new Set<number>() };
  });
  for (const key of ['priority', 'sample', 'other'] as const) {
    for (let i = 0; budget > 0 && queues.some((queue) => i < queue[key].length); i++) {
      for (const queue of queues) {
        const index = queue[key][i];
        if (index === undefined) continue;
        const cost = questionRow(queue.questions[index]!).length + 1;
        if (cost > budget) continue;
        queue.selected.add(index);
        budget -= cost;
      }
    }
  }
  return queues
    .flatMap(({ questions, selected }) => [...selected].sort((a, b) => a - b).map((i) => questionRow(questions[i]!)))
    .join('\n');
}
