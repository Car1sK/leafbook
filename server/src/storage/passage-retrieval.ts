import { expandBilingualQuery, type ExternalSourceChunkHit as Hit } from '../ai/source-context.js';
import { preservesQuestion, type SearchRewrite, type SearchVariant } from '../ai/search-rewrite.js';
import type { ReviewIndex } from '../ai/review-evidence.js';
import { normalized, sourceLabels } from '../ai/review-materials.js';
import type { BookSource, ReviewGuide } from '../types.js';
import { hybridHits, type SemanticIndex } from './semantic-index.js';
import { cosine } from './semantic-cache.js';
import type { SourceLanguages } from './source-languages.js';

export type LexicalSearch = (query: string, ids: string[]) => Promise<Hit[]>;
type Options = {
  bookId: string;
  docs: BookSource[];
  question: string;
  lexical: LexicalSearch;
  semantic?: SemanticIndex;
  languages: SourceLanguages;
  rewrite?: SearchRewrite;
  verified?: Hit[];
  context?: string;
  chapterTitle?: string;
};

const candidates = 40;
const chunkKey = (hit: Hit) => hit.sourceId + '#' + hit.chunkIndex;

// Scores from two languages need not have the same scale. Each list casts
// a single vote per passage, in rank order. Preserve the native hit and tag.
export function fusePassages(lists: Hit[][]): Hit[] {
  const ranks = new Map<string, { hit: Hit; score: number }>();
  for (const list of lists) {
    const seen = new Set<string>();
    for (const hit of list) {
      const key = chunkKey(hit);
      if (seen.has(key)) continue;
      const v = ranks.get(key) ?? { hit, score: 0 };
      v.score += 1 / (5 + seen.size);
      ranks.set(key, v);
      seen.add(key);
    }
  }
  return [...ranks.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, candidates)
    .map((v) => v.hit);
}

function hasTerm(hit: Hit, term: string) {
  const t = normalized(term);
  return t.length >= 2 && normalized(hit.text).includes(t);
}

