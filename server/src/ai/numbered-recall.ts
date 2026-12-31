import { bindPaperTitles, numericQuestions, printedOrdinals, subquestion } from './review-location.js';
import { answerBook, answerFile, answerHeading, answerNumber, exerciseWord, ordinalDigits, printedLabel as label } from './exercise-markers.js';
import { languageOf, studyText, type StudyLanguages } from '../shared/language.js';
import type { BookSource, Chapter, ChapterOutline, ChapterOutlinePart, NodeCitation } from '../types.js';
import { excerptCost, renderExcerpts, type ExternalSourceChunkHit, type GroundedSourceContext } from './source-context.js';
import { linkedExercise, type Neighbor } from './exercise-context.js';
import { isSolutionBook, materialRole, readerReferenceText, readerSelection } from './review-materials.js';
import { lastMethod, questionParts } from './question-parts.js';

export interface ChunkRow {
  chunkIndex: number;
  pageNum?: number;
  lineStart: number;
  lineEnd: number;
  text: string;
}
export interface ChunkReader {
  cacheKey?: (sourceId: string) => object | undefined;
  scan: (sourceId: string, pages?: Set<number>) => Iterable<ChunkRow>;
  range: (sourceId: string, first: number, last: number) => Iterable<ChunkRow>;
}

type Selection = { kind: 'problem' | 'page'; numbers: number[]; pages?: number[]; part?: string; pageOnly?: boolean; lastMethod?: boolean; questionsOnly?: boolean };
type Hit = ExternalSourceChunkHit & { sourceIndex: number };

