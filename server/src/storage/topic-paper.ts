import { exerciseReader } from '../ai/exercise-context.js';
import { ordinalDigits, printedLabel } from '../ai/exercise-markers.js';
import { explicitSelection, type ChunkReader, type ChunkRow } from '../ai/numbered-recall.js';
import { numericQuestions, printedOrdinals } from '../ai/review-location.js';
import { containsQuestion, normalized, sourceLabels } from '../ai/review-materials.js';
import type { ExternalSourceChunkHit } from '../ai/source-context.js';
import { hasBodyLine } from '../shared/page-text.js';
import type { BookSource, Chapter, NodeCitation, ReviewFocus, ReviewGuide } from '../types.js';
import { relevantMethods, topicPapers } from './passage-retrieval.js';

interface TopicRequest {
  sources: BookSource[];
  question: string;
  selectedText?: string;
  chapter?: Chapter;
  priorFocus?: ReviewFocus[];
  previous?: NodeCitation[];
  guide?: ReviewGuide;
  reader: ChunkReader;
  search: (doc: BookSource, text: string) => Promise<ExternalSourceChunkHit[]>;
}

const switchTarget =
  /换(?:成|到|个|一|道|份|题|卷|资料)|另(?:一|外)|其他|别的|出一?道|[之以][前后]|[上下](?:一?页|一?道|一题)|最后一[道题]|\b(?:another|other|next|previous|switch|before|after)\b/i;
const overview =
  /所有|全部|每道|逐题|题都|整卷|历年|今年|去年|对比|比较|分别|目录|封面|考试范围|考点清单|\b(?:compare|each|all|contents|cover|scope)\b/i;
const problem = /(?<![话标主问])题|\b(?:problem|question|exercise)\b/i;
const explain = /讲|解析|解答|怎么[做算解]|\b(?:explain|solve|walk me through)\b/i;

