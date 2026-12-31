import type { BookSource, ReviewFocus, ReviewQuestion } from '../types.js';
import { exerciseReader } from './exercise-context.js';
import { numberedSpans, printedProblemNumbers } from './numbered-recall.js';
import { containsQuestion } from './review-materials.js';
import type { ExternalSourceChunkHit as Hit } from './source-context.js';

export function matchesQuestion(hit: Hit, question: ReviewQuestion) {
  if (hit.sourceId !== question.sourceId || (question.pageNum && hit.pageNum !== question.pageNum)) return false;
  if (!question.lineStart) return containsQuestion(hit.text, question.label);
  if (!hit.lineStart) return false;
  const line = hit.text.split('\n')[question.lineStart - hit.lineStart];
  return !!line && containsQuestion(line, question.label);
}

// A short document can be read in full even without a stored problem index.
// Reuse the same printed boundaries and line offsets as numbered follow-ups.
export function localSpans(doc: BookSource, wanted: Set<number>, hits: Iterable<Hit>) {
  const rows = [...hits]
    .filter((h) => h.sourceId === doc.id)
    .map((h) => ({
      ...h,
      lineStart: h.lineStart ?? 1,
      lineEnd: h.lineEnd ?? h.lineStart ?? 1,
    }))
    .sort((a, b) => a.chunkIndex - b.chunkIndex);
  const byIndex = new Map(rows.map((row) => [row.chunkIndex, row]));
  return numberedSpans(doc, wanted, {
    scan: () => rows,
    *range(_, start, end) {
      for (let i = start; i <= end; i++) {
        const row = byIndex.get(i);
        if (!row) break;
        yield row;
      }
    },
  });
}

// A page tag can cover several questions, and its citation preview only
// contains the first excerpt. Use the selected original text in reading order.
export function reviewFocus(
  sources: BookSource[],
  selected: (Hit & { sourceIndex: number })[],
  originals: Map<Hit, number[]>,
) {
  const focus = new Map<string, ReviewFocus>();
  for (const hit of selected) {
    for (const number of originals.get(hit) ?? []) {
      if (!number) continue;
      const key = hit.sourceId + '#' + number;
      const entry = focus.get(key) ?? {
        sourceId: hit.sourceId,
        sourceHash: sources[hit.sourceIndex - 1]?.meta?.contentHash,
        number,
      };
      if (hit.pageNum && !entry.pages?.includes(hit.pageNum)) (entry.pages ??= []).push(hit.pageNum);
      focus.set(key, entry);
    }
  }
  // Match numberedRecall and the stored answer schema. A partial list
  // could turn a multi-question answer into a misleading single choice.
  return focus.size <= 300 ? [...focus.values()] : [];
}

export function originalNumbers(hit: Hit) {
  return exerciseReader()(hit).flatMap((part) => (part.answer ? [] : printedProblemNumbers(part.hit.text)));
}
