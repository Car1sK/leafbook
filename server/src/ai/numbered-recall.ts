import { answerBook, exerciseWord, ordinalDigits } from './exercise-markers.js';
import { languageOf, studyText, type StudyLanguages } from '../shared/language.js';
import type { BookSource, Chapter, ChapterOutline, ChapterOutlinePart } from '../types.js';
import { renderExcerpts, type ExternalSourceChunkHit, type GroundedSourceContext } from './source-context.js';
import { isSolutionBook, readerSelection } from './review-materials.js';

export interface ChunkRow {
  chunkIndex: number;
  pageNum?: number;
  lineStart: number;
  lineEnd: number;
  text: string;
}
export interface ChunkReader {
  scan: (sourceId: string) => Iterable<ChunkRow>;
  range: (sourceId: string, first: number, last: number) => Iterable<ChunkRow>;
}

type Selection = { kind: 'problem' | 'page'; numbers: number[] };
type Hit = ExternalSourceChunkHit & { sourceIndex: number };

const series = String.raw`\d{1,5}(?:(?:\s*(?:至|到|和|及|、|,|&|[-~—–−]|to\b|and\b)\s*(?:(?:第|Q|p\.?)\s*)?)\d{1,5}){0,99}`;
const zh = new RegExp('(第\\s*)?(' + series + ')\\s*(题|页|张)(?!号)', 'gi');
const en = new RegExp(
  '(?:^|[^a-z0-9])((?:' +
    exerciseWord +
    's?|pages?|p)\\.?|(?:题目|例题|习题))\\s*#?\\s*(' +
    series +
    ')(?!\\d)',
  'gi',
);

function expand(value: string) {
  const numbers: number[] = [];
  let end = 0;
  for (const next of value.matchAll(/\d+/g)) {
    const n = Number(next[0]);
    const prev = numbers.at(-1);
    if (prev && n > prev && n - prev <= 3000 && /[-~–—−]|至|到|\bto\b/i.test(value.slice(end, next.index))) {
      for (let i = prev + 1; i < n; i++) numbers.push(i);
    }
    if (n > 0) numbers.push(n);
    end = next.index + next[0].length;
  }
  return numbers;
}

// A count ("样卷26题") is not a request for problem 26. Never interpret
// chapter numbers, the S in S12, or a parenthesized subquestion as an anchor.
export function explicitSelection(raw: string): Selection | undefined {
  const text = ordinalDigits(raw).normalize('NFKC').replace(/\s+/g, ' ');
  const problems = new Set<number>(),
    pages = new Set<number>();
  const omitted = new Set<number>(),
    omittedPages = new Set<number>();
  let negativeEnd = -1;
  function add(m: RegExpMatchArray, page: boolean) {
    const start = m.index ?? 0;
    const negative =
      (negativeEnd >= 0 && /^(?:\s*(?:和|及|、|and)\s*)$/i.test(text.slice(negativeEnd, start))) ||
      /(?:不看|不讲|不考|除去|去掉|排除|略过|跳过|忽略|不含|不包括|不需要|except|exclude|skip|omit)\s*$/i.test(
        text.slice(Math.max(0, start - 14), start + Number(m[0].startsWith(' '))),
      ) ||
      /^\s*(?:不考|不用讲|不看|不讲|排除|跳过|除外)/.test(text.slice(start + m[0].length));
    negativeEnd = negative ? start + m[0].length : -1;
    const target = page ? (negative ? omittedPages : pages) : negative ? omitted : problems;
    for (const n of expand(m[2]!)) target.add(n);
  }
  for (const m of text.matchAll(zh)) {
    if (!m[1] && m[3] === '题' && !/\D/.test(m[2]!)) continue;
    if (!m[1] && /[a-z0-9]/i.test(text[m.index - 1] ?? '')) continue;
    add(m, m[3] !== '题');
  }
  for (const m of text.matchAll(en)) {
    const page = /^p(?:ages?)?\.?$/i.test(m[1]!);
    if (/^[pq]$/i.test(m[1]!) && /^[=+\-*/^<>≥≤]/.test(text.slice(m.index + m[0].length).trimStart()))
      continue;
    add(m, page);
  }
  for (const n of omitted) problems.delete(n);
  for (const n of omittedPages) pages.delete(n);
  if (problems.size) return { kind: 'problem', numbers: [...problems] };
  if (pages.size) return { kind: 'page', numbers: [...pages] };
}