// Search only the subject of the reader's request. A filename can match
// every page, and subpart numbers are for numberedRecall, not translation.
function subject(question: string) {
  return numericQuestions(question)
    .replace(
      /(?:第[一二三四五六七八九十\d]+次)?期[中末](?:考试)?[一二三四五六七八九十\d]*|(?<![a-z])(?:mid[ _-]*term|finals?|exam|paper|quiz|test|mid)(?:[ _-]*exam)?[ _#-]*(?:\d+|i{1,3})?(?![a-z])|S\d+|(?:19|20)\d\d年?/gi,
      ' ',
    )
    .replace(/第\s*\d+\s*小?问|\b(?:part\s+[a-z\d]+|(?:first|second|third) part)\b|[(（][a-z\d][)）]/gi, ' ')
    .replace(/(?:标准|参考)?答案|(?:最后一?|第\d+|这|那)种(?:方法|解法)|解题思路|一遍|具体|详细/g, ' ')
    .replace(
      /根据|按照|麻烦|请|帮我|给我|先讲|讲解|讲讲|讲|解析|分析|解释|解答|一下|看看|关于|相关|涉及|这里|那里|[这那]一?[个道份张套]|[原考试例习]题|试卷|卷子|卷上|[这那本]题|题目|题|怎么[算做解]|呢|吧|的/g,
      ' ',
    )
    .replace(
      /\b(?:please|explain|solve|show|me|walk|through|the|a|an|this|that|here|on|in|from|about|related|to|problem|question|exercise)\b/gi,
      ' ',
    )
    .replace(/[\s,，。?？!！]+/g, ' ')
    .trim();
}

const navigation =
  /目录|封面|(?:^|\s)(?:table of contents|contents|cover page|exam index)\b|(?:\.{3,}|…{2,})\s*(?:p(?:age)?\.?\s*)?\d+\s*$/im;
const pointsOrContinuation = /^[\s:：.-]*[(\[]?(?:continued|续|\d+\s*(?:points?|pts?\.?|分))[)\]]?/i;
const printed = (text: string) => printedOrdinals(ordinalDigits(text));
type Piece = ChunkRow & { number: number };

// Resolve even unlabelled chunks against the original in reading order,
// never against an inherited search heading or a page number alone.
function questions(doc: BookSource, reader: ChunkReader, excluded: string[]) {
  let read = exerciseReader();
  const pieces: Piece[] = [];
  const blocked = new Set<number>();
  const terms = excluded.map(normalized).filter(Boolean);
  for (const row of reader.scan(doc.id)) {
    if (navigation.test(row.text)) {
      read = exerciseReader();
      continue;
    }
    for (const { hit, group } of read({ ...row, text: printed(row.text) })) {
      if (!group?.number) continue;
      // Numbered recall will include all continuations of this problem.
      if (terms.some((t) => normalized(hit.text).includes(t))) blocked.add(group.number);
      const body = hit.text.replace(printedLabel, '').replace(pointsOrContinuation, '');
      if (hit.text.split('\n').some(hasBodyLine) && body.split('\n').some(hasBodyLine))
        pieces.push({ ...hit, number: group.number });
    }
  }
  return pieces.filter((r) => !blocked.has(r.number));
}

function atLocation(row: Piece, ref: { pageNum?: number; lineStart?: number }) {
  if (ref.pageNum) return ref.pageNum === row.pageNum;
  return !!ref.lineStart && ref.lineStart >= row.lineStart && ref.lineStart <= row.lineEnd;
}

function uniqueNumber(rows: Piece[]) {
  const numbers = new Set(rows.map((r) => r.number));
  if (numbers.size === 1) return rows[0]!.number;
}

export async function topicPaper(input: TopicRequest): Promise<{ doc: BookSource; number: number } | undefined> {
  const { sources, chapter, reader, priorFocus, previous, guide = chapter?.outline?.review } = input;
  const question = input.question.normalize('NFKC');
  if (switchTarget.test(question) || overview.test(question) || explicitSelection(question)) return;
  const scope = topicPapers(sources, question);
  if (!scope?.papers.length || (!problem.test(question) && !(scope.named && explain.test(question)))) return;
  const selection = scope.pointer && input.selectedText?.trim();
  if (selection && (sourceLabels(selection).length || explicitSelection(selection))) return;
  const topic = selection || subject(question);
  const pointing = !topic && scope.pointer && !priorFocus?.length && previous?.length;
  if (!pointing && !/\p{L}{2}/u.test(topic)) return;

  const methods = guide ? relevantMethods(guide, topic) : [];
  const anchors = methods.flatMap((m) =>
    [...(m.questions ?? []), ...(m.pages ?? [])].filter(
      (q) => (!m.sourceIds.length || m.sourceIds.includes(q.sourceId)) && !('contrast' in q && q.contrast),
    ),
  );
  const history = priorFocus?.length ? priorFocus : previous;
  let papers = scope.papers;
  if (!scope.named && history?.length) {
    papers = papers.filter((doc) =>
      history.every((h) => h.sourceId === doc.id && (!h.sourceHash || h.sourceHash === doc.meta?.contentHash)),
    );
  } else if (!scope.named && anchors.length) {
    papers = papers.filter((doc) => anchors.some((q) => q.sourceId === doc.id));
  }
  if (papers.length !== 1) return;
  const doc = papers[0]!;
  if (guide?.restricted && !chapter?.sourceRefs?.includes(doc.id)) return;
  const rows = questions(doc, reader, guide?.excluded ?? []);
  if (!rows.length) return;
  if (!scope.named && !priorFocus?.length && previous?.length) {
    const cited = rows.filter((r) =>
      previous.some((c) => atLocation(r, c) && containsQuestion(r.text, printed(c.snippet))),
    );
    if (!cited.length) return;
    if (pointing) {
      const number = uniqueNumber(cited);
      return number ? { doc, number } : undefined;
    }
  }

  const verified = rows.filter((r) =>
    anchors.some((q) => q.sourceId === doc.id && atLocation(r, q) && containsQuestion(r.text, printed(q.label))),
  );
  if (!scope.named && !history?.length && scope.papers.length > 1 && !verified.length) return;
  // Selected text stays local. Do not give a quote to the question rewriter.
  if (selection) {
    const number = uniqueNumber(rows.filter((r) => containsQuestion(r.text, topic)));
    return number ? { doc, number } : undefined;
  }
  const hits = await input.search(doc, topic);
  let best: number | undefined;
  for (const hit of hits) {
    if (hit.sourceId !== doc.id) continue;
    const candidates = rows.filter(
      (r) => r.chunkIndex === hit.chunkIndex && (!hit.pageNum || r.pageNum === hit.pageNum),
    );
    const exact = candidates.filter((r) => containsQuestion(r.text, topic));
    const number = uniqueNumber(exact.length ? exact : candidates);
    if (!number) continue;
    if (exact.length) return { doc, number };
    best ??= number;
  }
  const number = best ?? uniqueNumber(verified);
  if (number) return { doc, number };
}