// Only use bilingual labels actually found in this lookup. They live for
// one request and never grant access to another document.
function parallelLabels(question: string, hits: Hit[]) {
  const q = normalized(question);
  const terms = new Set<string>();
  for (const hit of hits) {
    if (hit.sourceKind === 'local-file' || !/[(（]/.test(hit.text)) continue;
    const pairs =
      /(?<![\p{L}\p{M}-])([\p{L}\p{M}-]{1,58}(?:[ \t]+[\p{L}\p{M}-]{1,58}){0,4})[ \t]*[(（]([\p{L}\p{M} -]{2,58})[)）]/gu;
    for (const m of hit.text.matchAll(pairs)) {
      const a = normalized(m[1]!),
        b = normalized(m[2]!);
      if (a.length < 2 || b.length < 2 || a.length > 58) continue;
      const latin = (t: string) => /^[\p{Script=Latin}\p{M} -]{3,}$/u.test(t);
      if (latin(a) === latin(b) || !/^\p{L}/u.test(a) || !/^\p{L}/u.test(b)) continue;
      if (q.includes(a)) terms.add(b);
      if (q.includes(b)) terms.add(a);
      if (terms.size >= 4) return [...terms];
    }
  }
  return [...terms];
}

// Keep a literal span from the source, even when the words in a translated
// noun phrase occur in a different order. A single shared word from a longer
// phrase is not enough to admit an unrelated example.
function sourcePhrase(hit: Hit, terms: string[]) {
  const text = normalized(hit.text);
  const tokens = (s: string) => [...s.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  const body = tokens(text);
  for (const raw of terms) {
    const key = normalized(raw);
    if (!/\p{L}/u.test(key)) continue;
    if (
      /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(key) &&
      key.length >= 2 &&
      text.includes(key)
    )
      return key;
    const words = new Set(tokens(key).map((t) => t[0]));
    if (!words.size || (words.size === 1 && key.length < 3)) continue;
    const matches = body.filter((w) => words.has(w[0]));
    for (const [i, start] of matches.entries()) {
      const seen = new Set<string>();
      for (let j = i; j < matches.length; j++) {
        const next = matches[j]!;
        const end = next.index + next[0].length;
        if (end - start.index > 120) break;
        seen.add(next[0]);
        if (seen.size === words.size) return text.slice(start.index, end);
      }
    }
  }
}

// A reader can ask a new question from anywhere in a chapter. Only a shared
// phrase in the question itself can promote a method to an original-language anchor.
export function relevantMethods(guide: ReviewGuide, question: string) {
  const q = normalized(question);
  const gram = (s: string) => s.match(/[\p{Script=Han}]{2,}|[\p{L}\p{M}]{4,}/gu) ?? [];
  const words = new Set(gram(q));
  return guide.methods.filter((method) =>
    [method.name, ...method.scope, ...method.queries].some((label) => {
      const phrase = normalized(label);
      if (phrase.length < 2) return false;
      if (q.includes(phrase) || (q.length >= 3 && phrase.includes(q))) return true;
      for (const token of gram(phrase)) {
        if (/\p{Script=Han}/u.test(token)) {
          for (let i = 0; i + 3 <= token.length; i++) if (q.includes(token.slice(i, i + 3))) return true;
        } else if (words.has(token)) return true;
      }
      return false;
    }),
  );
}

interface Route {
  text: string;
  ids: string[];
  terms: string[];
  passages: Hit[];
  vector?: Float32Array;
  best?: number;
}

// Never substitute a language-specific search for the original. Where the
// scopes agree, one encoder batch and one corpus scan serve all the questions.
async function rankRoutes(
  routes: Route[],
  { semantic, bookId, docs }: Pick<Options, 'semantic' | 'bookId' | 'docs'>,
) {
  if (!semantic) return;
  const batches = new Map<string, Route[]>();
  for (const route of routes) {
    const key = JSON.stringify(route.ids);
    const batch = batches.get(key) ?? [];
    batch.push(route);
    batches.set(key, batch);
  }
  await Promise.all(
    [...batches.values()].map(async (batch) => {
      const scope = new Set(batch[0]!.ids);
      const result = await semantic.searchWithSignals(
        bookId,
        docs.filter((s) => scope.has(s.id)),
        batch.map((r) => r.text),
        candidates,
      );
      batch.forEach((route, i) => {
        route.passages = result.hits[i] ?? [];
        route.vector = result.vectors[i];
        route.best = result.bestCosines[i];
      });
    }),
  );
}

function consistent(primary: Route, route: Route, lexical: Hit[]) {
  // Without an encoder only a verbatim match in the real, scoped text may
  // supplement the original query. A translation itself is never evidence.
  if (!primary.vector || !route.vector || primary.best === undefined || route.best === undefined) {
    return route.terms.some((t) => lexical.some((hit) => hasTerm(hit, t)));
  }
  const page = (h: Hit) => (h.pageNum ? h.sourceId + '@' + h.pageNum : chunkKey(h));
  const original = new Set(primary.passages.slice(0, 8).map(page));
  if (route.passages.slice(0, 8).some((h) => original.has(page(h)))) return true;
  const similarity = cosine(primary.vector, route.vector);
  return similarity !== undefined && similarity >= Math.min(primary.best, route.best);
}

function variantsFor(
  question: string,
  id: string,
  groups: { language: string; ids: string[] }[],
  variants: SearchVariant[],
): Route[] {
  const alternatives: Route[] = [];
  for (const group of groups) {
    const v = variants.find((r) => r.id === id && r.language === group.language);
    if (v && preservesQuestion(question, v))
      alternatives.push({
        text: v.question,
        ids: group.ids,
        terms: v.terms,
        passages: [],
      });
  }
  return alternatives;
}

export async function supplementMethods(
  options: Omit<Options, 'question'>,
  tasks: Parameters<NonNullable<ReviewIndex['supplement']>>[0],
) {
  const { bookId, languages, docs, rewrite, lexical } = options;
  if (!rewrite || !options.semantic?.available) return [];
  const jobs = [];
  for (const { index, name, ids } of tasks) {
    const scope = new Set(ids);
    const groups = await languages.groups(
      bookId,
      docs.filter((s) => scope.has(s.id)),
      name,
    );
    const original: Route = { text: name, ids, terms: [], passages: [] };
    if (groups.length) jobs.push({ index, original, groups, id: 'Q' + (index + 1) });
    if (jobs.length >= 8) break;
  }
  if (!jobs.length) return [];
  const variants = await rewrite(
    jobs.map((j) => ({
      id: j.id,
      question: j.original.text,
      languages: j.groups.map((g) => g.language),
    })),
  );
  const searches = jobs
    .map((j) => ({
      ...j,
      alternatives: variantsFor(j.original.text, j.id, j.groups, variants),
    }))
    .filter((s) => s.alternatives.length);
  await rankRoutes(
    searches.flatMap((s) => [s.original, ...s.alternatives]),
    options,
  );
  const result: { index: number; hit: Hit; term: string }[] = [];
  for (const { index, original, alternatives } of searches) {
    for (const route of alternatives) {
      // Only verified evidence can change an exam guide's coverage. The
      // ordinary keyword fallback remains useful for exploratory questions.
      if (!original.vector || !route.vector || original.best === undefined || route.best === undefined)
        continue;
      const textHits = await lexical(route.terms.join(' ') || route.text, route.ids);
      if (!consistent(original, route, textHits)) continue;
      const candidates = hybridHits(textHits, route.passages, route.text);
      // A title can match dozens of chunks without the term appearing in
      // their bodies. Validate before limiting the evidence pool.
      let confirmed = 0;
      for (const hit of candidates) {
        const term = sourcePhrase(hit, route.terms);
        if (!term) continue;
        result.push({ index, hit, term });
        if (++confirmed >= 8) break;
      }
    }
  }
  return result;
}

export async function retrievePassages(options: Options): Promise<Hit[]> {
  const { bookId, docs, lexical, languages, rewrite } = options;
  // The reader has already selected the permitted files. Do not translate
  // their ordinal labels or let the model choose new ones.
  let start = 0;
  const pieces: string[] = [];
  for (const m of sourceLabels(options.question)) {
    pieces.push(options.question.slice(start, m.index));
    start = m.index + m[0].length;
  }
  pieces.push(options.question.slice(start));
  const q = pieces.join(' ').replace(/\s+/g, ' ').trim();
  if (!q || !docs.length) return [];
  const ids = docs.map((s) => s.id);
  const raw = await lexical(q, ids);
  const labels = parallelLabels(q, raw);
  const glossary = labels.length
    ? (await lexical(labels.join(' '), ids)).filter(
        (h) => sourcePhrase(h, labels) && h.sourceKind !== 'local-file',
      )
    : [];
  // A literal match in a syllabus covers that file alone. Keep the original
  // search over all selected files, but only translate for the remaining ones.
  const covered = new Set([...glossary, ...(options.verified ?? [])].map((h) => h.sourceId));
  if (rewrite) {
    for (const hit of raw) if (hasTerm(hit, q)) covered.add(hit.sourceId);
  }
  const groups = rewrite
    ? await languages.groups(bookId, docs.filter((s) => !covered.has(s.id)), q)
    : [];
  const variants =
    groups.length && rewrite
      ? await rewrite([{ id: 'Q1', question: q, languages: groups.map((g) => g.language) }])
      : [];
  const original: Route = { text: q, ids, terms: [], passages: [] };
  const alternatives = variantsFor(q, 'Q1', groups, variants);
  // A short follow-up can depend entirely on the selection or a part goal.
  // Keep that context local and separate from the original words and score.
  const context = options.context?.replace(options.question, ' ').replace(/\s+/g, ' ').trim();
  // The chapter title is automatic background, not a second question.
  // Keep a reader's selection and the current node or lesson goal separate.
  const detail = options.chapterTitle ? context?.replace(options.chapterTitle, ' ').trim() : context;
  const local: Route | undefined =
    detail && detail !== q && !(options.verified?.length && !options.chapterTitle)
      ? { text: detail, ids, terms: [], passages: [] }
      : undefined;
  await rankRoutes([original, ...alternatives, ...(local ? [local] : [])], options);
  const primary = hybridHits(raw, original.passages, q).slice(0, candidates);
  const lists = [primary];
  if (local) {
    const contextHits = hybridHits(await lexical(local.text, ids), local.passages, local.text);
    if (contextHits.length) lists.push(contextHits.slice(0, candidates));
  }
  if (glossary.length) lists.push(glossary);
  for (const route of alternatives) {
    const hits = await lexical(route.terms.join(' ').trim() || route.text, route.ids);
    if (consistent(original, route, hits))
      lists.push(hybridHits(hits, route.passages, route.text).slice(0, candidates));
  }
  if (!raw.length && lists.length === 1) {
    const expansion = expandBilingualQuery(q).slice(q.length).trim();
    if (expansion) lists.push(await lexical(expansion, ids));
    if (options.chapterTitle && !detail && !options.verified?.length)
      lists.push(await lexical(options.chapterTitle, ids));
  }
  return fusePassages(lists);
}