// A mixed address ("只看 S2 Problem 6(c) 的原题") can be more specific
// than the book's general paper mode. Only a standalone request qualifies.
const partStemOnly = /^(?:请)?(?:只|仅)(?:看|要|给我?|列出|展示)\s*[^,。;!?\n]{0,64}(?:原题|题干|题面)[。.!?]?$/;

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
  const text = numericQuestions(ordinalDigits(raw)).normalize('NFKC').replace(/\s+/g, ' ')
    .replace(/(\d)\s*(页|张)(?=\s*(?:至|到|[-~—–−])\s*第?\s*\d+\s*\2)/g, '$1');
  const problems = new Set<number>(),
    pages = new Set<number>();
  const omitted = new Set<number>(),
    omittedPages = new Set<number>();
  let negativeEnd = -1;
  function add(m: RegExpMatchArray, page: boolean) {
    const start = m.index ?? 0;
    const negative =
      (negativeEnd >= 0 && /^(?:\s*(?:和|及|、|and)\s*)$/i.test(text.slice(negativeEnd, start))) ||
      /(?:不(?:要|用)?(?:看|讲|读|查|考)|别(?:看|讲|读|查)|除去|去掉|排除|略过|跳过|忽略|不含|不包括|不需要|except|exclude|skip|omit)\s*$/i.test(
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
    if (/^[pq]$/i.test(m[1]!) && /^(?:\([^()]*\)\s*)?[=+\-*/^<>≥≤]/.test(text.slice(m.index + m[0].length).trimStart()))
      continue;
    add(m, page);
  }
  for (const n of omitted) problems.delete(n);
  for (const n of omittedPages) pages.delete(n);
  if (problems.size) {
    const part = subquestion(text);
    return { kind: 'problem', numbers: [...problems], ...(pages.size ? {pages:[...pages]} : {}),
      ...(part ? {part} : {}), ...(part && partStemOnly.test(text.trim()) ? {questionsOnly:true} : {}) };
  }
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

export function printedProblemNumbers(text: string) {
  return [...printedOrdinals(ordinalDigits(text)).matchAll(label)].map((m) => Number(m[1] ?? m[2] ?? m[3] ?? m[4]));
}
interface Anchor {
  n: number;
  run: number;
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
const problemLocations = new WeakMap<object, {title:string; byNumber:Map<number,Anchor[]>}>();

function locate(doc: BookSource, wanted: Set<number>, mode: Selection['kind'], reader: ChunkReader, questionsOnly = false) {
  if (mode !== 'problem' || !reader.cacheKey) return scanLocations(doc,wanted,mode,reader,questionsOnly);
  const token = reader.cacheKey(doc.id);
  const cache = token && problemLocations.get(token);
  if (cache?.title === doc.title) return [...wanted].flatMap(n=>cache.byNumber.get(n) ?? []);
  const all = scanLocations(doc,undefined,mode,reader);
  const key = reader.cacheKey(doc.id);
  if (key && all.length <= 10000) {
    const byNumber = new Map<number,Anchor[]>();
    for (const a of all) {
      if (!byNumber.has(a.n)) byNumber.set(a.n, []);
      byNumber.get(a.n)!.push(a);
    }
    problemLocations.set(key,{title:doc.title,byNumber});
  }
  return all.filter(a=>wanted.has(a.n));
}

function scanLocations(doc: BookSource, wanted: Set<number> | undefined, mode: Selection['kind'], reader: ChunkReader, questionsOnly = false) {
  const found: Anchor[] = [];
  const runningHeaders = new Set<string>();
  let active: Anchor | undefined;
  let solution = isSolutionBook('', doc.title);
  // Only a question-only request needs earlier pages to detect an answer
  // appendix. A direct page address should not load a whole textbook.
  const pages = mode === 'page' && !questionsOnly ? wanted : undefined;
  for (const row of reader.scan(doc.id,pages)) {
    const division = answerBook.exec(row.text);
    if (mode === 'page') {
      if (division && !row.text.slice(0, division.index).trim()) solution = true;
      if (row.pageNum && wanted?.has(row.pageNum))
        found.push({
          n: row.pageNum,
          run: found.length,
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
    const formatted = printedOrdinals(ordinalDigits(row.text));
    // A plain numbered list may also be the steps of a lecture. Accept
    // lists without question words on scanned papers or numbered books.
    const list = (row.pageNum && doc.meta?.scanPages?.includes(row.pageNum)) ||
      /\.(docx|epub)$/i.test(doc.origin ?? '');
    const markers = [...formatted.matchAll(label)];
    if (list) {
      const occupied = new Set(markers.map(m=>m.index));
      for (const item of formatted.matchAll(/^[ \t]*(?:#{1,6}[ \t]*)?([1-9]\d{0,2})[.．、](?!\d)(?=\s*\S)/gm))
        if (!occupied.has(item.index)) markers.push(item);
      markers.sort((a,b)=>a.index-b.index);
    }
    const firstLine = row.text.split('\n', 1)[0]!.trim();
    const repeated = runningHeaders.has(firstLine);
    if (row.pageNum && firstLine.length < 100) runningHeaders.add(firstLine);
    if (division && (!markers.length || division.index < markers[0]!.index)) {
      solution = true;
      active = undefined;
    }
    // A worked answer can start on a fresh page without repeating the
    // question heading. Keep it separate so a paper-only request can drop it.
    const answerTo = answerNumber(row.text);
    if (!division && !markers.length && (answerTo || answerHeading.exec(row.text)?.index === 0)) {
      const n = answerTo ?? (active && (!active.page || !row.pageNum || row.pageNum <= active.page + 1) ? active.n : undefined);
      active = n && (!wanted || wanted.has(n)) ? {n, run:active?.n === n ? active.run : found.length, first:row.chunkIndex, last:row.chunkIndex, start:0,
        page:row.pageNum, solution:true, lead:''} : undefined;
      if (active) found.push(active);
      continue;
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
      const n = Number(match[1] ?? match[2] ?? match[3] ?? match[4]);
      // A printed continuation is part of the same occurrence, even when
      // another unit later restarts the numbering at exactly this number.
      const suffix = row.text.slice(match.index + match[0].length).split('\n', 1)[0]!;
      const answer = /^[ \t.:：()（—–-]*(?:solutions?|answers?|解答|答案|解析)(?=\s*(?:[)）.:：]|$))/i.test(suffix);
      const continued = /^[ \t.:：—–-]*(?:[（(]?(?:cont(?:inued|['’]?d)\b|续|接上页)|[（(](?:[a-z]|[1-9]\d?)[)）])/i.test(suffix);
      const previous: Anchor | undefined = active?.n === n && (continued || answer) ? active : undefined;
      active = undefined;
      if (wanted && !wanted.has(n)) continue;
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
        run: previous?.run ?? found.length,
        first: row.chunkIndex,
        start: match.index,
        last: row.chunkIndex,
        page: row.pageNum,
        solution: solution || answer || !!previous?.solution,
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
  if (!outline || outline.review || outline.parts.some(p => p.exercise) || outline.parts.length !== 6 || !chapter.sourceRefs?.length) return false;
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

function readSpan(reader: ChunkReader, source: BookSource, sourceIndex: number, anchor: Anchor, full = false) {
  const hits: Hit[] = [];
  for (const row of reader.range(source.id, anchor.first, full ? anchor.last : Math.min(anchor.first + 12, anchor.last))) {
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

// A complete worksheet walkthrough can be planned from the printed numbers.
// Keep the paper in the key: question 1 in two assignments is not the same task.
const assignment = /(?:^|[^a-z0-9])((?:hw|homework|assignment|worksheet|problem[\s_-]*set|quiz|paper|作业|习题集|试卷)[\s_#-]*\d+)(?!\d)/i;

function sheetName(title: string) {
  const stem = title.normalize('NFKC').replace(/\.(?:pdf|txt|md|pptx?|docx?)$/i,'').trim();
  return stem.replace(answerFile,'').toLowerCase().replace(/[\s_#-]/g,'').replace(/homework(?=\d)/,'hw');
}

export function exerciseSections(sources: BookSource[], chapter: Chapter, reader: ChunkReader,
  budget: number, study: StudyLanguages) {
  const direction = [chapter.title,chapter.summary].join(' ').normalize('NFKC');
  if (!chapter.sourceRefs?.length ||
      !/逐题|每(?:一)?道(?:原)?题|每题|全部(?:原)?题|所有(?:原)?题|原题串讲|按.{0,12}题号顺序|\b(?:each|every|all)\s+(?:original\s+)?(?:question|problem|exercise)s?\b|(?:question|problem)[ -]by[ -](?:question|problem)/i.test(direction) ||
      /(?:不必|不要|不需要|无需|不用|避免|跳过|不讲|除外|排除|略过|忽略|只讲|只看|仅限|仅讲)|\b(?:except|not|skip|omit|only|exclude)\b/i.test(direction)) return;
  const sheets = chapter.sourceRefs.flatMap(id => {
    const doc = sources.find(s => s.id===id);
    if (!doc || doc.kind==='local-file' || (doc.provenance && doc.provenance!=='user') ||
        (materialRole(doc.title)!=='题目' && !assignment.test(doc.title))) return [];
    const numbers = new Set<number>();
    for (const chunk of reader.scan(id)) for (const n of printedProblemNumbers(chunk.text)) if (n>0) numbers.add(n);
    if (!numbers.size) return [];
    const key = sheetName(assignment.exec(doc.title)?.[1] ?? doc.title);
    return [{doc,numbers,key,base:sheetName(doc.title),solution:isSolutionBook('',doc.title)}];
  });
  const grouped = new Map<string, typeof sheets>();
  for (const sheet of sheets) {
    const group = grouped.get(sheet.key) ?? [];
    group.push(sheet);
    grouped.set(sheet.key,group);
  }
  const selection = explicitSelection(direction);
  if (selection?.kind==='page') return;
  const mentions = [...direction.matchAll(new RegExp(assignment.source,'ig'))];
  const named = new Set(mentions.map(m => sheetName(m[1]!)));
  if (mentions.length && [...named].some(key=>!grouped.has(key))) return;
  const groups = [...grouped.entries()].filter(([key])=>!named.size || named.has(key)).map(([key,group])=>{
    const original = group.filter(s=>!s.solution);
    const primary = original[0] ?? group[0]!;
    const position = mentions.findIndex(m=>sheetName(m[1]!)===key);
    const listed = mentions.flatMap((m,i) => {
      if (sheetName(m[1]!) !== key) return [];
      const segment = direction.slice(m.index + m[0].length, mentions[i+1]?.index);
      return explicitSelection(segment)?.numbers ?? [];
    });
    const wanted = grouped.size===1 ? selection?.numbers : listed.length ? [...new Set(listed)] : undefined;
    // A bare HW1 can pair with Course_HW1_Solution. Two different explicit
    // course or year prefixes must never be collapsed just because both say HW1.
    const qualified = new Set(group.filter(s=>s.base!==key).map(s=>s.base));
    const ambiguous = original.length>1 || qualified.size>1 || (!original.length && group.length>1);
    return {group,primary,ambiguous,position,wanted};
  });
  // An ambiguous range must not be applied to every sheet. Let the normal
  // planner interpret it instead. Never silently truncate the tail.
  if (groups.some(g=>g.ambiguous) || (selection && !groups.some(g=>g.wanted?.length))) return;
  if (selection && groups.length>1 && groups.some(g=>!g.wanted) &&
      !/题号顺序|顺序逐题|分别|全部|所有|原题串讲|\ball\b|\bin order\b/i.test(direction)) return;
  if (mentions.length) groups.sort((a,b)=>(a.position<0?Infinity:a.position)-(b.position<0?Infinity:b.position));
  const parts: ChapterOutlinePart[] = [];
  for (const {group,primary,wanted} of groups) {
    const numbers = wanted ?? [...primary.numbers];
    if (numbers.some(n=>!primary.numbers.has(n))) return;
    const sizes = new Map<number, number>();
    for (const sheet of group) {
      for (const anchor of locate(sheet.doc,new Set(numbers),'problem',reader)) {
        const size = readSpan(reader,sheet.doc,0,anchor).reduce((n,h)=>n+h.text.length+sheet.doc.title.length+50,0);
        sizes.set(anchor.n,(sizes.get(anchor.n)??0)+size);
      }
    }
    let batch: number[] = [];
    let chars = 0;
    const flush = () => {
      const label = batch.join(studyText(study,'、',', '));
      const title = primary.doc.title.slice(0,64)+' · '+studyText(study,'第 '+label+' 题',
        (batch.length===1?'Question ':'Questions ')+label);
      const index=parts.length+1;
      parts.push({id:'part_'+index,index,title,
        goal:studyText(study,'按原题顺序讲解本组各小问，解释关键步骤并核对答案。',
          'Explain the steps for each subquestion in this group and check the answers in order.'),
        exercise:{sourceIds:group.map(s=>s.doc.id),numbers:batch}});
      batch=[];
      chars=0;
    };
    for (const n of numbers) {
      if (!sizes.has(n)) return;
      const size=sizes.get(n)!;
      if (batch.length && (batch.length>=3 || chars+size>budget/2)) flush();
      batch.push(n);
      chars+=size;
    }
    if (batch.length) flush();
    if (parts.length>100) return;
  }
  if (parts.length>1 || (parts.length && mentions.length && selection))
    return {createdAt:new Date().toISOString(),parts};
}

interface PageContext {
  pagesOnly?: boolean;
  selectedText?: string;
  previous?: NodeCitation[];
  priorFocus?: import('../types.js').ReviewFocus[];
  refs?: string[];
  restricted?: boolean;
  neighbor?: Neighbor;
  excluded?: string[];
}

// A reader can point at a page label. Prose around a selection, including
// commands or extra citations in generated text, must not select documents.
function selectedPage(sources: BookSource[], context: PageContext) {
  if (!context.selectedText) return;
  const match = /^\[?S([1-9]\d*)\s*(?:[:·•,]|的)?\s*(?:p(?:age)?\.?\s*(\d{1,5})|第?\s*(\d{1,5})\s*[页张])\]?$/i
    .exec(readerReferenceText(context.selectedText.trim()));
  if (!match) return;
  const doc = sources[Number(match[1]) - 1];
  const page = Number(match[2] ?? match[3]);
  if (!doc || !page || doc.kind === 'local-file') return;
  if ((context.restricted || context.refs?.length) && !context.refs?.includes(doc.id)) return;
  return { doc, page };
}

function citedPage(sources: BookSource[], context: PageContext, direction: number) {
  const pages = context.previous?.filter(c => c.pageNum);
  if (!pages?.length || !pages.every(c => c.sourceId === pages[0]!.sourceId)) return;
  const doc = sources.find(s => s.id === pages[0]!.sourceId);
  if (!doc || doc.kind === 'local-file' || (context.restricted && !context.refs?.includes(doc.id)) ||
      pages.some(c => c.sourceHash && c.sourceHash !== doc.meta?.contentHash)) return;
  const numbers = new Set(pages.map(c => c.pageNum!));
  const first = Math.min(...numbers), last = Math.max(...numbers);
  if (last - first + 1 !== numbers.size || (!direction && first !== last)) return;
  return {doc, page: direction > 0 ? last : first};
}

const nextPage = /(?:下|后)一?页(?!面|码)|\b(?:next|following) page\b/i;
const previousPage = /(?:上|(?<!当)前)一?页(?!面|码)|\b(?:previous|preceding|prior) page\b/i;
const thisPage = /这(?:一?页|道题|题|个(?:答案|解答|小问))|当前页|该页|本页|\b(?:this|current) (?:page|question|problem|answer)\b/i;
const joint = /和|及|与|、|还有|对比|对照|\b(?:and|relate[d]? to|compare|alongside)\b/i;

export function canLinkPages(question: string) {
  return !/(?:只|仅)(?:看|读|用|讲|查|对照|引用|参考|限|使用)|(?:不要|不用|不|别)\s*(?:看|查|读|用|讲|参考|第?\s*\d)|跳过|忽略|排除|除外|\b(?:only|solely|exclusively|skip|exclude|ignore|without)\b/i.test(question);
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
  context: PageContext = {},
): GroundedSourceContext | undefined {
  const direct = readerSelection(sources, question);
  const sameProblem=/同一(?:道)?题|同题|\bsame (?:problem|question)\b/i.test(question);
  const asksLast=/最后一?种(?:解法|方法)|\blast (?:method|approach|solution)\b/i.test(question);
  const title = !context.pagesOnly && (explicitSelection(question) || sameProblem)
    ? bindPaperTitles(sources,question) : undefined;
  function unavailable(zh:string,en:string): GroundedSourceContext {
    const note = studyText(study,zh,en);
    return { citations:[], promptText:note, locationNotes:[note], usedFts:false };
  }
  if (title?.missing) return unavailable('未找到指定年份的试卷，请核对年份和资料编号。','No matching paper. Check the year and source ID.');
  if (title?.ambiguous) {
    const note = studyText(study,'有多份同名资料，请指定编号。','Several sources have this title. Ask for the source ID. ') +
      title.ambiguous.map(n=>'S'+n).join(', ');
    return {citations:[],promptText:note,locationNotes:[note],usedFts:false};
  }
  const {text, requested: named, omitted, only, mentions} = title?.text ? readerSelection(sources,title.text) : direct;
  const remaining = /剩余|其余|余下|未讲|还没讲|没讲过|剩下|\b(?:remaining|uncovered|not (?:yet )?covered|rest of)\b/i.test(text);
  const partNumber = subquestion(text);
  if (partNumber && partStemOnly.test(text.trim())) questionsOnly = true;
  const targetQuestion = explicitSelection(text);
  const sole = mentions.filter(m=>!m.excluding).length === 1;
  const bySource: {doc:BookSource; selection:Selection}[] = [];
  const pages = (doc: BookSource, numbers: number[]) => {
    const existing = bySource.find(r => r.doc === doc && r.selection.kind === 'page');
    if (existing) existing.selection.numbers = [...new Set([...existing.selection.numbers,...numbers])];
    else bySource.push({doc, selection:{kind:'page', numbers:[...new Set(numbers)]}});
  };
  const skipped = new Map<BookSource,Set<number>>();
  // Split at every mention *before* applying exclusions. Otherwise the
  // excluded file's page numbers get attributed to the previous file.
  for (const [i,m] of mentions.entries()) {
    const doc = sources[m.n - 1];
    if (!doc || doc.kind === 'local-file') {
      if (!m.excluding) return;
      continue;
    }
    const part = text.slice(m.end, mentions[i + 1]?.start);
    let selection = explicitSelection(part);
    if (m.excluding) {
      if (selection?.kind === 'page') skipped.set(doc,new Set([...(skipped.get(doc) ?? []),...selection.numbers]));
      continue;
    }
    if (!selection && sole && !omitted.size && targetQuestion) selection = targetQuestion;
    if (!selection && sameProblem && sole && context.priorFocus?.length===1) {
      const prior=context.priorFocus[0]!;
      selection={kind:'problem',numbers:[prior.number],part:partNumber ?? prior.part};
    }
    if (selection?.kind==='problem') {
      selection.part ??= sole ? partNumber : undefined;
      if (selection.pages && only) selection.pageOnly=true;
    }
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
    if (!selection) return;
    if (selection.kind === 'page') pages(doc, selection.numbers);
    else bySource.push({doc,selection});
  }
  const next = nextPage.test(text), prev = previousPage.test(text);
  const focus = selectedPage(sources, context);
  const ordinal = numericQuestions(text).match(/第(\d+)道(?!路)|\b(first|second|third) (?:one|problem|question)\b/i);
  const order = ordinal && (ordinal[1] ? Number(ordinal[1]) : ['first','second','third'].indexOf(ordinal[2]!.toLowerCase())+1);
  const answerFollowup=asksLast || /(?:原|卷上|试卷上?的?|参考)(?:方法|解答|解法|答案|解)|第[一二三四五六\d]+种(?:解法|方法)|\b(?:worked solution|answer key)\b/i.test(text);
  const continuing = partNumber || order || answerFollowup || /这(?:道|一)?题|这(?:个|一步|一问|里|个条件|种解法)|上(?:一题|一问|面|一步)|刚才|前面|本题|同一题|接着|再讲|没懂|为什么(?:不|要|是|呢|这样|这么|[？?]|$)|怎么算|只(?:要|看|给我)(?:原题|题面|题干)|\b(?:this (?:question|problem|answer|step)|that step|second part|first part|explain it|why (?:is|does|did|not)|continue)\b/i.test(text);
  if (!context.pagesOnly && !named.size && !omitted.size && !next && !prev && !remaining &&
      !focus && !/这页|这一页|本页|当前页|\bthis page\b/i.test(text) &&
      (targetQuestion?.kind === 'problem' || !targetQuestion && continuing) &&
      (!!partNumber || answerFollowup || !/试卷|\bpaper\b/i.test(text)) &&
      !/其他(?:卷|试卷)|别的(?:卷|试卷)|各(?:卷|年)|历年|所有|全部|换(?:成|到|一份)|对比|比较|今年|去年|\d{4}\s*年|课件|讲义|课堂|老师|\b(?:each|compare|all|lecture)\b/i.test(text)) {
    let prior: import('../types.js').ReviewFocus[] = context.priorFocus ?? (context.previous ?? []).flatMap(c => {
      const numbers = printedProblemNumbers(c.snippet);
      return numbers.map(number=>({sourceId:c.sourceId,sourceHash:c.sourceHash,number,pages:undefined}));
    });
    if (prior.length && order) {
      const chosen = prior[order-1];
      if (!chosen) return unavailable('未定位到所指的那道题，请提供卷名和题号。','Which question do you mean? Please name the paper and number.');
      prior = [chosen];
    }
    if (prior.length) {
      const choices = [...new Set(prior.map(p=>p.number))];
      const files = new Set(prior.map(p=>p.sourceId));
      const ambiguous = files.size > 1 || (!targetQuestion && choices.length !== 1);
      const doc = sources.find(s=>s.id===prior[0]!.sourceId);
      const stale = !doc || doc.kind==='local-file' || (context.restricted && !context.refs?.includes(doc.id)) ||
        prior.some(p=>p.sourceId===doc.id && p.sourceHash && p.sourceHash!==doc.meta?.contentHash);
      if (ambiguous || stale) {
        const note = studyText(study, stale ? '原题资料已变化，请重新指定资料和题号。' : '上次涉及多道题或多份资料，请先确认哪份资料的哪一道题。',
          stale ? 'The original source changed. Ask for the paper and question number.' : 'Several problems or sources were used. Ask which one the reader means.');
        return {citations:[],promptText:note,locationNotes:[note],usedFts:false};
      }
      const selection = targetQuestion ?? {kind:'problem' as const,numbers:choices};
      const same = prior.find(p=>selection.numbers.length===1 && selection.numbers[0]===p.number);
      bySource.push({doc,selection:{...selection,pages:selection.pages ?? same?.pages,pageOnly:same?.pageOnly,part:partNumber ?? (targetQuestion ? undefined : same?.part)}});
    }
  }
  const current = thisPage.test(text);
  const absolute = !named.size && !omitted.size ? explicitSelection(text) : undefined;
  if (absolute?.kind === 'page' && !current && !next && !prev && !remaining) {
    const from = focus ?? citedPage(sources, context, 0);
    if (from) pages(from.doc, absolute.numbers);
  }
  if (!omitted.size && !remaining && (next || prev || current || focus && /这个|\b(?:this|it)\b/i.test(text))) {
    const target = focus ?? citedPage(sources, context, Number(next) - Number(prev));
    const direct = bySource.length === 1 && bySource[0]!.selection.kind === 'page' ? bySource[0] : undefined;
    // "p12 and the next page" includes both. "It's on the next page,
    // s2p12" already gives an absolute destination.
    if (direct && (prev || next) && joint.test(text)) {
      const ns = direct.selection.numbers;
      pages(direct.doc,[...(prev?[Math.min(...ns)-1]:[]),...(next?[Math.max(...ns)+1]:[])]);
    } else if (target && !named.size && !bySource.length) {
      if (absolute?.kind !== 'problem' && (!absolute || joint.test(text))) {
        const ns = [...(absolute?.numbers ?? [])];
        if (current || (!prev && !next)) ns.push(target.page);
        if (prev) ns.push(target.page-1);
        if (next) ns.push(target.page+1);
        pages(target.doc,ns);
      }
    } else if (target && current && joint.test(text) && !bySource.some(b => b.selection.part) && !only && !prev && !next) {
      pages(target.doc,[target.page]);
    } else if (!target && !named.size && (next || prev) && !absolute) {
      const note = studyText(study, '无法确定从哪一页继续，请读者指定资料编号和页码。不要用其他页面代替。',
        'The starting page is unclear. Ask for the source ID and page number. Do not substitute another page.');
      return {citations:[],promptText:note,locationNotes:[note],usedFts:false};
    }
  }
  for (const {doc,selection} of bySource) {
    const blocked = skipped.get(doc);
    if (blocked && selection.kind === 'page') selection.numbers = selection.numbers.filter(n=>!blocked.has(n));
    else if (omitted.has(sources.indexOf(doc)+1)) return;
  }
  if (!bySource.length || (context.pagesOnly && (remaining || bySource.some(b => b.selection.kind !== 'page')))) return;
  const room = Math.floor((budget - 2 * bySource.length) / bySource.length);
  if (room < 180) return;
  const allowRelated = !only && !remaining && !omitted.size && bySource.length === 1 && canLinkPages(text);
  const contexts = bySource.map(({ doc, selection }) => {
    if (asksLast && selection.kind==='problem') selection.lastMethod=true;
    const result = numberedRecall(sources, [doc.id], selection, room, reader, questionsOnly, study, allowRelated ? context : undefined);
    if (!result || questionsOnly || (!allowRelated && !asksLast) || selection.kind!=='problem' || selection.pages ||
        isSolutionBook('',doc.title) || !/答案|解答|解法|方法|\b(?:solutions?|answers?|method|approach)\b/i.test(text)) return result;
    // A separately uploaded answer key has to match the entire file stem,
    // not just a year, a shared question number or a lecture keyword.
    const keys=sources.filter(other => other!==doc && other.kind!=='local-file' && isSolutionBook('',other.title) &&
      (!context.restricted || context.refs?.includes(other.id)) && sheetName(other.title)===sheetName(doc.title));
    if (keys.length!==1) return result;
    const paired = numberedRecall(sources,[doc.id,keys[0]!.id],selection,room,reader,false,study);
    if (!paired) return result;
    paired.reviewFocus=result.reviewFocus;
    return paired;
  });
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
    reviewFocus: contexts.flatMap(c=>c?.reviewFocus ?? []),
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
  context?: PageContext,
): GroundedSourceContext | undefined {
  questionsOnly ||= !!selection.questionsOnly;
  const allowed = ids && new Set(ids);
  const wanted = new Set(selection.numbers);
  const excerpts = new Map<Anchor, Hit[]>();
  const docs = sources.flatMap((s, i) => {
    if ((allowed && !allowed.has(s.id)) || s.kind === 'local-file') return [];
    let anchors = locate(s, wanted, selection.kind, reader, questionsOnly);
    // Numbers can restart in each unit. A page plus an exercise number
    // selects their intersection; don't import every identically numbered item.
    if (selection.kind === 'problem' && (selection.part || selection.lastMethod || questionsOnly)) {
      const runs = new Map<number, Anchor[]>();
      for (const a of anchors) {
        if (!runs.has(a.run)) runs.set(a.run, []);
        runs.get(a.run)!.push(a);
      }
      anchors = [...runs.values()].flatMap(run => {
        if (questionsOnly && run[0]!.solution) return [];
        const spans = run.map(a => ({ solution:a.solution, hits:readSpan(reader, s, i + 1, a, !!selection.part) }));
        if (selection.pages && !spans.some(span => span.hits.some(h => h.pageNum && selection.pages!.includes(h.pageNum)))) return [];
        let hits = questionParts(spans, selection.part, questionsOnly, selection.pageOnly || !selection.part ? selection.pages : undefined);
        if (selection.lastMethod && !questionsOnly) hits=lastMethod(hits);
        if (!hits.length) return [];
        const first = { ...run[0]!, page: hits[0]!.pageNum, lead:'' };
        excerpts.set(first, hits);
        return [first];
      });
    } else if (questionsOnly) anchors = anchors.filter(a => !a.solution);
    else if (selection.pages) anchors = anchors.flatMap(a =>
      [...reader.range(s.id, a.first, a.last)].filter(r => r.pageNum && selection.pages!.includes(r.pageNum)).map(r => ({
        ...a, first:r.chunkIndex, last:r.chunkIndex, page:r.pageNum,
        start:r.chunkIndex === a.first ? a.start : 0, end:r.chunkIndex === a.last ? a.end : undefined,
      })));
    return anchors.length ? [{ s, i: i + 1, anchors }] : [];
  });
  if (!docs.length && !selection.part) return;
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
  if (missing.length && selection.part)
    note.push(studyText(study,
      '未定位到第 ' + missing.join('、') + ' 题的小问 (' + selection.part + ')，请说明材料缺口，不用其他小问代替。',
      'Could not locate part (' + selection.part + ') of question ' + missing.join(', ') + '. State the gap without substituting another part.'));
  else if (missing.length)
    note.push(
      en ? 'Unmatched ' + unit + ' numbers: ' + missing.slice(0, 80).join(', ') + '. Name the missing items without assuming missing pages.'
        : '未定位到第 ' + missing.slice(0, 80).join('、') + ' ' + kind + '，请说明具体缺项，不推断原件缺页。',
    );
  const catalog = matched.map((n) => {
    const entries = groups.get(n)!;
    const primary = entries.find((e) => !e.anchor.solution) ?? entries[0]!;
    return (en ? unit + ' ' + n : '第' + n + kind) + ' ' + entries.map(labelFor).join(' / ') + (selection.part ? '' : ' ' + primary.anchor.lead);
  });
  const groupsText = catalog.join('\n');
  if (groupsText.length < budget * 0.37) note.push(groupsText);
  else note.push((en ? 'Located ' + unit + ' numbers: ' : '可定位的' + kind + '号为 ') + matched.join(en ? ', ' : '、').slice(0, Math.floor(budget * 0.12)));
  const limit = Math.floor(budget * 0.4);
  const header = note.join('\n').slice(0, limit);
  // Include complete question/solution pairs before spending space on the
  // next one. Headers are navigation only and never generate citation tags.
  const selected: Hit[] = [];
  const included = new Set<number>();
  let room = budget - header.length - (selection.part ? 0 : 180);
  let count = 0;
  for (const n of matched) {
    const entries = groups.get(n)!;
    if (docs.length > 1) entries.sort((a,b) => Number(a.anchor.solution) - Number(b.anchor.solution));
    const hits = entries.flatMap(e => excerpts.get(e.anchor) ?? readSpan(reader, e.src, e.index, e.anchor));
    const cost = hits.reduce((size, h) => size + (selection.part ? excerptCost(h)
      : h.text.length + h.sourceTitle.length + (h.authorityLabel?.length ?? 0) + 44), 0);
    if (cost > room && selected.length) break;
    selected.push(...hits);
    included.add(n);
    room -= cost;
    if (room < 0) break;
    count++;
  }
  const partial = count < matched.length;
  const notice = partial && !selection.part ? studyText(study,
    '\n上方是定位目录，只有下方带引用标签的段落是实际原文。本节只讲下方已取齐的' + kind + '，其余按原编号安排在后续小节中逐项回读。',
    '\nThe list above is an index. Only tagged excerpts below are evidence. Cover only complete items here and retrieve the rest by number in later sections.',
  ) : '';
  if ((selection.kind === 'page' || selection.pages) && !selection.part && !selection.pageOnly && !questionsOnly && !partial && !missing.length &&
      docs.length === 1 && context?.neighbor && selected.length) {
    // Reserve all requested pages before adding anything. Read the statement
    // first, then complete continuation pages in document order.
    let available = budget - header.length - selected.reduce((n,h)=>n+excerptCost(h),0);
    const seen = new Set(selected.map(h => h.chunkIndex));
    const checked = new Set<number>();
    const index = docs[0]!.i;
    const additions = new Map<number, Hit[]>();
    for (const seed of selected) {
      if (available <= 0) break;
      if (checked.has(seed.chunkIndex)) continue;
      for (const {hit} of linkedExercise(seed, context.neighbor, context.excluded)) {
        checked.add(hit.chunkIndex);
        if (seen.has(hit.chunkIndex)) continue;
        seen.add(hit.chunkIndex);
        const page = additions.get(hit.pageNum!) ?? [];
        page.push({...hit, sourceIndex:index});
        additions.set(hit.pageNum!, page);
      }
    }
    for (const page of additions.values()) {
      const price = page.reduce((n,h)=>n+excerptCost(h),0);
      if (price > available) break;
      selected.push(...page);
      available -= price;
    }
    selected.sort((a,b)=>a.chunkIndex-b.chunkIndex);
  }
  const result = renderExcerpts(sources, selected, budget, false, header + notice);
  // A page tag can refer just to a long shared stem. Do not remember a
  // subquestion as available when the excerpt was cut before its contents.
  if (selection.part && result.excerptChars !== selected.reduce((n,h) => n + h.text.length, 0)) {
    const gap = studyText(study,
      '本轮摘录篇幅不足，小问 (' + selection.part + ') 的原文未取齐。请说明缺口，不推测缺失内容。',
      'The excerpt budget did not fit all of part (' + selection.part + '). State the gap without guessing.');
    return { ...renderExcerpts(sources,selected,budget,false,gap), locationNotes:[gap], problemNumbers:[] };
  }
  if (missing.length) result.locationNotes = [note[1]!];
  if (selection.kind === 'problem') {
    result.problemNumbers = matched;
    const focus = docs.flatMap(({s,anchors}) => {
      if (!result.citations.some(c=>c.sourceId===s.id)) return [];
      return [...new Set(anchors.map(a=>a.n))].filter(n=>included.has(n)).map(number=>({
        sourceId:s.id, sourceHash:s.meta?.contentHash, number, pages:selection.pages, part:selection.part, pageOnly:selection.pageOnly,
      }));
    });
    if (focus.length && focus.length<=300) result.reviewFocus=focus;
  }
  return result;
}
