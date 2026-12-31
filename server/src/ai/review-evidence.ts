import {askedProblems, printedProblemNumbers} from './numbered-recall.js';
import type { BookSource, ReviewGuide, ReviewMethod, ReviewQuestion } from '../types.js';
import { hasBodyLine, passageText, withoutPagePlaceholders } from '../shared/page-text.js';
import { buildChunksForSource } from './source-chunks.js';
import {
  formatCitationTag,
  renderExcerpts,
  type ExternalSourceChunkHit as Hit,
  type GroundedSourceContext,
} from './source-context.js';
import {
  activeLearning, answerLead, answerMarker, caseAnswer, caseQuestions, containsQuestion, isSolutionBook,
  materialRole, normalized, startsScopeList,
} from './review-materials.js';
import { caseSpan } from './review-spans.js';
import { figureContext } from './figure-context.js';
import { linkedExercise } from './exercise-context.js';
import { answerBook, exerciseHeading, exerciseWord, markingGuide, ordinalDigits } from './exercise-markers.js';
import { localSpans, matchesQuestion, originalNumbers, reviewFocus } from './review-focus.js';

export type ReviewIndex = {
  supplement?: (tasks: {index:number; name:string; ids:string[]}[]) =>
    Promise<{index:number; hit:Hit; term:string}[]>;
  related?: (queries: string[], ids: string[]) => Promise<Hit[][]>;
  problems?: (doc: BookSource,numbers:Set<number>)=>Hit[][];
  search: (query: string, ids?: string[]) => Promise<Hit[]>;
  read: (id: string) => BookSource | undefined;
  opening: (id: string) => string;
  neighbor: (hit: Hit, offset: number) => Hit | undefined;
  locate: (question: ReviewQuestion, doc: BookSource) => Hit | undefined;
};

