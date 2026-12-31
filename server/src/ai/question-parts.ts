import { answerBook, answerWord, numberedLine, ordinalDigits } from './exercise-markers.js';
import { numericQuestions } from './review-location.js';
import type { ExternalSourceChunkHit } from './source-context.js';

function ordinal(value: string) {
  return /^\d+$/.test(value) ? Number(value) : value.toLowerCase().charCodeAt(0) - 96;
}

const partLabel =
  /(?:第\s*|part\s*)?[（(]\s*([a-z]|[1-9]\d?)\s*[)）](?:\s*小?问)?|第\s*([一二三四五六七八九十]+|[1-9]\d?)\s*小?问|\bpart\s+([a-z]|[1-9]\d?)\b/gi;
// A sentence ending in "give your answer." is still part of the question.
export const solutionLabel = new RegExp(
  '(?:^|(?<=[.?!。？！；;，,）)]))[ \\t>#*•-]*【?(?:' +
    answerWord +
    '|参考解法|解法|答|解|提示|hints?|worked solutions?)(?=】|\\*\\*|[ \\t]*[:：.。]|[ \\t]*$)' +
    '|(?:^|(?<=[)）]))[ \\t#>*-]*method\\s+\\d+\\b|【(?:参考)?(?:答案|解答|解析)】' +
    '|(?<=\\s)(?:solution|answer|参考答案|答案|解答)(?=[:：])',
  'i',
);

// Printed labels may share a line with the stem or one another. Parentheses
// in a formula, such as f (b) + 1, must stay inside the current part.
export function partLabels(line: string) {
  const text = ordinalDigits(line);
  const labels: { start: number; end: number; part: number }[] = [];
  for (const m of text.matchAll(partLabel)) {
    const before = text.slice(0, m.index);
    const end = m.index + m[0].length;
    // "Using the result in part (a)" is a reference, not the start of (a).
    if (
      /^part\s/i.test(m[0]) &&
      (/^\s*[,，]/.test(text.slice(end)) || (/\S/.test(before) && !/[.?!。？！:：;；]\s*$/.test(before)))
    )
      continue;
    if (/^(?:[¹²³⁴⁵⁶⁷⁸⁹(]|\s*[=+*/^<>≥≤×÷−-])/.test(text.slice(end))) continue;
    const boundary =
      /^[\s#>*•-]*$|[.?!。？！:：;；，,\]]\s*$|\(continued\)\s*$/i.test(before) ||
      /^(?:#+\s*)?(?:problem|question|q)\s*#?\d+\s*$/i.test(before);
    const inline = labels.length && /\s$/.test(before) && !/\b(?:[a-z]|equation|from|in|using|see)\s+$/i.test(before);
    if (!boundary && !inline) continue;
    const id = m[1] ?? m[3] ?? numericQuestions(m[0]).match(/\d+/)?.[0];
    if (id) labels.push({ start: m.index, end, part: ordinal(id) });
  }
  return labels;
}

// Scan one occurrence in print order. A repeated "(continued)" heading
// neither restarts the subparts nor turns a worked answer back into a stem.
export function questionParts<T extends ExternalSourceChunkHit>(
  spans: { hits: T[]; solution: boolean }[],
  part: string | undefined,
  questionsOnly: boolean,
  pages?: number[],
) {
  const target = part ? ordinal(part) : undefined;
  const selected: T[] = [];
  let section = 0,
    answering = false,
    found = false;
  for (const span of spans) {
    answering ||= span.solution;
    for (const hit of span.hits) {
      const visible = !pages || (hit.pageNum && pages.includes(hit.pageNum));
      const kept: string[] = [];
      let first = 0,
        last = 0;
      for (const [i, raw] of hit.text.split('\n').entries()) {
        if (answering && questionsOnly) break;
        if (numberedLine.test(raw) && /\(continued\)\s*$/i.test(raw)) continue;
        const answer = solutionLabel.exec(raw) ?? answerBook.exec(raw);
        const line = questionsOnly && answer ? raw.slice(0, answer.index) : raw;
        const parts = target ? partLabels(line) : [];
        const pieces: string[] = [];
        // The prefix before the first label continues the preceding section.
        for (let j = -1; j < parts.length; j++) {
          const label = parts[j];
          if (label) section = label.part;
          const start = label?.start ?? 0;
          const end = parts[j + 1]?.start ?? line.length;
          const shared = !section && !answering && (!answer || start < answer.index);
          if (!visible || (target && section !== target && !shared)) continue;
          const text = line.slice(start, end).trimEnd();
          if (!text) continue;
          const body = line.slice(label?.end ?? start, end).trim();
          if (answer && (!body || /^[（(](?:[a-z]|\d{1,2})[）)]$/i.test(body))) continue;
          if (
            answer?.index === start &&
            !/method/i.test(answer[0]) &&
            /^[\s.:：。*】]*$/.test(line.slice(start + answer[0].length, end))
          )
            continue;
          if (section === target && body) found = true;
          pieces.push(text);
        }
        answering ||= !!answer;
        if (!pieces.length) continue;
        if (!kept.length) first = i;
        last = i;
        kept.push(pieces.join('\n'));
      }
      if (kept.length)
        selected.push({
          ...hit,
          text: kept.join('\n'),
          lineStart: (hit.lineStart ?? 1) + first,
          lineEnd: (hit.lineStart ?? 1) + last,
        });
    }
  }
  return target && !found ? [] : selected;
}

// Keep the stem and shared derivation before the first numbered solution.
// A sentence that merely refers to another method is never a heading.
export function lastMethod<T extends ExternalSourceChunkHit>(hits: T[]) {
  const heading =
    /^[\s#>*-]*(?:[（(]\s*(?:[a-z]|\d+)\s*[)）]\s*)?(?:method\s+\d+\b|(?:方法|解法)\s*[一二三四五六七八九十\d]+)/i;
  let count = 0;
  for (const h of hits) for (const line of h.text.split('\n')) if (heading.test(line)) count++;
  if (count < 2) return hits;
  let seen = 0;
  return hits.flatMap((h) => {
    const kept: string[] = [];
    let first = 0,
      last = 0;
    for (const [i, line] of h.text.split('\n').entries()) {
      if (heading.test(line)) seen++;
      if (seen && seen < count) continue;
      if (!kept.length) first = i;
      last = i;
      kept.push(line);
    }
    return kept.join('').trim()
      ? [{ ...h, text: kept.join('\n'), lineStart: (h.lineStart ?? 1) + first, lineEnd: (h.lineStart ?? 1) + last }]
      : [];
  });
}