export function askedProblems(raw: string) {
  const selection = explicitSelection(raw);
  return selection?.kind === 'problem' ? selection.numbers : [];
}

export function partQuery(chapter: Chapter, part?: ChapterOutlinePart) {
  if (!part || chapter.outline?.review)
    return [chapter.title, chapter.summary, ...chapter.keyConcepts].join(' ');
  return [part.title, part.goal].join(' ');
}

// Never silently drop the tail of an explicitly requested set. Only append
// verified numbers, leaving the model's topic grouping and existing nodes intact.
export function coverProblems(outline: ChapterOutline, verified: number[] | undefined, study?: StudyLanguages) {
  if (!verified?.length || outline.review || !outline.parts.length) return;
  const assigned = new Set(outline.parts.flatMap((p) => askedProblems(p.title + ' ' + p.goal)));
  const found = verified.filter((n) => !assigned.has(n));
  for (let i = 0; i < found.length && outline.parts.length < 100; i += 3) {
    const numbers = found.slice(i, i + 3);
    const title = studyText(study, '第' + numbers.join('、') + '题',
      (numbers.length === 1 ? 'Question ' : 'Questions ') + numbers.join(', '));
    const index = outline.parts.length + 1;
    let serial = index;
    while (outline.parts.some((p) => p.id === 'part_' + serial)) serial++;
    outline.parts.push({
      index,
      id: 'part_' + serial,
      title,
      goal: studyText(study, '对照原文逐题讲解' + title + '，核对各小问和对应解答。',
        'Work through ' + title + ' in the original and check every subpart and its solution.'),
    });
  }
}

const label = new RegExp(
  '^[\\t ]*(?:#{1,6}[ \\t]*)?(?:' +
    exerciseWord +
    '[\\t ]*[.#№]?[ \\t]*0*(\\d{1,5})(?![a-z0-9]|\\.\\d)|(?:第[ \\t]*0*(\\d{1,5})[ \\t]*题|(?:例题?|题目|习题)[ \\t]*0*(\\d{1,5})(?!\\d)))',
  'gim',
);
export function printedProblemNumbers(text: string) {
  return [...ordinalDigits(text).matchAll(label)].map((m) => Number(m[1] ?? m[2] ?? m[3]));
}
interface Anchor {
  n: number;
  first: number;
  start: number;
  last: number;
  end?: number;
  page?: number;
  solution: boolean;
  lead: string;
}

