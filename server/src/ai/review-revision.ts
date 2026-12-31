import type { Book, Chapter, ReviewGuide, ReviewMethod } from '../types.js';
import { askedProblems, printedProblemNumbers, type ChunkReader } from './numbered-recall.js';
import { bindPaperTitles } from './review-location.js';
import { materialRole, readerSelection, reviewMethodKey, normalized } from './review-materials.js';
import { compileReviewPlan, needsReviewLookup, prepareReviewChapter, studyOutline } from './review-plan.js';
import { mergePages, type PlanningIndex } from './review-links.js';

type Proposal = Partial<Pick<Chapter, 'title' | 'summary' | 'sourceRefs' | 'keyConcepts'>> & { methods?: unknown[] };
const unique = (values: string[]) => [...new Set(values)];

// Reuse the exact K and Q identifiers shown to the planner. Rebuilding a one-chapter
// inventory would renumber sources and could turn an omitted topic into another chapter.
export function compileRevision(book: Book, inventory: PlanningIndex | undefined, proposal: Proposal, old?: Chapter) {
  if (!inventory || !book.sources?.length) return;
  const limited =
    !!inventory.selection.omitted.size || (inventory.selection.only && !!inventory.selection.requested.size);
  if (!proposal.methods?.length && !limited) return;
  const title = proposal.title || old?.title;
  if (!title) return;
  const plan = compileReviewPlan(
    inventory,
    {
      chapters: [
        {
          ...proposal,
          title,
          summary: proposal.summary ?? old?.summary,
          ...(limited && !proposal.sourceRefs?.length
            ? {
                sourceRefs: inventory.entries
                  .filter(
                    (e) =>
                      e.permitted &&
                      (inventory.selection.requested.has(e.n) ||
                        old?.sourceRefs?.includes(book.sources![e.n - 1]!.id)),
                  )
                  .map((e) => 'S' + e.n),
              }
            : {}),
        },
      ],
    },
    'chapter',
  ).chapters[0]!;
  const guide = studyOutline(plan.review, title, plan.summary, book.sources, '').review!;
  if (!guide.methods.some((m) => m.sourceIds.length || m.scope.length)) return;
  return guide;
}

export function reviewRefs(guide: ReviewGuide) {
  return unique([...guide.scopeSourceIds, ...guide.methods.flatMap((m) => m.sourceIds)]);
}

function combineMethods(old: ReviewMethod, fresh: ReviewMethod): ReviewMethod {
  const pages = mergePages(fresh.pages, old.pages);
  const questions = new Map(
    [...(old.questions ?? []), ...(fresh.questions ?? [])].map((q) => [
      JSON.stringify([q.sourceId, q.label, q.pageNum, q.lineStart]),
      q,
    ]),
  );
  return {
    ...fresh,
    sourceIds: unique([...fresh.sourceIds, ...old.sourceIds]),
    scope: unique([...fresh.scope, ...old.scope]),
    queries: unique([...fresh.queries, ...old.queries]).slice(0, 2048),
    ...(pages.length ? { pages } : {}),
    ...(questions.size ? { questions: [...questions.values()] } : {}),
  };
}

function overlap(a: ReviewMethod, b: ReviewMethod) {
  return a.questions?.some((x) =>
    b.questions?.some(
      (y) =>
        x.sourceId === y.sourceId &&
        x.pageNum === y.pageNum &&
        x.lineStart === y.lineStart &&
        normalized(x.label) === normalized(y.label),
    ),
  );
}

function mergeGuide(old: ReviewGuide, fresh: ReviewGuide) {
  const methods = old.methods.slice();
  for (const method of fresh.methods) {
    const index = methods.findIndex(
      (m) =>
        overlap(m, method) ||
        ((!m.questions?.length || !method.questions?.length) &&
          reviewMethodKey(m.name) === reviewMethodKey(method.name)),
    );
    if (index === -1) methods.push(method);
    else methods[index] = combineMethods(methods[index]!, method);
  }
  return {
    ...old,
    ...fresh,
    methods,
    excluded: unique([...fresh.excluded, ...old.excluded]),
    scopeSourceIds: unique([...fresh.scopeSourceIds, ...old.scopeSourceIds]),
  };
}

