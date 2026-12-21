import type { BookSource, ReviewGuide, ReviewMethod, ReviewQuestion } from '../types.js';
import { buildChunksForSource } from './source-chunks.js';
import {
  formatCitationTag,
  renderExcerpts,
  type ExternalSourceChunkHit as Hit,
  type GroundedSourceContext,
} from './source-context.js';
import { answerLead, answerMarker, caseQuestions, containsQuestion, isSolutionBook, materialRole, normalized } from './review-materials.js';

export type ReviewIndex = {
  search: (query: string, ids?: string[]) => Promise<Hit[]>;
  read: (id: string) => BookSource | undefined;
  opening: (id: string) => string;
  next: (hit: Hit) => Hit | undefined;
  locate: (question: ReviewQuestion, doc: BookSource) => Hit | undefined;
};

const sampleText =
  /(?:^|\n)\s*(?:#+\s*)?(?:(?:problem|q(?:uestion)?|exercise|example|case)\s*\d+|(?:例题?|习题|题目)\s*\d+|第\s*\d+\s*题|求证|计算下列|试分析|试比较|简述)/i;
const englishStopWords = new Set('the this that your you and are with for who can will not have from how what when would should does same both all has was'.split(' '));
const keyText =
  /评分|解答|参考答案|判分|给分|扣分|得分|解析|适用条件|关键步骤|标准答案|rubric|mark(?:ing)? scheme|answer key|(?:^|\n)#+\s*solution|worked example/i;
const questionHeading = /^(?:#+\s*)?(?:question|problem|exercise|题目|例题|第)\s*\d+/i;
const problemNumber = /^[\s#*•-]*(?:question|problem|exercise|example|q|题目|例题|第)\s*#?\s*(\d+)/i;
const headerOnly = /^(?:#+\s*)?(?:question|problem|exercise|题目|例题|第)\s*\d+题?[：:.、]?$/i;
const evidenceRoles = [
  /评分|判分|给分|评分细则|得分|rubric|mark(?:ing)? scheme/i,
  /定义|原理|因此|推导|证明|解释|definition|theorem|derivation|because/i,
  /适用|前提|必须|仅当|条件|假设|unless|assumption|requirement|provided that/i,
  /反例|例外|易错|陷阱|偏差|纠错|反驳|扣分|失效|exception|pitfall|counterexample|invalid/i,
  /解题步骤|参考答案|答题要点|解答|解析|answer key|worked solution/i,
];
const numbered = /^(?:problem|question|exercise|q|example|题|第)\s*#?\s*(\d+)(?:题)?$/i;

function termsFor(method: ReviewMethod) {
  return Array.from(new Set([...method.queries, ...method.scope, method.name].map(normalized).filter(Boolean)));
}

function signal(text: string, term: string) {
  const num = numbered.exec(term);
  if (num) {
    const i = num[1]!;
    return new RegExp(
      '(?:\\b(?:problem|question|exercise|q|example)\\s*#?\\s*' +
        i +
        '(?!\\d)|第\\s*' +
        i +
        '\\s*题|(?:例题|题目|习题)\\s*' +
        i +
        '(?!\\d))',
      'i',
    ).test(text)
      ? 9
      : 0;
  }
  if (text.includes(term)) return term.length >= 3 ? 6 : 3;
  const words = (term.match(/[a-z][a-z\d_-]{2,}/g) ?? []).filter(w => !englishStopWords.has(w));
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

// Scope text answers "is it on the exam?". It is kept separate from evidence for solving the question.
export async function groundReview(
  sources: BookSource[],
  guide: ReviewGuide,
  query: string,
  budget: number,
  refs: string[] | undefined,
  index: ReviewIndex,
): Promise<GroundedSourceContext> {
  const positions = new Map(sources.map((s, i) => [s.id, i + 1]));
  const scope = new Set(guide.scopeSourceIds);
  const allowed = new Set(refs?.length || guide.restricted ? refs : sources.map(s => s.id));
  const methods = guide.methods.map(m => ({
    terms: termsFor(m),
    ids: new Set(m.sourceIds),
    questions: m.questions ?? [],
  }));
  const pool = new Map<string, Hit>();
  const unreadable: Hit[] = [];
  const validHit = (hit: Hit) => {
    if (positions.has(hit.sourceId) && hit.text.trim()) {
      // A scope notice, questions and solutions can share one file. Blank only
      // administrative/excluded lines, retaining the source's original line offsets.
      const body = hit.text
        .split('\n')
        .map(line => {
          const text = normalized(line);
          if (
            scope.has(hit.sourceId) &&
            /考试范围|复习范围|考试重点|考核范围|(?:exam|test) (?:scope|topics|coverage)|^考纲/.test(text)
          )
            return '';
          if (
            scope.has(hit.sourceId) &&
            guide.methods.some(m => m.scope.some(t => normalized(t) === text.replace(/^[#\d.、)\s-]+/, '')))
          )
            return '';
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
      const detail = hit.text
        .replace(/^#{1,6}\s[^\n]*$/gm, '')
        .replace(/(?:本页|此页|该页)?(?:未提取到文字|没有文字|纯图片|无可识别文字)|[\[\]【】\s\uFFFD]/g, '');
      if ((!detail || /^[\p{P}\p{Z}]+$/u.test(detail)) && !headerOnly.test(hit.text.trim())) {
        if (hit.pageNum) unreadable.push(hit);
        return;
      }
      return hit;
    }
  };
  const add = (hit: Hit) => {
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
  for (const q of methods.flatMap(m => m.questions)) {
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

  const hits = [...pool.values()];
  const cases = caseQuestions(hits);
  for (const id of new Set(hits.map(hit => hit.sourceId))) {
    solutions.set(id, isSolutionBook(index.opening(id)));
  }
  const all = hits
    .map(hit => {
      const text = normalized(hit.text);
      const role = materialRole(hit.sourceTitle);
      const solution = solutions.get(hit.sourceId);
      const key = solution || keyText.test(hit.sourceTitle + ' ' + text) || answerMarker.test(hit.text);
      const anchored = methods.map(m =>
        m.questions.filter(
          q =>
            q.sourceId === hit.sourceId &&
            (q.pageNum === undefined || q.pageNum === hit.pageNum) &&
            (q.lineStart === undefined ||
              ((hit.lineStart ?? 1) <= q.lineStart && (hit.lineEnd ?? Infinity) >= q.lineStart)) &&
            containsQuestion(text, q.label),
        ),
      );
      const example = !solution && (anchored.some(a => a.length) ||
        sampleText.test(hit.text) || cases.has(hit) || (!key && role === '题目'));
      const support = key || !example;
      const needsBody = headerOnly.test(hit.text.trim());
      const tail = example && (needsBody || /[：:（(=+，,]$/.test(hit.text.trim())) ? index.next(hit) : undefined;
      const next = tail && !questionHeading.test(tail.text.trim()) ? validHit(tail) : undefined;
      const roles = support
        ? evidenceRoles.flatMap((regex, i) => (regex.test(text + ' ' + hit.sourceTitle) ? [i] : []))
        : [];
      const outside = guide.excluded.some(
        term => text.includes(normalized(term)) || normalized(hit.heading ?? '').includes(normalized(term)),
      );
      const strength = methods.map((m, i) => {
        if (needsBody && !next) return 0;
        if (anchored[i]!.length) return 25;
        if (guide.restricted && m.ids.size && !m.ids.has(hit.sourceId)) return 0;
        if (solution && m.questions.some(q => q.sourceId === hit.sourceId)) return 0;
        if (solution && m.ids.size && !m.ids.has(hit.sourceId)) return 0;
        if (example && !key && m.questions.some(q => solutions.get(q.sourceId) === false && q.pageNum)) return 0;
        if (questionHeading.test(hit.text.trim()) && !key && m.questions.some(q => q.sourceId === hit.sourceId))
          return 0;
        const signals = m.terms.map(t => signal(text, t));
        const match = Math.max(0, ...signals);
        const explicit = m.ids.has(hit.sourceId);
        if (!match || (outside && match < 6) || (!allowed.has(hit.sourceId) && match < 6)) return 0;
        // Generic headings such as "Question 1" are only meaningful within the assigned paper.
        if (!explicit && signals.every((v, i) => !v || numbered.test(m.terms[i]!))) return 0;
        return (
          (match +
            Math.min(4, signals.filter(Boolean).length - 1) +
            (explicit ? 3 : 0) +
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
        objectives: guide.methods.map(m =>
          m.scope.length > 1 ? m.scope.filter(s => text.includes(normalized(s))) : [],
        ),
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
  const evidence = methods.map(method => {
    const skipped = unreadable.find(h => method.terms.some(term => signal(normalized(h.text), term) >= 3));
    return {
      examples: [] as string[],
      support: [] as string[],
      answers: [] as string[],
      contrasts: [] as string[],
      primary: false,
      ...(skipped ? { unreadable: 'S' + positions.get(skipped.sourceId) + ' 第 ' + skipped.pageNum + ' 页' } : {}),
    };
  });
  const filled = methods.map(() => new Set<number>());
  const objectives = methods.map(() => new Set<string>());
  const selected: Array<Hit & { sourceIndex: number }> = [];
  const included = new Set<string>();
  const picked: typeof all = [];
  let remainingBudget = budget;
  const cost = (h: Hit) =>
    h.text.length + h.sourceTitle.length + (h.authorityLabel?.length ?? 0) + (h.heading?.length ?? 0) + 68;
  function take(h: Hit) {
    if (included.has(fingerprint(h.text)) || cost(h) > remainingBudget) return;
    selected.push({ ...h, sourceIndex: positions.get(h.sourceId)! });
    included.add(fingerprint(h.text));
    remainingBudget -= cost(h);
    return formatCitationTag(positions.get(h.sourceId)!, h);
  }

  // Greedy weighted coverage: first cover unseen methods, then the missing question or solution
  // for each one. Another popular fragment has zero value when it contributes no new evidence.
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
        const neededContrast = !ev.contrasts.length && c.anchored[i]!.some(q => q.contrast);
        const neededPrimary = c.example && !ev.primary && c.anchored[i]!.some(q => !q.contrast);
        const neededAnswer = c.solution && !ev.answers.length && c.anchored[i]!.length > 0;
        const fills =
          (c.example && !ev.examples.length ? 1 : 0) +
          (c.support && !ev.support.length ? 1 : 0) +
          Number(neededContrast) +
          Number(neededPrimary) +
          Number(neededAnswer);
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
    if (!best) break;
    const tag = take(best.hit);
    if (!tag) break;
    picked.push(best);
    const tags = [tag];
    if (best.next) {
      const nextTag = take(best.next);
      if (nextTag && nextTag !== tag) tags.push(nextTag);
    }
    for (const [i, w] of best.strength.entries()) {
      if (!w) continue;
      if (best.example) evidence[i]!.examples.push(...tags);
      if (best.solution && best.anchored[i]!.length) evidence[i]!.answers.push(...tags);
      if (best.example && best.anchored[i]!.some(q => q.contrast)) evidence[i]!.contrasts.push(tag);
      if (best.example && best.anchored[i]!.some(q => !q.contrast)) evidence[i]!.primary = true;
      if (best.support) evidence[i]!.support.push(...tags);
      for (const role of best.roles) filled[i]!.add(role);
      for (const goal of best.objectives[i]!) objectives[i]!.add(goal);
    }
  }
  // Teachers often repeat one subquestion per following slide, then give
  // its answer. Require overlap or an immediately adjacent bare answer. Keep
  // the source/page of each answer, even if the search terms occur only in the stem.
  for (const c of picked) {
    if (!c.example || !c.hit.pageNum || answerMarker.test(c.hit.text)) continue;
    const stem = fingerprint(c.hit.text);
    let prev = c.next ?? c.hit;
    while (remainingBudget > 0) {
      const hit = index.next(prev);
      if (!hit || hit.sourceId !== prev.sourceId || hit.chunkIndex <= prev.chunkIndex || !hit.pageNum) break;
      const answer = validHit(hit);
      const marker = answer && answerMarker.exec(answer.text);
      if (!answer || !marker) break;
      const number = problemNumber.exec(answer.text.slice(marker.index + marker[0].length))?.[1];
      if (number && number !== problemNumber.exec(c.hit.text)?.[1]) break;
      const lead = fingerprint(answerLead(answer.text));
      if (lead ? lead.length < 8 || !stem.includes(lead) : prev !== c.hit && prev !== c.next) break;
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
  return { ...renderExcerpts(sources, selected, budget, jobs.size > 0), evidence };
}