const sampleText =
  /(?:^|\n)\s*(?:#+\s*)?(?:(?:problem|q(?:uestion)?|exercise|example|case)\s*\d+|(?:例题?|习题|题目)\s*\d+|第\s*\d+\s*题|求证|计算下列|试分析|试比较|简述)/i;
const englishStopWords = new Set('the this that your you and are with for who can will not have from how what when would should does same both all has was'.split(' '));
const keyText =
  /评分|解答|参考答案|判分|给分|扣分|得分|解析|适用条件|关键步骤|标准答案|rubric|mark(?:ing)? scheme|answer key|(?:^|\n)#+\s*solution|worked example/i;
const questionHeading = new RegExp('^(?:#+\\s*)?'+exerciseHeading.source,'iu');
const problemNumber = new RegExp('^[\\s#*•-]*(?:'+exerciseWord+'|题目|例题|第)\\s*#?\\s*(\\p{Nd}+)','iu');
const headerOnly = new RegExp(questionHeading.source+'[：:.、]?$','iu');
const evidenceRoles = [
  /评分|判分|给分|评分细则|得分|rubric|mark(?:ing)? scheme/i,
  /定义|原理|因此|推导|证明|解释|definition|theorem|derivation|because/i,
  /适用|前提|必须|仅当|条件|假设|unless|assumption|requirement|provided that/i,
  /反例|例外|易错|陷阱|偏差|纠错|反驳|扣分|失效|exception|pitfall|counterexample|invalid/i,
  /解题步骤|参考答案|答题要点|解答|解析|answer key|worked solution/i,
];
const numbered = new RegExp('^(?:'+exerciseWord+'|题|第)\\s*#?\\s*(\\p{Nd}+)(?:题)?$','iu');

function termsFor(method: ReviewMethod) {
  return Array.from(new Set([...method.queries, ...method.scope, method.name].map(normalized).filter(Boolean)));
}

function signal(text: string, term: string) {
  const num = numbered.exec(term);
  if (num) {
    const i = ordinalDigits(num[1]!);
    return new RegExp(
      '(?:(?<![a-z0-9])'+exerciseWord+'\\s*#?\\s*' +
        i +
        '(?!\\d)|第\\s*' +
        i +
        '\\s*题|(?:例题|题目|习题)\\s*' +
        i +
        '(?!\\d))',
      'i',
    ).test(ordinalDigits(text))
      ? 9
      : 0;
  }
  if (text.includes(term)) return term.length >= 3 ? 6 : 3;
  const words = (term.match(/[\p{L}][\p{L}\p{M}\p{N}_-]{2,}/gu) ?? [])
    .filter(w => !/[\p{Script=Han}]/u.test(w) && !englishStopWords.has(w));
  const tokens = [...words, ...Array.from(term.matchAll(/(?=([\u3400-\u9fff]{2}))/g), m => m[1]!)];
  const hits = tokens.filter(t => text.includes(t)).length;
  return hits >= 2 && hits * 2 >= tokens.length ? (3 * hits) / tokens.length : 0;
}

function fingerprint(text: string) {
  return normalized(text)
    .replace(/<!--\s*page:\d+\s*-->|(?:^|\s)(?:page|第)\s*\d+\s*页?(?=\s|$)/gi, ' ')
    .replace(/\s/g, '');
}

function shingles(text: string) {
  const grams = new Set<string>();
  for (let i = 0; i + 5 <= text.length; i++) grams.add(text.slice(i, i + 5));
  return grams;
}

function resembles(a: Set<string>, b: Set<string>) {
  if (a.size < 25 || b.size < 25) return false;
  let overlap = 0;
  for (const gram of a) if (b.has(gram)) overlap++;
  return overlap / (a.size + b.size - overlap) > 0.84;
}

// Importers can mark every text box on a slide as a Markdown heading.
// Keep explanatory text, but never treat a title or an image marker alone as proof.
export function hasReviewBody(raw: string) {
  return withoutPagePlaceholders(passageText(raw)).replace(/<!--[^>]*-->|[\[\]【】\uFFFD]/g, '').split('\n').some(hasBodyLine);
}

// Follow a multi-slide explanation across page breaks, but not an
// unrelated exercise. Compare the actual slide titles, not inherited headings.
function continuesExplanation(a: string, b: string) {
  const title = (s: string) => normalized(s.match(/^#{1,6}[ \t]+([^\n]+)/)?.[1] ?? '');
  const heading = title(a);
  const next = title(b);
  if (heading && next && (heading === next || heading.startsWith(next + ':') || next.startsWith(heading + ':'))) return true;
  const words = (s: string) => new Set(normalized(s).match(/[a-z]{4,}|[\u3400-\u9fff]{2,}/g)?.filter(w => !englishStopWords.has(w)));
  const other = words(b);
  return [...words(a)].filter(w => other.has(w)).length >= 3;
}

// Scope text answers "is it on the exam?". It is kept separate from evidence for solving the question.
export async function selectReviewEvidence(
  sources: BookSource[],
  guide: ReviewGuide,
  query: string,
  budget: number,
  refs: string[] | undefined,
  index: ReviewIndex,
  questionsOnly = false,
) {
  const positions = new Map(sources.map((s, i) => [s.id, i + 1]));
  const scope = new Set(guide.scopeSourceIds);
  const scopeLabels = new Set(guide.methods.flatMap(m => m.scope.map(normalized)));
  const allowed = new Set(refs?.length || guide.restricted ? refs : sources.map(s => s.id));
  const methods = guide.methods.map(m => ({
    terms: termsFor(m),
    requested: new Set([...m.queries.flatMap(askedProblems), ...(m.questions ?? []).flatMap(q => printedProblemNumbers(q.label))]),
    ids: new Set(m.sourceIds),
    questions: m.questions ?? [],
    pages: m.pages ?? [],
  }));
  const pool = new Map<string, Hit>();
  const appendix = new Map<string, number>();
  const unreadable: Hit[] = [];
  const validHit = (hit: Hit, caption = false) => {
    if (positions.has(hit.sourceId) && hit.text.trim()) {
      // A scope notice, questions and solutions can share one file. Blank only
      // administrative/excluded lines, retaining the source's original line offsets.
      let inList = scope.has(hit.sourceId);
      const body = hit.text
        .split('\n')
        .map(line => {
          const text = normalized(line);
          if (startsScopeList(text)) {
            inList = true;
            return '';
          }
          if (inList && scopeLabels.has(text.replace(/^[#\d.、)•\s-]+/, '').replace(/[。.]+$/, '')))
            return '';
          if (text && !scope.has(hit.sourceId)) inList = false;
          if (
            guide.excluded.some(t => text.includes(normalized(t))) &&
            !methods.some(m => m.terms.some(t => !numbered.test(t) && text.includes(t)))
          )
            return '';
          return line;
        })
        .join('\n');
      if (!body.trim()) return;
      hit = { ...hit, text: body };
      if ((!caption && !hasReviewBody(hit.text) && !headerOnly.test(hit.text.trim())) || /^case\s*\d+[.:：]?$/i.test(hit.text.trim())) {
        if (hit.pageNum) unreadable.push(hit);
        return;
      }
      return hit;
    }
  };
  const add = (hit: Hit) => {
    // Capture a combined volume's answer boundary before cutting out the
    // numbered span, since the appendix heading itself may be cut away.
    const marker = answerBook.exec(hit.text);
    if (marker && hit.lineStart) {
      const line = hit.lineStart + hit.text.slice(0, marker.index).split('\n').length - 1;
      appendix.set(hit.sourceId, Math.min(line, appendix.get(hit.sourceId) ?? Infinity));
    }
    const valid = validHit(hit);
    if (valid) pool.set(valid.sourceId + '#' + valid.chunkIndex, valid);
  };
  const docs = sources;
  const bound = docs.filter(s => allowed.has(s.id));
  const read = new Set<string>();
  const solutions = new Map<string, boolean>();
  let room = Math.max(36_000, budget * 3);
  // Short worksheets need the actual text even when the paper and the exam use different languages.
  const priority = (s: BookSource) =>
    Number(!methods.some(m => m.ids.has(s.id))) * 3 + Number(materialRole(s.title) === '参考');
  for (const s of [...bound].sort((a, b) => priority(a) - priority(b) || a.charCount - b.charCount)) {
    if (s.charCount > room || s.charCount > 24_000 || read.size >= 32) continue;
    const full = s.content !== undefined ? s : index.read(s.id);
    if (!full?.content) continue;
    room -= s.charCount;
    read.add(s.id);
    for (const chunk of buildChunksForSource(full.content)) {
      add({
        ...chunk,
        sourceId: s.id,
        sourceTitle: s.title,
        sourceKind: s.kind,
        sourceOrigin: s.origin,
        provenance: s.provenance,
        authorityLabel: s.meta?.authorityLabel,
      });
    }
  }
  const docById = new Map(bound.map(s => [s.id, s]));
  for (const q of methods.flatMap(m => [...m.questions, ...m.pages])) {
    const doc = docById.get(q.sourceId);
    if (!doc || read.has(q.sourceId)) continue;
    const hit = index.locate(q, doc);
    if (hit) add(hit);
  }
  const remaining = bound.filter(s => !read.has(s.id)).map(s => s.id);
  const recall = guide.restricted
    ? []
    : docs.filter(s => !allowed.has(s.id) && (!s.provenance || s.provenance === 'user')).map(s => s.id);
  const jobs = new Map<string, string[]>();
  for (const m of methods) {
    // Start each search with the method itself and its original-language terms. A long chapter
    // description otherwise consumes the FTS token limit before the last objective is seen.
    const phrases = m.terms.filter(t => !numbered.test(t));
    for (const term of phrases.length ? phrases : m.terms) {
      if (remaining.length) jobs.set('b:' + term, remaining);
      if (recall.length) jobs.set('r:' + term, recall);
    }
  }
  if (remaining.length && query) jobs.set('b:' + query, remaining);
  for (const [key, ids] of jobs) for (const hit of await index.search(key.slice(2), ids)) add(hit);

  // Retrieve related candidates for every method. Semantic proximity breaks ties and
  // broadens the candidate pool, but never replaces a verified term or page.
  const ranked = await index.related?.(guide.methods.map(m =>
    [m.name, ...m.scope, ...m.queries.slice(0,3)].join(' ')), [...allowed]) ?? [];
  const semanticRank = ranked.map(group=>{
    const rank = new Map<string,number>();
    group.forEach((hit,i)=>{
      if (!allowed.has(hit.sourceId)) return;
      add(hit);
      rank.set(hit.sourceId+'#'+hit.chunkIndex, i);
    });
    return rank;
  });
  // A translation can locate a passage, but is never inserted into the
  // guide or shown in place of that passage. Recheck the returned words
  // against this method's own permitted sources after all exclusions.
  const verified = new Map<string, Set<number>>();
  if (index.supplement) {
    const gaps = methods.flatMap((m, i) => {
      if (m.questions.length || m.pages.length || m.requested.size) return [];
      const ids = bound.filter(s => !scope.has(s.id) && s.kind !== 'local-file' &&
        (!m.ids.size || m.ids.has(s.id))).map(s=>s.id);
      if (!ids.length || [...pool.values()].some(hit => ids.includes(hit.sourceId) &&
          m.terms.some(t=>t.length>=2 && normalized(hit.text).includes(t)))) return [];
      return [{index:i,name:guide.methods[i]!.name,ids}];
    });
    if (gaps.length) for (const {index:i,hit,term} of await index.supplement(gaps)) {
      if (!gaps.some(g=>g.index===i && g.ids.includes(hit.sourceId))) continue;
      const real = validHit(hit);
      if (!real || !normalized(real.text).includes(normalized(term)) ||
        guide.excluded.some(t=>normalized(real.text).includes(normalized(t)))) continue;
      const key = real.sourceId+'#'+real.chunkIndex;
      if (!pool.has(key)) pool.set(key, real);
      const confirmed = verified.get(key) ?? new Set<number>();
      confirmed.add(i);
      verified.set(key,confirmed);
    }
  }
  // Replace a whole search hit with every requested span that starts in it.
  // Two questions on the same page can have different continuations.
  const continuations = new Map<Hit, Hit[]>();
  const questionSources = new Set(methods.flatMap(m => m.questions.map(q => q.sourceId)));
  for (const doc of bound) {
    const wanted = new Set(methods.flatMap(m => m.ids.size && !m.ids.has(doc.id) ? [] : [...m.requested]));
    if (!wanted.size) continue;
    const indexed = index.problems?.(doc, wanted);
    if (indexed && !indexed.length && !questionSources.has(doc.id)) continue;
    const spans = indexed?.length ? indexed : localSpans(doc, wanted, pool.values());
    for (const [first, ...rest] of spans) {
      if (!first) continue;
      pool.delete(first.sourceId + '#' + first.chunkIndex);
      const hit = validHit(first);
      if (hit) continuations.set(hit, rest);
    }
  }
  const hits = [...pool.values(), ...continuations.keys()];
  // A clipped heading may have another problem before or after it in the
  // original chunk. Do not jump over that boundary when expanding a seed.
  function neighbor(hit: Hit, offset: number) {
    if (continuations.has(hit)) {
      const full = index.neighbor(hit, 0);
      if (offset > 0 && hit.lineEnd && full?.lineEnd && hit.lineEnd < full.lineEnd) return;
      if (offset < 0 && hit.lineStart && full?.lineStart && hit.lineStart > full.lineStart) return;
    }
    return index.neighbor(hit, offset);
  }
  const cases = caseQuestions(hits);
  for (const id of new Set(hits.map(hit => hit.sourceId))) {
    const title = docById.get(id)?.title;
    solutions.set(id, isSolutionBook(index.opening(id), title) || markingGuide.test(title ?? ''));
  }
  const all = hits
    .map(hit => {
      const text = normalized(hit.text);
      const role = materialRole(hit.sourceTitle);
      const solution = solutions.get(hit.sourceId) || (hit.lineStart ?? 0) >= (appendix.get(hit.sourceId) ?? Infinity);
      const activity = activeLearning(hit.text);
      const answeredCase = caseAnswer.test(hit.text);
      const key = solution || keyText.test(hit.sourceTitle + ' ' + text) || answerMarker.test(hit.text) || answeredCase || activity?.answer;
      const anchored = methods.map(m => m.questions.filter(q => matchesQuestion(hit, q)));
      const printed = printedProblemNumbers(hit.text);
      const example = !solution && !answeredCase && (activity ? activity.question : anchored.some(a => a.length) ||
        printed.length > 0 || sampleText.test(hit.text) || cases.has(hit) || (!key && role === '题目'));
      const support = key || !example;
      const needsBody = headerOnly.test(hit.text.trim());
      const span = continuations.get(hit);
      const tail = example && (needsBody || /[：:（(=+，,]$/.test(hit.text.trim()))
        ? (span ? span[0] : index.neighbor(hit, 1)) : undefined;
      const next = tail && !questionHeading.test(tail.text.trim()) && !activeLearning(tail.text) ? validHit(tail) : undefined;
      const roles = support
        ? evidenceRoles.flatMap((regex, i) => (regex.test(text + ' ' + hit.sourceTitle) ? [i] : []))
        : [];
      const outside = guide.excluded.some(
        term => text.includes(normalized(term)) || normalized(hit.heading ?? '').includes(normalized(term)),
      );
      const located = methods.map(m => m.pages.filter(p => p.sourceId === hit.sourceId &&
        p.pageNum === hit.pageNum && containsQuestion(hit.text, p.label)));
      const strength = methods.map((m, i) => {
        if (questionsOnly && solution) return 0;
        if (guide.restricted && m.ids.size && !m.ids.has(hit.sourceId)) return 0;
        if (needsBody && !next) return 0;
        if (anchored[i]!.length) return 25;
        if (printed.length && m.requested.size && !printed.some(n=>m.requested.has(n))) return 0;
        if ((solution || printed.length) && m.questions.some(q => q.sourceId === hit.sourceId)) return 0;
        if (solution && printed.length && m.ids.size && !m.ids.has(hit.sourceId)) return 0;
        if (activity && m.questions.some(q => q.sourceId === hit.sourceId) &&
          !m.questions.some(q => q.sourceId === hit.sourceId && activeLearning(q.label)?.number === activity.number)) return 0;
        if (example && m.questions.some(q => solutions.get(q.sourceId) === false && (printed.length || (!key && q.pageNum)))) return 0;
        if (questionHeading.test(hit.text.trim()) && !key && m.questions.some(q => q.sourceId === hit.sourceId))
          return 0;
        if (located[i]!.length && !outside && allowed.has(hit.sourceId) && !scope.has(hit.sourceId)) return 18;
        if (!outside && verified.get(hit.sourceId+'#'+hit.chunkIndex)?.has(i)) return 8;
        const signals = m.terms.map(t => signal(text, t));
        const match = Math.max(0, ...signals);
        const explicit = m.ids.has(hit.sourceId);
        const rank = semanticRank[i]?.get(hit.sourceId+'#'+hit.chunkIndex);
        if (!match || (outside && match < 6) || (!allowed.has(hit.sourceId) && match < 6)) return 0;
        // Generic headings such as "Question 1" are only meaningful within the assigned paper.
        if (!explicit && signals.every((v, i) => !v || numbered.test(m.terms[i]!))) return 0;
        return (
          (match +
            Math.min(4, signals.filter(Boolean).length - 1) +
            (explicit ? 3 : 0) +
            (rank === undefined ? 0 : 4 / (rank + 1)) +
            (m.terms.includes(normalized(hit.text.match(/^#+\s+(.+)$/m)?.[1] ?? '')) ? 5 : 0) +
            (key ? 3 : 0) +
            (role === '讲义' ? 1 : 0)) *
          (hit.provenance && hit.provenance !== 'user' ? 0.45 : 1) *
          (outside ? 0.35 : 1)
        );
      });
      const fingerprintText = fingerprint(hit.text);
      return {
        hit,
        example,
        support,
        solution,
        strength,
        anchored,
        // A method may need several distinct concepts. Reward each exact
        // source phrase once, without expanding a bank of near-identical problems.
        objectives: guide.methods.map((m, i) => [
          ...located[i]!.map(p => p.sourceId+'#'+p.pageNum),
          ...(m.scope.length > 1 ? m.scope.filter(s => text.includes(normalized(s))) : []),
          ...(support && !solution && !example && allowed.has(hit.sourceId) && methods[i]!.ids.has(hit.sourceId)
            ? m.queries.map(normalized).filter(t => t.length >= 3 && !numbered.test(t) && text.includes(t))
            : []),
        ]),
        roles,
        next,
        fingerprintText,
        grams: shingles(fingerprintText),
      };
    })
    .filter(c => c.strength.some(s => s > 0));
  // A keyword shared by many subjects is not a reason to exchange a planned
  // question for a shorter one from an unrelated paper.
  for (const [i, m] of methods.entries()) {
    if (!all.some(c => c.example && m.ids.has(c.hit.sourceId) && c.strength[i]! >= 9)) continue;
    const localSupport = all.some(c => c.support && m.ids.has(c.hit.sourceId) && c.strength[i]! >= 9);
    for (const c of all) {
      if (m.ids.has(c.hit.sourceId) || c.anchored[i]!.length) continue;
      if (c.example || (localSupport && !allowed.has(c.hit.sourceId))) c.strength[i] = 0;
    }
  }
  const titles = new Set<Hit>();
  const evidence = methods.map(method => {
    const skipped = unreadable.find(h => allowed.has(h.sourceId) && (!method.ids.size || method.ids.has(h.sourceId)) &&
      method.terms.some(term => signal(normalized(h.text), term) >= 3) &&
      !hits.some(p => p.sourceId === h.sourceId && p.pageNum === h.pageNum));
    if (skipped) titles.add(skipped);
    return {
      examples: [] as string[],
      support: [] as string[],
      answers: [] as string[],
      linkedQuestions: [] as string[],
      contrasts: [] as string[],
      primary: false,
      ...(skipped ? { unreadable: 'S' + positions.get(skipped.sourceId) + ' 第 ' + skipped.pageNum + ' 页' } : {}),
    };
  });
  const filled = methods.map(() => new Set<number>());
  const objectives = methods.map(() => new Set<string>());
  const selected: Array<Hit & { sourceIndex: number }> = [];
  const originals = new Map<Hit, number[]>();
  const covered = new Set<ReviewQuestion>();
  const included = new Set<string>();
  const picked: typeof all = [];
  const excluded = guide.excluded.map(normalized);
  const expanded = new Set<Hit>();
  // When a planned task has no candidates, leave room for its one
  // targeted lookup before spending the full budget on related passages.
  const missing = methods.some((method,i) =>
    !all.some(c => c.strength[i]) ||
    (method.questions.length > 0 && !all.some(c => c.strength[i] && c.example)) ||
    (method.questions.some(q => q.contrast) && !all.some(c => c.strength[i] && c.anchored[i]!.some(q => q.contrast))));
  let remainingBudget = missing && all.length ? Math.floor(budget*0.8) : budget;
  const cost = (h: Hit) =>
    h.text.length + h.sourceTitle.length + (h.authorityLabel?.length ?? 0) + (h.heading?.length ?? 0) + 68;
  function take(h: Hit, numbers?: number[]) {
    if (included.has(fingerprint(h.text)) || cost(h) > remainingBudget) return;
    const excerpt = { ...h, sourceIndex: positions.get(h.sourceId)! };
    const answer = questionsOnly && answerMarker.exec(h.text);
    if (answer && answer.index > 0 && numbers?.length === 1) {
      excerpt.text = h.text.slice(0, answer.index).trimEnd();
      excerpt.heading = undefined;
      if (h.lineStart) excerpt.lineEnd = h.lineStart + excerpt.text.split('\n').length - 1;
    }
    selected.push(excerpt);
    if (numbers?.length) originals.set(excerpt, numbers);
    included.add(fingerprint(h.text));
    remainingBudget -= cost(excerpt);
    return formatCitationTag(excerpt.sourceIndex, excerpt);
  }

  // Greedy weighted coverage: first cover unseen methods, then the missing question or solution
  // for each one. Another popular fragment has zero value when it contributes no new evidence.
  let supplement = false;
  while (remainingBudget > 0) {
    let best: (typeof all)[number] | undefined,
      gain = 0;
    for (const c of all) {
      const bytes = cost(c.hit) + (c.next ? cost(c.next) : 0);
      if (included.has(c.fingerprintText) || bytes > remainingBudget) continue;
      let value = 0;
      for (const [i, w] of c.strength.entries()) {
        const ev = evidence[i]!;
        if (!w) continue;
        const newTask = !ev.support.length && !ev.examples.length;
        const fills =
          (c.example && !ev.examples.length ? 1 : 0) +
          (c.support && !ev.support.length ? 1 : 0) +
          Number(c.anchored[i]!.some(q => !covered.has(q)));
        if (!supplement && !newTask && !fills) continue;
        const newRoles = c.roles.filter(role => !filled[i]!.has(role)).length;
        const newObjectives = c.objectives[i]!.filter(t => !objectives[i]!.has(t)).length;
        value += w * (fills + (newTask ? 3 : 0) + newRoles * 0.32 + newObjectives);
      }
      if (!value) continue;
      // Keep differences in conditions, numbers and signs. Penalize near-copies only
      // when the same methods are represented by the earlier passage.
      if (picked.some(p => c.strength.every((s, i) => !s || p.strength[i]) && resembles(c.grams, p.grams)))
        value *= 0.15;
      value /= Math.sqrt(360 + bytes);
      if (value > gain) {
        gain = value;
        best = c;
      }
    }
    if (!best && !supplement) {
      supplement = true;
      for (const candidate of picked) includeExercise(candidate);
      continue;
    }
    if (!best) break;
    const numbers = best.example ? originalNumbers(best.hit) : undefined;
    const tag = take(best.hit, numbers);
    if (!tag) break;
    picked.push(best);
    const tags = [tag];
    if (best.next) {
      const nextTag = take(best.next, numbers);
      if (nextTag && nextTag !== tag) tags.push(nextTag);
    }
    for (const extra of continuations.get(best.hit) ?? []) {
      const part = validHit(extra);
      if (!part || excluded.some(t => normalized(part.text).includes(t))) break;
      const extraTag = take(part, numbers);
      if (extraTag && !tags.includes(extraTag)) tags.push(extraTag);
    }
    const append = (list: string[]) => list.push(...tags.filter(t => !list.includes(t)));
    for (const [i, w] of best.strength.entries()) {
      if (!w) continue;
      for (const q of best.anchored[i]!) covered.add(q);
      if (best.example) append(evidence[i]!.examples);
      if (questionsOnly && best.example && best.anchored[i]!.length) append(evidence[i]!.linkedQuestions);
      if (best.solution && (best.anchored[i]!.length ||
          (methods[i]!.ids.has(best.hit.sourceId) && printedProblemNumbers(best.hit.text).some(n=>methods[i]!.requested.has(n)))))
        append(evidence[i]!.answers);
      if (best.example && best.anchored[i]!.some(q => q.contrast)) evidence[i]!.contrasts.push(tag);
      if (best.example && best.anchored[i]!.some(q => !q.contrast)) evidence[i]!.primary = true;
      if (best.support) append(evidence[i]!.support);
      for (const role of best.roles) filled[i]!.add(role);
      for (const goal of best.objectives[i]!) objectives[i]!.add(goal);
    }
    if (supplement) includeExercise(best);
  }
  // A guide can point at a continuation rather than the original question.
  // Cover the other tasks first, then use the remaining room for that same
  // exercise, ahead of duplicate diagrams and adjacent definitions.
  function includeExercise(c: (typeof all)[number]) {
    const { hit } = c;
    if (!hit.pageNum || scope.has(hit.sourceId) || !allowed.has(hit.sourceId)) return;
    const parts = linkedExercise(hit, neighbor, excluded);
    // Some "Solutions" PDFs actually print the question before the worked
    // answer. Require both a real task and a separate answer marker.
    const combined = c.solution && !questionsOnly && parts.some(p => p.answer || answerMarker.test(p.hit.text)) &&
      parts.some(p => !p.answer && /[?？]|请(?:求|计算|说明)|\b(?:find|show|solve|explain|calculate|determine|prove|compute)\b/i
        .test(p.hit.text.split(answerMarker,1)[0]!));
    if (!combined && parts.every(p => !p.answer && p.hit.pageNum === hit.pageNum)) return;
    const tasks = methods.flatMap((m, i) => {
      if (m.ids.size && !m.ids.has(hit.sourceId)) return [];
      const anchored = m.questions.some(q => parts.some(p => matchesQuestion(p.hit, q)));
      return anchored || (c.strength[i] && !m.questions.length) ? [i] : [];
    });
    if (!tasks.length) return;
    expanded.add(hit);
    const stems = new Set(parts.filter(p => !p.answer).map(p => p.hit.pageNum));
    for (const {hit: part, answer} of parts) {
      const present = selected.find(s => s.sourceId === part.sourceId && s.chunkIndex === part.chunkIndex &&
        s.lineStart === part.lineStart);
      if (present && answer) originals.delete(present);
      if (questionsOnly && answer) {
        if (present) {
          selected.splice(selected.indexOf(present), 1);
          remainingBudget += cost(present);
        }
        continue;
      }
      const usable = validHit(part);
      if (!usable) continue;
      const tag = present ? formatCitationTag(positions.get(part.sourceId)!,part)
        : take(usable, !answer && !c.solution ? printedProblemNumbers(part.text) : undefined);
      if (!tag) continue;
      for (const i of tasks) {
        const ev = evidence[i]!;
        const tags = answer || (c.solution && !combined) ? ev.support : ev.examples;
        if (!tags.includes(tag)) tags.push(tag);
        if (questionsOnly && !c.solution && !ev.linkedQuestions.includes(tag)) ev.linkedQuestions.push(tag);
        // Only the statement belongs in the question position. Alternative
        // derivations are evidence, not additional mandatory subquestions.
        if (answer && !stems.has(part.pageNum)) ev.examples = ev.examples.filter(t => t !== tag);
      }
    }
  }
  // Only spend space on chart context after every method has had a turn.
  for (const c of picked) {
    for (const extra of figureContext(c.hit, neighbor)) {
      if (excluded.some(term => normalized(extra.text).includes(term))) continue;
      // A title alone is insufficient as primary evidence. It can still
      // carry the units or column labels for an already selected figure.
      const part = validHit(extra,true);
      if (part) take(part);
    }
  }
  for (const c of picked) {
    const { hit } = c;
    const source = docById.get(hit.sourceId);
    if (!source || !hit.pageNum || c.solution || scope.has(hit.sourceId) ||
        (source.meta?.docFormat !== 'pptx' && materialRole(source.title) !== '讲义')) continue;
    const tasks = methods.flatMap((m, i) => c.strength[i] && (c.anchored[i]!.length ||
      (!m.questions.length && (!m.ids.size || m.ids.has(hit.sourceId)))) ? [i] : []);
    if (!tasks.length) continue;
    const span = caseSpan(hit, index.neighbor, excluded).flatMap(slide => {
      const valid = validHit(slide.hit);
      return valid ? [{ ...slide, hit: valid }] : [];
    });
    if (!span.some(s => s.prompt)) continue;
    expanded.add(hit);
    // A long derivation must not crowd out the later question or its inputs.
    // Presentation order is restored by groundReview after selection.
    const priority = (s: typeof span[number]) => s.prompt || s.answer || s.condition || s.number ? 0 : s.step ? 2 : 1;
    span.sort((a, b) => priority(a) - priority(b));
    for (const slide of span) {
      const extra = slide.hit;
      const already = selected.some(s => s.sourceId === extra.sourceId && s.chunkIndex === extra.chunkIndex);
      const tag = already ? formatCitationTag(positions.get(extra.sourceId)!, extra) : take(extra);
      if (!tag) continue;
      for (const i of tasks) {
        const { examples, support, answers } = evidence[i]!;
        const tags = slide.prompt ? examples : support;
        if (!tags.includes(tag)) tags.push(tag);
        if (slide.answer && !answers.includes(tag)) answers.push(tag);
      }
    }
  }
  // Teachers often repeat one subquestion per following slide, then give
  // its answer. Require overlap or an immediately adjacent bare answer. Keep
  // the source/page of each answer, even if the search terms occur only in the stem.
  for (const c of picked) {
    if (questionsOnly || !c.example || !c.hit.pageNum || expanded.has(c.hit) || answerMarker.test(c.hit.text)) continue;
    const stem = fingerprint(c.hit.text);
    const activity = activeLearning(c.hit.text);
    let prev = c.next ?? c.hit;
    while (remainingBudget > 0) {
      const hit = neighbor(prev, 1);
      if (!hit || hit.sourceId !== prev.sourceId || hit.chunkIndex <= prev.chunkIndex || !hit.pageNum) break;
      const answer = validHit(hit);
      const marker = answer && answerMarker.exec(answer.text);
      if (!answer) break;
      const paired = activeLearning(answer.text);
      if (paired) {
        if (!paired.answer || paired.number !== activity?.number || answer.pageNum! - prev.pageNum! > 1 ||
            excluded.some(term => normalized(hit.text).includes(term))) break;
      } else {
        if (!marker) break;
        const number = problemNumber.exec(answer.text.slice(marker.index + marker[0].length))?.[1];
        if (number && number !== problemNumber.exec(c.hit.text)?.[1]) break;
        const lead = fingerprint(answerLead(answer.text));
        if (lead ? lead.length < 8 || !stem.includes(lead) : prev !== c.hit && prev !== c.next) break;
      }
      const tag = formatCitationTag(positions.get(answer.sourceId)!, answer);
      const already = selected.some(s => s.sourceId === answer.sourceId && s.chunkIndex === answer.chunkIndex);
      if (!already && !take(answer)) break;
      for (const [i, strength] of c.strength.entries()) {
        if (!strength) continue;
        const { support, answers } = evidence[i]!;
        if (!support.includes(tag)) support.push(tag);
        if (!answers.includes(tag)) answers.push(tag);
      }
      prev = answer;
    }
  }
  // Give contiguous definitions and worked steps the space left over
  // after the primary problems, solutions and distinct objectives.
  for (const c of picked) {
    if (!c.hit.pageNum || c.example || c.solution || expanded.has(c.hit) || scope.has(c.hit.sourceId)) continue;
    const tasks = methods.flatMap((m, i) => c.strength[i] && !m.questions.length && m.ids.has(c.hit.sourceId) &&
      c.objectives[i]!.length ? [i] : []);
    if (!tasks.length) continue;
    for (const direction of [1, -1]) {
      let previous = c.hit;
      for (let step = 1; step <= 3 && remainingBudget > 0; step++) {
        const neighbor = index.neighbor(previous, direction);
        if (!neighbor?.pageNum || Math.abs(neighbor.pageNum - previous.pageNum!) > 1 ||
            sampleText.test(neighbor.text) || answerMarker.test(neighbor.text) || activeLearning(neighbor.text) ||
            guide.excluded.some(t => normalized(neighbor.text).includes(normalized(t)))) break;
        if (!continuesExplanation(previous.text, neighbor.text)) break;
        const extra = validHit(neighbor);
        // A diagram between the case and its conclusion may repeat just
        // the title. Cross it without presenting the title as evidence.
        if (!extra) {
          previous = neighbor;
          continue;
        }
        const tag = take(extra);
        if (tag) for (const i of tasks) {
          if (!evidence[i]!.support.includes(tag)) evidence[i]!.support.push(tag);
        }
        previous = extra;
      }
    }
  }
  if (questionsOnly) {
    const visible = new Set(selected.map(hit => formatCitationTag(hit.sourceIndex, hit)));
    for (const ev of evidence) {
      for (const field of ['examples', 'linkedQuestions', 'support', 'answers', 'contrasts'] as const)
        ev[field] = ev[field].filter(tag => visible.has(tag));
    }
  }
  return { selected, evidence, originals, titles, usedFts: jobs.size > 0 };
}

export async function groundReview(...args: Parameters<typeof selectReviewEvidence>): Promise<GroundedSourceContext> {
  const { selected, evidence, originals, usedFts } = await selectReviewEvidence(...args);
  selected.sort((a, b) => a.sourceIndex - b.sourceIndex || a.chunkIndex - b.chunkIndex ||
    (a.lineStart ?? 0) - (b.lineStart ?? 0));
  return {
    ...renderExcerpts(args[0], selected, args[3], usedFts),
    evidence,
    reviewFocus: reviewFocus(args[0], selected, originals),
  };
}