// Keep existing generated parts and their node IDs. A wording edit should
// not discard all the verified question, scope and lecture references.
export function reviseGuide(book: Book, chapter: Chapter, previous?: Chapter, fresh?: ReviewGuide) {
  if (book.learningMode !== 'review' || (chapter.outline && !chapter.outline.review)) return;
  const old = previous?.outline?.review;
  const same =
    previous &&
    (normalized(previous.title) === normalized(chapter.title) ||
      !!old?.methods.some((m) => fresh?.methods.some((f) => overlap(m, f))) ||
      (!fresh && normalized(chapter.title).includes(normalized(previous.title))));
  const keep = old && same && !needsReviewLookup(previous!) && !fresh?.restricted;
  const guide = keep ? (fresh ? mergeGuide(old, fresh) : old) : fresh;
  const draft: Chapter = { ...chapter, rootNodeId: undefined, outline: undefined };
  prepareReviewChapter(book, draft);
  if (guide && draft.outline) draft.outline.review = structuredClone(guide);
  if (!chapter.rootNodeId) chapter.outline = draft.outline;
  else if (chapter.outline?.review && draft.outline) {
    chapter.outline = {
      ...draft.outline,
      parts: chapter.outline.parts.map((part) => ({
        ...part,
        title: chapter.title,
        goal: chapter.summary,
      })),
    };
  }
}

// Only a reader's edit can redirect a chapter by filename or year. Model
// summaries and previous answers are never interpreted as access requests.
export function editedTarget(book: Book, chapter: Chapter, previous?: Chapter) {
  const sources = book.sources ?? [];
  const fields = [
    chapter.title !== previous?.title ? chapter.title : '',
    chapter.summary !== previous?.summary ? chapter.summary : '',
  ].join(' ');
  if (!fields.trim() || book.learningMode !== 'review') return;
  const named = bindPaperTitles(sources, fields);
  const selected = readerSelection(sources, named?.text ?? fields);
  const numbers = askedProblems(fields);
  const requested = sources.filter(
    (s, i) =>
      selected.requested.has(i + 1) &&
      !selected.omitted.has(i + 1) &&
      (!previous?.outline?.review?.restricted || chapter.sourceRefs?.includes(s.id)),
  );
  if (!requested.length && !numbers.length) return;
  const refs = requested.length ? requested.map((s) => s.id) : chapter.sourceRefs;
  if (!refs?.length) return;
  const old = previous?.outline?.review?.methods.flatMap((m) => m.questions ?? []) ?? [];
  if (
    old.length &&
    old.every(
      (q) =>
        refs.includes(q.sourceId) &&
        (!numbers.length || printedProblemNumbers(q.label).some((n) => numbers.includes(n))),
    ) &&
    numbers.every((n) => old.some((q) => printedProblemNumbers(q.label).includes(n)))
  )
    return;
  return { refs, numbers };
}

// A source-only edit has no model-proposed page. Verify literal terms in
// the newly linked documents and never copy another paper's question tag.
export function linkAddedMaterial(
  book: Book,
  chapter: Chapter,
  ids: string[],
  reader: ChunkReader,
  numbers: number[] = [],
) {
  const guide = chapter.outline?.review;
  if (!guide || !ids.length) return;
  const blocked = guide.excluded.map(normalized);
  for (const id of ids) {
    const doc = book.sources?.find((s) => s.id === id);
    if (!doc || doc.kind === 'local-file' || guide.scopeSourceIds.includes(id)) continue;
    const lecture = materialRole(doc.title) === '讲义' || doc.meta?.docFormat === 'pptx';
    const jobs = guide.methods.map((m) => ({
      m,
      terms: [...m.queries, ...m.scope, m.name]
        .filter((t) => t.length <= 120 && /\p{L}{4}|\p{Script=Han}{2}/u.test(t) && !askedProblems(t).length)
        .map((label) => ({ label, term: normalized(label) }))
        .filter((t) => t.term),
    }));
    for (const row of reader.scan(id)) {
      const text = normalized(row.text);
      if (blocked.some((t) => text.includes(t))) continue;
      for (const { m, terms } of jobs) {
        if (!lecture && numbers.length) {
          for (const [offset, line] of row.text.split('\n').entries()) {
            if (!printedProblemNumbers(line).some((n) => numbers.includes(n))) continue;
            const label = line
              .replace(/^#+\s*/, '')
              .trim()
              .slice(0, 100);
            (m.questions ??= []).push({
              sourceId: id,
              label,
              pageNum: row.pageNum,
              lineStart: row.lineStart + offset,
            });
            if (!m.sourceIds.includes(id)) m.sourceIds.push(id);
          }
        }
        if (!lecture || !terms.length) continue;
        const matched = terms.filter((t) => text.includes(t.term));
        if (!matched.length) continue;
        if (!m.sourceIds.includes(id)) m.sourceIds.push(id);
        if (row.pageNum)
          m.pages = mergePages(
            m.pages,
            matched.map(({ label }) => ({ sourceId: id, label, pageNum: row.pageNum! })),
          );
        for (const term of matched) terms.splice(terms.indexOf(term), 1);
      }
      if (lecture && jobs.every((j) => !j.terms.length)) break;
    }
  }
}
