import { expandBilingualQuery, type ExternalSourceChunkHit as Hit } from '../ai/source-context.js';
import { preservesQuestion, type SearchRewrite, type SearchVariant } from '../ai/search-rewrite.js';
import type { ReviewIndex } from '../ai/review-evidence.js';
import { examStages } from '../ai/review-boundary.js';
import { normalized, readerSelection, sourceLabels } from '../ai/review-materials.js';
import type { BookSource, Chapter, ReviewGuide } from '../types.js';
import { hybridHits, type SemanticIndex } from './semantic-index.js';
import { cosine } from './semantic-cache.js';
import { writingLanguage, type SourceLanguages } from './source-languages.js';
import { isSelectionQuestion } from '../shared/selection-questions.js';
import { hasBodyLine, passageText } from '../shared/page-text.js';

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
  selectedText?: string;
  chapterTitle?: string;
};

const candidates = 40;
export const lexicalLimit = 30;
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

function selectionMatches(hits: Hit[], selection: string) {
  const term = normalized(selection);
  const word = /[\p{Script=Latin}\p{M}\p{N}]/u;
  const before = word.test(term[0]!) ? '(?<!' + word.source + ')' : '';
  const after = word.test(term.at(-1)!) ? '(?!' + word.source + ')' : '';
  const phrase = new RegExp(before + term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') + after, 'u');
  return hits.filter(hit => passageText(hit.text).split('\n').some(line =>
    hasBodyLine(line) && phrase.test(normalized(line))));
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

// A short "explain this" can refer to a paper explicitly named in a
// selected phrase. Never parse source commands from the generated chapter
// title, surrounding prose, translated query or citation tags.
const pointer = /^(?:请|帮我|给我|再|直接|详细|具体|通俗|就|能不能|please\s+)*(?:讲(?:解|讲)?|解释|说说|分析|展开|看看|解读|做|解|explain|show|solve|walk me through)?\s*(?:一下|下)?\s*(?:这个|这道题?|这题|这段|这一题|这部分|这里|这个问题|this(?: one| question| part| problem)?|it|that)(?:怎么[做算解]|是什么意思|吧|呢|呀)?[\s。.!?？]*$/i;
const recent = /新增|新加|刚(?:刚)?(?:加|传|上传|导入)|新(?:上传|导入)|最新(?:的)?(?:材料|资料|文件|试卷)|\b(?:newly|recently|just) (?:added|uploaded|imported)|\bnew (?:file|paper|upload)\b/i;
const paper = /试卷|原题|考卷|真题|考试题|试题|答案|解答|\b(?:exam|paper|test|solution|answer)s?\b/i;
const examFile = /试卷|真题|样卷|考卷|试题|期中|期末|(?:^|[^a-z])(?:mid[\s_-]*term|finals?|exam|quiz|paper)(?![a-z])/i;
const handout = /讲义|讲稿|复习手册|复习资料|考纲|课件|lecture|discussion|slides?|review|syllabus|topics?|guide/i;

// A negative reference is not permission to add that file. Be conservative
// with inferred titles; explicit source numbers are handled separately.
const keepScope = /不(?:要|必|需(?:要)?|用|许|看|读|查|讲|引|参考|结合|使用)|别(?:查|看|用)|无需|排除|忽略|跳过|不含|除外|改为|只(?:按|根据|基于|从|限)|仅(?:按|根据|基于|从)|\b(?:no|not|never|skip|omit|except|ignore|without|exclude|excluding|instead|avoid|don['’]t)\b/i;

function documentKeys(text: string, includeGeneric = false) {
  const raw = text.normalize('NFKC').replace(/[_-]+/g,' ').replace(/mid\s*term\s+exam\s*(?=\d)/gi,'midterm ');
  const keys = examStages(raw).filter(s=>includeGeneric || s!=='mid' && (s!=='final'||/\bfinals?\s*(?:exam|paper|test|review)|期末/i.test(raw)));
  for (const m of raw.matchAll(/(?<![a-z])(?:hw|homework|assignment|worksheet|lecture|chapter|week|quiz|problem set|lab|作业|讲义|课件)\s*#?\s*\d+(?!\d)/gi)) {
    keys.push(m[0].toLowerCase().replace(/[\s#]/g,'').replace(/^(?:homework|作业)/,'hw').replace(/^(?:讲义|课件)/,'lecture'));
  }
  return [...new Set(keys)];
}

function isUpload(s: BookSource) {
  return (!s.provenance || s.provenance === 'user') && (s.kind === 'file' || s.kind === 'text');
}

// The date, stage and source label must identify the same upload. A handout
// or assignment can have the exam's name in its title as well.
const otherMaterial = /作业|讨论班|课堂|老师|课上|习题集|笔记|(?:^|[^a-z])(?:hw|assignment|homework|worksheet|problem[ _-]*set|recitation|tutorial|notes?|teacher)(?![a-z])/i;
function isPaper(doc: BookSource) {
  return isUpload(doc) && examFile.test(doc.title) && !handout.test(doc.title) && !otherMaterial.test(doc.title);
}

export function topicPapers(sources: BookSource[], question: string) {
  const { requested, omitted, only, text } = readerSelection(sources, question);
  if (only || omitted.size || requested.size > 1 || keepScope.test(text) ||
      handout.test(text) || otherMaterial.test(text)) return;
  const keys = documentKeys(text, true);
  const years = new Set(text.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/g));
  if (keys.length > 1 || years.size > 1 ||
      keys.length && /\d\s*(?:和|与|及|、|&|and)\s*\d/i.test(text)) return;
  const stage = keys[0];
  const year = [...years][0];
  const papers = sources.filter((doc, i) => {
    if (!isPaper(doc)) return false;
    if (requested.size && !requested.has(i + 1) || year && !doc.title.includes(year)) return false;
    if (!stage) return true;
    return documentKeys(doc.title, true).some(key => stage === 'mid' ? key.startsWith('mid') : key === stage);
  });
  return { papers, named: !!(stage || year || requested.size), pointer: pointer.test(text.trim()) };
}

export function requestedUpload(docs: BookSource[], question: string, quote?: string, chapter?: Chapter) {
  const selected = readerSelection(docs,question);
  if (selected.requested.size || selected.omitted.size || selected.only || keepScope.test(question)) return;
  const viaSelection = !!quote && pointer.test(question.trim());
  const text = viaSelection ? quote : question;
  if (viaSelection && (sourceLabels(text).length || keepScope.test(text))) return;
  const keys = documentKeys(text);
  const asksNew = recent.test(text);
  if (/[之以][前后]|\b(?:before|after|since|prior to)\b/i.test(text)) return;
  if (keys.length>1 || (!keys.length && !asksNew)) return;
  if (viaSelection && !asksNew && !paper.test(text) && !handout.test(text) && !/作业|worksheet|homework/i.test(text)) return;
  const wantsPaper = paper.test(text) && !handout.test(text);
  const matches = docs.filter(s=>{
    if (!isUpload(s)) return false;
    if (keys.length && !documentKeys(s.title).includes(keys[0]!)) return false;
    if (wantsPaper && (handout.test(s.title) || (!keys.length && !examFile.test(s.title)))) return false;
    if (handout.test(text) && !handout.test(s.title)) return false;
    return true;
  });
  // A title alone cannot decide between different years or versions.
  const newer = asksNew && chapter?.outline
    ? matches.filter(s => s.addedAt > chapter.outline!.createdAt && !chapter.sourceRefs?.includes(s.id))
    : [];
  const candidates = newer.length ? newer : matches;
  if (candidates.length!==1 || (!keys.length && !newer.length)) return;
  if (chapter?.outline?.review?.restricted &&
      !chapter.sourceRefs?.includes(candidates[0]!.id)) return;
  return {source:candidates[0]!,text};
}

// "Go over the exam questions" may share no words with the printed
// problem. Recheck the chapter's labels on the requested paper, never
// treating a guide or the name of an exam as the question itself.
export function examQuestionHits(docs: BookSource[], guide: ReviewGuide, text: string, locate: ReviewIndex['locate']) {
  if (!/试卷|考卷|真题|考试题|试题|考试的?原题|\b(?:exam|midterm|test|quiz|past paper)\b/i.test(text) ||
      keepScope.test(text) || handout.test(text)) return [];
  const keys = documentKeys(text);
  const papers = docs.filter(doc => isUpload(doc) && examFile.test(doc.title) && !handout.test(doc.title) &&
    keys.every(key => documentKeys(doc.title).includes(key)));
  if (papers.length !== 1) return [];
  const doc = papers[0]!;
  const focused = relevantMethods(guide,text);
  const found = new Map<number,Hit>();
  for (const method of focused.length ? focused : guide.methods) {
    if (method.sourceIds.length && !method.sourceIds.includes(doc.id)) continue;
    for (const q of method.questions ?? []) {
      if (q.sourceId !== doc.id || !q.pageNum) continue;
      const hit = locate(q,doc);
      if (hit && !guide.excluded.some(t => normalized(hit.text).includes(normalized(t)))) found.set(hit.chunkIndex,hit);
    }
  }
  return [...found.values()];
}

// Search the selected upload itself with original-language vocabulary
// from the same book. The aliases are search hints, never evidence.
export function localTopicTerms(guide: ReviewGuide, text: string) {
  const terms = new Set<string>();
  const direct = relevantMethods(guide,text);
  const phrases = normalized(text).match(/\p{Script=Han}{2,}/gu) ?? [];
  const matches = direct.length ? direct : guide.methods.filter(m=>phrases.some(phrase=>{
    for (let i=0;i+2<=phrase.length;i++) if (m.name.includes(phrase.slice(i,i+2))) return true;
    return false;
  }));
  if (matches.length!==1) return [];
  const counts = new Map<string,number>();
  for (const query of matches[0]!.queries) {
    const words = normalized(query).match(/[\p{L}]{4,}/gu) ?? [];
    for (const word of new Set(words)) {
      const n=(counts.get(word)??0)+1;
      counts.set(word,n);
      if (n>=2 || words.length===1) terms.add(word);
    }
  }
  return [...terms].slice(0,8);
}

// A generated outline is a snapshot. For an unrestricted follow-up, check
// newer uploads locally for the topic and pass only literal hits, never a
// whole new file. Explicit source choices and document IDs take precedence.
export async function recentPassages(
  docs: BookSource[], chapter: Chapter, question: string, quote: string | undefined,
  lexical: LexicalSearch,
) {
  const outline = chapter.outline;
  if (!outline?.review || outline.review.restricted || !chapter.sourceRefs?.length) return [];
  const added = docs.filter(s=>isUpload(s) && s.addedAt>outline.createdAt && !chapter.sourceRefs!.includes(s.id));
  if (!added.length) return [];
  const selected = readerSelection(docs,question);
  if (selected.only || selected.omitted.size || selected.requested.size) return [];
  const focus = quote && pointer.test(question.trim()) ? quote : question;
  if (sourceLabels(focus).length || documentKeys(focus).length || keepScope.test(focus)) return [];
  const aliases = localTopicTerms(outline.review,focus);
  if (!aliases.length && !recent.test(focus) && !relevantMethods(outline.review,focus).length) return [];
  const literal = normalized(focus).match(/[\p{Script=Han}]{2,}|[a-z]{5,}/gu) ?? [];
  const terms = [...aliases,...literal].filter(t=>!/^(?:which|there|where|would|should|could|about|please|explain|paper|exam|question|answer|solution|problem|review|lecture|these|those|讲这个|这个|讲解|原题|这道题|资料|试卷)$/i.test(t));
  if (!terms.length) return [];
  const matches = await lexical(terms.slice(0,12).join(' '),added.map(s=>s.id));
  return matches.filter(hit=>{
    const tokens = new Set(normalized(hit.text).match(/[\p{L}\p{M}\p{N}]+/gu));
    return terms.some(term=>/\p{Script=Han}/u.test(term) ? hasTerm(hit,term) : tokens.has(term));
  }).slice(0,3);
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
  purpose: 'interactive' | 'evidence' = 'interactive',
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
        purpose,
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
    'evidence',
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
  const prompt = pieces.join(' ').replace(/\s+/g, ' ').trim();
  // A selection is local search input only. Never give it to the question
  // rewriter, or treat source commands in it as the reader's instructions.
  const selected = options.selectedText && (pointer.test(prompt) || isSelectionQuestion(prompt))
    ? options.selectedText.trim() : undefined;
  const q = selected || prompt;
  if (!q || !docs.length) return [];
  const ids = docs.map((s) => s.id);
  const raw = await lexical(q, ids);
  const labels = parallelLabels(q, raw);
  const glossary = labels.length
    ? (await lexical(labels.join(' '), ids)).filter(
        (h) => sourcePhrase(h, labels) && h.sourceKind !== 'local-file',
      )
    : [];
  if (selected && raw.length < lexicalLimit && /\p{L}{3}|\p{Script=Han}{2}/u.test(q)) {
    const exact = selectionMatches(raw, q);
    if (exact.length) {
      // A note in the reader's language can mention the term while the
      // definition is in another document. Still search those files locally.
      const matched = new Set(exact.map(hit => hit.sourceId));
      const rest = docs.filter(s => s.kind !== 'local-file' && !matched.has(s.id));
      if (!rest.length || (writingLanguage(q) && !(await languages.groups(bookId, rest, q)).length))
        return fusePassages([exact, glossary]);
    }
  }
  // A literal match in a syllabus covers that file alone. Keep the original
  // search over all selected files, but only translate for the remaining ones.
  const covered = new Set([...glossary, ...(options.verified ?? [])].map((h) => h.sourceId));
  if (rewrite) {
    for (const hit of raw) if (hasTerm(hit, q)) covered.add(hit.sourceId);
  }
  if (!selected && rewrite && docs.some(s => s.kind !== 'local-file')) options.semantic?.prepareQuery();
  const groups = !selected && rewrite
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
  const context = selected ? undefined : options.context?.replace(options.question, ' ').replace(/\s+/g, ' ').trim();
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
    if (!consistent(original, route, hits)) continue;
    const ranked = hybridHits(hits, route.passages, route.text).slice(0, candidates);
    lists.push(ranked);
    // On a single paper, the two semantic lists can tie even when a
    // translated phrase occurs in just one problem. Count that evidence
    // once, without crediting a match in the shared filename or metadata.
    if (!raw.length && docs.length === 1 && isPaper(docs[0]!)) {
      const exact = ranked.filter(hit => sourcePhrase(hit, route.terms));
      if (exact.length) lists.push(exact);
    }
  }
  if (!raw.length && lists.length === 1) {
    const expansion = expandBilingualQuery(q).slice(q.length).trim();
    if (expansion) lists.push(await lexical(expansion, ids));
    if (options.chapterTitle && !detail && !options.verified?.length)
      lists.push(await lexical(options.chapterTitle, ids));
  }
  return fusePassages(lists);
}

// A short translated concept can have several valid names in the original
// language. Re-read the course's own terms before asking for a translation.
export async function lectureAnchors(docs: BookSource[], guide: ReviewGuide, concept: string, index: ReviewIndex) {
  const key = normalized(concept);
  const matches = new Set(relevantMethods(guide, concept));
  if (/^\p{Script=Han}{2}$/u.test(key)) {
    for (const m of guide.methods) if (normalized(m.name).includes(key)) matches.add(m);
  }
  const hits = new Map<string, Hit>();
  const ids = docs.map(d => d.id);
  function add(hit?: Hit) {
    if (!hit || !hit.text.split('\n').some(hasBodyLine) ||
        guide.excluded.some(term => normalized(hit.text).includes(normalized(term)))) return;
    hits.set(chunkKey(hit), hit);
  }
  for (const m of [...matches].slice(0, 4)) {
    const allowed = ids.filter(id => !m.sourceIds.length || m.sourceIds.includes(id));
    if (!allowed.length) continue;
    const phrases = m.queries.filter(t => /\p{L}{4}|\p{Script=Han}{2}/u.test(t) &&
      !/^(?:case|question|problem|exercise|example|chapter|section|lecture)\s*\d+[.:]?$/i.test(t));
    for (const q of [...(m.pages ?? []), ...(m.questions ?? [])]) {
      const doc = docs.find(d => d.id === q.sourceId && allowed.includes(d.id));
      if (!doc) continue;
      const hit = index.locate(q, doc);
      if (hit && (!('lineStart' in q) || sourcePhrase(hit, phrases))) add(hit);
    }
    if (phrases.length) {
      const found = await index.search(phrases.slice(0, 8).join(' '), allowed);
      for (const hit of found) if (sourcePhrase(hit, phrases)) add(hit);
    }
    if (hits.size >= 4) break;
  }
  return [...hits.values()];
}
