import { MAX_REVIEW_PAGES } from '../source-limits.js';
import { outlineSelector } from './outline-selection.js';
import type { ReviewMethod } from '../types.js';
import { containsQuestion, type ReviewRequest, normalized, type ReviewInventory } from './review-materials.js';
import { buildChunksForSource } from './source-chunks.js';

type Page = NonNullable<ReviewMethod['pages']>[number];
export type PlanningIndex = ReviewInventory & {
  preview?: (n: number, budget: number) => string;
  checkPage?: (n: number, page: number, phrase: string) => boolean | undefined;
};

type Entry = ReviewInventory['entries'][number];

// A mixed slide deck can have only its exercises in the outline digest. Keep
// short passages from its other pages, including late pages and requested terms.
export function lectureLocations(book: ReviewRequest, inventory: PlanningIndex, request: string) {
  const entries = inventory.entries;
  const cache = new Map<Entry, ReturnType<typeof buildChunksForSource>>();
  function passages(entry: Entry) {
    let chunks = cache.get(entry);
    if (!chunks) {
      chunks = buildChunksForSource(entry.body);
      cache.set(entry, chunks);
    }
    return chunks;
  }
  // Large sources can be represented by scope excerpts and a clipped summary.
  // They cannot establish line numbers or disprove a previously saved anchor.
  const complete = (e: Entry) => book.sources?.[e.n - 1]?.content !== undefined;
  function matches(e: Entry, page: number, label: string) {
    if (page > (e.digest.meta.pageCount ?? e.digest.meta.slideCount ?? Infinity)) return false;
    if (!complete(e)) return inventory.checkPage?.(e.n, page, label) ?? true;
    return passages(e).some((hit) => hit.pageNum === page && containsQuestion(hit.text, label));
  }
  const notes = entries.filter(
    (e) =>
      e.permitted &&
      !e.alias &&
      (e.body || inventory.preview) &&
      (e.role === '讲义' || e.role === '参考' || e.scope.teaching.length),
  );
  const select = outlineSelector([], request);
  const index = notes
    .map((e) => {
      if (!complete(e) && inventory.preview) {
        const text = inventory.preview(e.n, Math.floor(10_000 / notes.length));
        return text ? 'S' + e.n + ' ' + text.replaceAll('\n', '\nS' + e.n + ' ') : '';
      }
      const rows = passages(e).flatMap((hit) => {
        if (!hit.pageNum && (!complete(e) || !hit.lineStart)) return [];
        const position = hit.pageNum ? 'p.' + hit.pageNum : 'L' + hit.lineStart;
        return ['S' + e.n + ' ' + position + ' ' + hit.text.replace(/\s+/g, ' ').slice(0, 180)];
      });
      return select(rows.join('\n'), Math.floor(12_000 / notes.length));
    })
    .filter(Boolean)
    .join('\n');
  return { index, matches };
}

export function mergePages(...lists: (Page[] | undefined)[]) {
  const unique = new Map<string, Page>();
  for (const page of lists.flatMap((list) => list ?? [])) {
    const key = page.sourceId + ':' + page.pageNum + ':' + normalized(page.label);
    if (!unique.has(key)) unique.set(key, page);
  }
  return [...unique.values()].slice(0, MAX_REVIEW_PAGES);
}

// Page references are proposals. Test the original page, never a title in a clipped summary.
export function planningPages(inventory: PlanningIndex, excluded: string[]) {
  const cache = new Map<number, Map<number, string>>();
  function pages(n: number) {
    const cached = cache.get(n);
    if (cached) return cached;
    const map = new Map<number, string>();
    const entry = inventory.entries[n - 1]!;
    if (!entry.digest.reviewExcerpt) {
      for (const m of entry.body.matchAll(/<!-- page:(\d+) -->([\s\S]*?)(?=<!-- page:\d+ -->|$)/g))
        map.set(Number(m[1]), normalized(m[2]!));
    }
    cache.set(n, map);
    return map;
  }
  const blocked = excluded.map(normalized).filter(Boolean);
  const allowed = (label: string) => !blocked.some((term) => normalized(label).includes(term));
  return (proposals: unknown, ids: string[], queries: string[], resolve: (refs: unknown) => string[]) => {
    const result: Page[] = [];
    if (Array.isArray(proposals))
      for (const p of proposals.slice(0, MAX_REVIEW_PAGES)) {
        const sourceId = resolve([p?.source])[0];
        if (
          !sourceId ||
          (ids.length && !ids.includes(sourceId)) ||
          !Number.isSafeInteger(p.page) ||
          p.page < 1 ||
          typeof p.phrase !== 'string'
        )
          continue;
        const n = Number(sourceId.slice(1));
        const label = p.phrase.trim();
        if (label.length < 3 || label.length > 120 || !allowed(label)) continue;
        const phrase = normalized(label);
        if (phrase.length < 3 || !/\p{L}/u.test(phrase)) continue;
        const match = inventory.checkPage?.(n, p.page, label) ?? pages(n).get(p.page)?.includes(phrase);
        if (match) result.push({ sourceId, pageNum: p.page, label });
      }
    // If the planner only returned search terms, a verbatim match in a linked
    // lecture still provides a useful page. Prefer the most specific phrase.
    const terms = queries
      .filter(
        (q) =>
          allowed(q) &&
          (/\p{Script=Han}{3}/u.test(q) || /\p{L}{5}/u.test(q)) &&
          !/^(?:problem|question|exercise|example|solution|chapter|lecture|section)\s*[\d.]*$/i.test(q),
      )
      .sort((a, b) => b.length - a.length);
    if (terms.length)
      for (const id of ids) {
        const n = Number(id.slice(1)),
          entry = inventory.entries[n - 1]!;
        if (entry.role !== '讲义' || result.some((p) => p.sourceId === id)) continue;
        const found = new Set<string>();
        for (const [pageNum, text] of pages(n)) {
          const label = terms.find((t) => !found.has(t) && text.includes(normalized(t)));
          if (!label) continue;
          found.add(label);
          result.push({ sourceId: id, pageNum, label });
          if (found.size === terms.length) break;
        }
      }
    return mergePages(result);
  };
}