// Scan the stored text in document order, recording offsets only. Unlike
// a search for "6", this does not depend on token length or BM25 ranking.
function locate(doc: BookSource, wanted: Set<number>, mode: Selection['kind'], reader: ChunkReader) {
  const found: Anchor[] = [];
  const runningHeaders = new Set<string>();
  let active: Anchor | undefined;
  let solution = isSolutionBook('', doc.title);
  for (const row of reader.scan(doc.id)) {
    const division = answerBook.exec(row.text);
    if (mode === 'page') {
      if (division && !row.text.slice(0, division.index).trim()) solution = true;
      if (row.pageNum && wanted.has(row.pageNum))
        found.push({
          n: row.pageNum,
          first: row.chunkIndex,
          start: 0,
          last: row.chunkIndex,
          page: row.pageNum,
          solution,
          lead: '',
        });
      if (division) solution = true;
      continue;
    }
    if (row.chunkIndex === 0 && isSolutionBook(row.text)) solution = true;
    const markers = [...ordinalDigits(row.text).matchAll(label)];
    const firstLine = row.text.split('\n', 1)[0]!.trim();
    const repeated = runningHeaders.has(firstLine);
    if (row.pageNum && firstLine.length < 100) runningHeaders.add(firstLine);
    if (division && (!markers.length || division.index < markers[0]!.index)) {
      solution = true;
      active = undefined;
    }
    if (active && row.pageNum && active.page && row.pageNum > active.page + 3) active = undefined;
    if (
      active &&
      (/^[\t #>*•-]*(?:chapter\s+\d+|lecture\s+\d+|第\s*\d+\s*章|答案|解析|解答|评分|讲义|考纲|考试范围|授课|参考答案|rubric\b|marking scheme\b|answers?\b|solutions?\b)/i.test(
        row.text,
      ) ||
        (row.pageNum &&
          active.page &&
          row.pageNum > active.page + 1 &&
          !/^[ \t#]*(?:[（(][a-z\d]+[)）]|续|cont(?:inued|['’]d)\b)/i.test(row.text)))
    )
      active = undefined;
    if (active && !markers.length) active.last = row.chunkIndex;
    for (const [i, match] of markers.entries()) {
      if (division && division.index < match.index) solution = true;
      // A short running header before the next question on a new page
      // is not part of the preceding solution.
      const prefix = row.text.slice(0, match.index).trim();
      const header = active?.page !== row.pageNum && repeated && prefix === firstLine;
      if (active && match.index > 0 && !header) {
        active.last = row.chunkIndex;
        active.end = match.index;
      }
      const n = Number(match[1] ?? match[2] ?? match[3]);
      active = undefined;
      if (!wanted.has(n)) continue;
      const lead = row.text
        .slice(
          match.index + match[0].length,
          Math.min(markers[i + 1]?.index ?? row.text.length, match.index + match[0].length + 150),
        )
        .replace(/[#\r\n]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 68);
      active = {
        n,
        first: row.chunkIndex,
        start: match.index,
        last: row.chunkIndex,
        page: row.pageNum,
        solution,
        lead,
      };
      found.push(active);
    }
    if (division) solution = true;
  }
  return found;
}

// An older version kept at most six sections, even for a request to
// cover an entire paper. Repair only on an explicit generation, using
// the surviving numbered plan and the actual bound problem statements.
export function repairTruncatedPlan(sources: BookSource[], chapter: Chapter, reader: ChunkReader, study?: StudyLanguages) {
  const outline = chapter.outline;
  if (!outline || outline.review || outline.parts.length !== 6 || !chapter.sourceRefs?.length) return false;
  const intent = chapter.title + ' ' + chapter.summary;
  if (
    !/逐题|每道(?:原)?题|全部题|所有题|\b(?:(?:each|every) (?:problem|question)|all (?:problems|questions))\b/i.test(intent) ||
    /(?:不考|跳过|排除|忽略|略去).{0,12}第?\s*\d+.{0,5}题|第\s*\d+.{0,8}题.{0,4}不考/.test(intent)
  )
    return false;
  const wanted = new Set(askedProblems(intent));
  if (!wanted.size) return false;
  const available = new Set<number>();
  for (const s of sources) {
    if (!chapter.sourceRefs.includes(s.id) || s.kind === 'local-file') continue;
    for (const a of locate(s, wanted, 'problem', reader)) if (!a.solution) available.add(a.n);
  }
  const before = outline.parts.length;
  coverProblems(
    outline,
    [...wanted].filter((n) => available.has(n)),
    study,
  );
  return outline.parts.length > before;
}

function readSpan(reader: ChunkReader, source: BookSource, sourceIndex: number, anchor: Anchor) {
  const hits: Hit[] = [];
  for (const row of reader.range(source.id, anchor.first, Math.min(anchor.first + 12, anchor.last))) {
    const start = row.chunkIndex === anchor.first ? anchor.start : 0;
    const text = row.text.slice(start, row.chunkIndex === anchor.last ? anchor.end : undefined).trimEnd();
    if (!text.trim()) continue;
    const lineStart = row.lineStart + row.text.slice(0, start).split('\n').length - 1;
    hits.push({
      sourceId: source.id,
      sourceIndex,
      sourceTitle: source.title,
      sourceKind: source.kind,
      sourceOrigin: source.origin,
      provenance: source.provenance,
      authorityLabel: source.meta?.authorityLabel,
      chunkIndex: row.chunkIndex,
      pageNum: row.pageNum,
      lineStart,
      lineEnd: lineStart + text.split('\n').length - 1,
      text,
    });
  }
  return hits;
}

export function numberedSpans(doc: BookSource, numbers: Set<number>, reader: ChunkReader) {
  if (!numbers.size || doc.kind === 'local-file') return [];
  return locate(doc, numbers, 'problem', reader).map((anchor) => readSpan(reader, doc, 0, anchor));
}

// With multiple sources the requested pairs must not become a cross product.
export function explicitDocumentRequest(
  sources: BookSource[],
  question: string,
  budget: number,
  reader: ChunkReader,
  chapter?: Chapter,
  questionsOnly = false,
  study?: StudyLanguages,
): GroundedSourceContext | undefined {
  const text = question.normalize('NFKC');
  const { requested: named } = readerSelection(sources, text);
  const mentions = [...text.matchAll(/(?<![a-z0-9])S([1-9]\d*)(?![a-z0-9])/gi)].filter(
    (m) => named.has(Number(m[1])) && sources[Number(m[1]) - 1],
  );
  const remaining = /剩余|其余|余下|未讲|还没讲|没讲过|剩下|\b(?:remaining|uncovered|not (?:yet )?covered|rest of)\b/i.test(text);
  const compare = /结合|对比|对照|比较|配对|对应|参考答案|解答|\b(?:compare|contrast|corresponding|answer key)\b/i.test(text);
  const bySource = mentions.flatMap((m, i) => {
    const doc = sources[Number(m[1]) - 1]!;
    if (doc.kind === 'local-file') return [];
    const part = text.slice(m.index + m[0].length, mentions[i + 1]?.index);
    let selection = explicitSelection(part);
    if (!selection && remaining && chapter) {
      const seen = new Set(
        Object.values(chapter.nodes)
          .flatMap((node) => [
            ...(node.citations ?? []),
            ...(node.turns ?? []).flatMap((t) => t.citations ?? []),
          ])
          .filter((c) => c.sourceId === doc.id)
          .map((c) => c.pageNum),
      );
      const available = new Set<number>();
      for (const row of reader.scan(doc.id))
        if (row.pageNum && !seen.has(row.pageNum)) available.add(row.pageNum);
      selection = { kind: 'page', numbers: [...available] };
    }
    return selection ? [{ doc, selection }] : [];
  });
  if (!bySource.length || bySource.length !== mentions.length || (compare && bySource.length < 2)) return;
  const room = Math.floor((budget - 2 * bySource.length) / bySource.length);
  if (room < 180) return;
  const contexts = bySource.map(({ doc, selection }) =>
    numberedRecall(sources, [doc.id], selection, room, reader, questionsOnly, study),
  );
  const texts = contexts.map(
    (c, i) =>
      c?.promptText ??
      'S' +
        (sources.indexOf(bySource[i]!.doc) + 1) +
        (remaining
          ? studyText(study, ' 的可检索页已有引用，不能据此认定已经讲完。', ' has citations for every searchable page. This does not establish full coverage.')
          : studyText(study, ' 未找到指定的题号或页码，请核对该原件，不用其他资料代替。', ' lacks a match for the requested question or page. Check the original without substituting another source.')),
  );
  return {
    promptText: texts.join('\n\n'),
    locationNotes: contexts.flatMap((c, i) => (c ? (c.locationNotes ?? []) : [texts[i]!])),
    citations: contexts.flatMap((c) => c?.citations ?? []),
    usedFts: false,
  };
}

export function numberedRecall(
  sources: BookSource[],
  ids: string[] | undefined,
  selection: Selection,
  budget: number,
  reader: ChunkReader,
  questionsOnly = false,
  study?: StudyLanguages,
): GroundedSourceContext | undefined {
  const allowed = ids && new Set(ids);
  const wanted = new Set(selection.numbers);
  const docs = sources.flatMap((s, i) => {
    if ((allowed && !allowed.has(s.id)) || s.kind === 'local-file') return [];
    const anchors = locate(s, wanted, selection.kind, reader).filter((a) => !questionsOnly || !a.solution);
    return anchors.length ? [{ s, i: i + 1, anchors }] : [];
  });
  if (!docs.length) return;
  const groups = new Map<number, { anchor: Anchor; src: BookSource; index: number }[]>();
  for (const { s, i, anchors } of docs)
    for (const anchor of anchors) {
      const group = groups.get(anchor.n) ?? [];
      group.push({ anchor, src: s, index: i });
      groups.set(anchor.n, group);
    }
  const en = languageOf(study) === 'en';
  const kind = selection.kind === 'problem' ? '题' : '页';
  const unit = selection.kind === 'problem' ? 'question' : 'page';
  const matched = selection.numbers.filter((n) => groups.has(n));
  const missing = selection.numbers.filter((n) => !groups.has(n));
  const labelFor = (entry: { anchor: Anchor; index: number }) =>
    'S' +
    entry.index +
    (entry.anchor.page ? ' p.' + entry.anchor.page : '') +
    (selection.kind === 'page' ? '' : entry.anchor.solution ? studyText(study, ' 解答', ' solution') : studyText(study, ' 题目', ' question'));
  const note = [en ? 'Check each ' + unit + ' number. Compare the actual conditions when numbering overlaps across sources.'
    : '本次按' + kind + '号定位，请逐项核实。不同资料中的同号题还须核对题意与条件。'];
  if (missing.length)
    note.push(
      en ? 'Unmatched ' + unit + ' numbers: ' + missing.slice(0, 80).join(', ') + '. Name the missing items without assuming missing pages.'
        : '未定位到第 ' + missing.slice(0, 80).join('、') + ' ' + kind + '，请说明具体缺项，不推断原件缺页。',
    );
  const catalog = matched.map((n) => {
    const entries = groups.get(n)!;
    const primary = entries.find((e) => !e.anchor.solution) ?? entries[0]!;
    return (en ? unit + ' ' + n : '第' + n + kind) + ' ' + entries.map(labelFor).join(' / ') + ' ' + primary.anchor.lead;
  });
  const groupsText = catalog.join('\n');
  if (groupsText.length < budget * 0.37) note.push(groupsText);
  else note.push((en ? 'Located ' + unit + ' numbers: ' : '可定位的' + kind + '号为 ') + matched.join(en ? ', ' : '、').slice(0, Math.floor(budget * 0.12)));
  const limit = Math.floor(budget * 0.4);
  const header = note.join('\n').slice(0, limit);
  // Include complete question/solution pairs before spending space on the
  // next one. Headers are navigation only and never generate citation tags.
  const selected: Hit[] = [];
  let room = budget - header.length - 180;
  let count = 0;
  for (const n of matched) {
    const entries = groups.get(n)!;
    entries.sort((a, b) => Number(a.anchor.solution) - Number(b.anchor.solution));
    const hits = entries.flatMap((e) => readSpan(reader, e.src, e.index, e.anchor));
    const cost = hits.reduce(
      (size, h) => size + h.text.length + h.sourceTitle.length + (h.authorityLabel?.length ?? 0) + 44,
      0,
    );
    if (cost > room && selected.length) break;
    selected.push(...hits);
    room -= cost;
    if (room < 0) break;
    count++;
  }
  const partial = count < matched.length;
  const notice = partial ? studyText(study,
    '\n上方是定位目录，只有下方带引用标签的段落是实际原文。本节只讲下方已取齐的' + kind + '，其余按原编号安排在后续小节中逐项回读。',
    '\nThe list above is an index. Only tagged excerpts below are evidence. Cover only complete items here and retrieve the rest by number in later sections.',
  ) : '';
  const context = renderExcerpts(sources, selected, budget, false, header + notice);
  if (missing.length) context.locationNotes = [note[1]!];
  if (selection.kind === 'problem') context.problemNumbers = matched;
  return context;
}
