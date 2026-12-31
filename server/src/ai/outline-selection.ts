import { searchTerms } from '../shared/search-terms.js';
import { spreadIndexes } from './source-chunks.js';

export const teachingPoint = /定义|是指|称为|定理|考点|必考|考试范围|重点|\b(?:definitions?|defined as|refers to|theorems?|exam (?:topics?|questions?|scope)|key (?:points?|concepts?))\b/i;

// Numbered copies of the same heading should count once per document.
// Only the comparison key loses numbering, never the text sent to the planner.
function topicKey(line: string) {
  return line.replace(/^p\.\d+\s+/, '').toLowerCase().replace(/[\s\p{P}\p{N}]+/gu, '');
}

// A long row can be the only evidence for a requested topic. Keep the page
// marker and move the window to the matching words if the prefix cuts them off.
export function outlineExcerpt(line: string, limit: number, matches: string[] = []) {
  if (line.length <= limit) return line;
  const prefix = line.match(/^(?:p\.\d+ )?(?:#{1,6} )?/)![0];
  const width = limit - prefix.length - 1;
  const words = line.toLowerCase();
  const first = matches[0] ?? teachingPoint.exec(words)?.[0];
  const last = matches.at(-1) ?? first;
  if (width > 0 && first && last && words.indexOf(last) + last.length > limit) {
    const start = Math.min(words.indexOf(first), line.length - width);
    return prefix + '…' + line.slice(start, start + width);
  }
  return line.slice(0, limit);
}

export function outlineSelector(bodies?: string[], request = '') {
  const documents = new Map<string, number>();
  for (const body of bodies ?? []) {
    for (const key of new Set(body.split('\n').map(topicKey))) {
      documents.set(key, (documents.get(key) ?? 0) + 1);
    }
  }
  const requested = new Set([...searchTerms(request)].filter(t => t.length >= 2 && /\p{L}/u.test(t) && !/^(?:课程|复习|讲义|课件|教材|course|review|lecture|notes)$/i.test(t)));

  return (text: string, limit: number) => {
    if (text.length <= limit) return text;
    if (limit <= 0) return '';
    const lines = text.split('\n').filter(Boolean);
    // At import time the other documents and the reader's goal are unknown.
    // Shorten oversized headings before dropping entire pages from the cache.
    if (!bodies) {
      const width = Math.max(48, Math.floor((limit + 1) / lines.length) - 1);
      for (const [i, line] of lines.entries()) {
        if (/^(?:p\.\d+ |#)/.test(line) && !teachingPoint.test(line)) lines[i] = outlineExcerpt(line, width);
      }
      const compact = lines.join('\n');
      if (compact.length <= limit) return compact;
    }
    const keys = lines.map(topicKey);
    const repeats = new Map<string, number>();
    for (const key of keys) repeats.set(key, (repeats.get(key) ?? 0) + 1);

    // Break ties across the whole document, then restore the original order.
    const ranked = spreadIndexes(lines.length, lines.length).map(index => {
      const line = lines[index]!;
      const key = keys[index]!;
      const matches = requested.size ? [...new Set(searchTerms(line))].filter(t => requested.has(t)) : [];
      const importance = teachingPoint.test(line) ? 4 : /^(?:p\.\d+ |#|S\d+Q\d+ )/.test(line) ? 2 : 1;
      const frequency = (documents.get(key) ?? 1) * repeats.get(key)!;
      return { index, line, matches, score: key ? importance / frequency : 0 };
    }).sort((a, b) => b.matches.length - a.matches.length || b.score - a.score);

    const selected = new Map<number, string>();
    let room = limit;
    for (const { index, line, matches } of ranked) {
      if (room <= 0) break;
      if (line.length > room && selected.size) continue;
      const excerpt = outlineExcerpt(line, room, matches);
      selected.set(index, excerpt);
      room -= excerpt.length + 1;
    }
    return [...selected].sort(([a], [b]) => a - b).map(([, line]) => line).join('\n');
  };
}
