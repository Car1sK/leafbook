import { answerHeading, answerBook, answerFile } from './exercise-markers.js';
import { createHash } from 'node:crypto';
import type { BookSource } from '../types.js';
import { documentFormat } from '../shared/document-format.js';
import { studyText, type StudyLanguages } from '../shared/language.js';
import { hasBodyLine, passageText, withoutPagePlaceholders } from '../shared/page-text.js';
import { buildOutlineCorpusDigest, outlineBudget } from './source-skeleton.js';
import { buildChunksForSource, type SourceChunkInput } from './source-chunks.js';
import { examStages, planningText, reviewIntent, stageMatches } from './review-boundary.js';
import { extractTextFromHtml } from './html-parser.js';
import { withoutReferences } from './source-text.js';
import { catalogBody, collectStems, htmlLocations, question, questionDigest, questionRequest, type Stem } from './review-catalog.js';

// A local planning projection. Never accept a catalog from upload metadata
// or serialize it as part of a document, book or model request.
const reviewCatalog = Symbol('reviewCatalog');

export type ReviewSource = Pick<BookSource, 'title'> &
  Partial<BookSource> & {
    /** Selected text from the indexed draft, never part of a published book. */
    reviewExcerpt?: string;
    [reviewCatalog]?: { stems: Stem[]; opening: string };
  };

export interface ReviewRequest extends StudyLanguages {
  title: string;
  goal?: string;
  background?: string;
  focusDirective?: string;
  sources?: ReviewSource[];
}

type Role = '范围' | '题目' | '讲义' | '参考';
const scopeTitle =
  /考纲|考(?:试|核)(?:说明|复习|重点|范围|大纲)|复习(?:提纲|范围|重点)|命题范围|考试要求|考点(?:清单|汇总)|\b(?:exam|test|midterm|final)[ _-]*(?:scope|coverage|topics|guide|review)\b/i;
const stageList = /(?:mid(?:[\s_-]*term)?|exam|test|final)[\s_-]*(?:\d+|i{1,3})?[\s_-]*(?:topics?|scope|coverage)(?![a-z])|(?:期中|期末)(?:考试)?(?:范围|考纲|考点清单)/i;
const exercises =
  /作业|试题|习题|真题|样卷|仿真卷|模拟卷|题集|试卷|例题|练习|评分标准|答案解析|(?:^|[^a-z])(?:hw|homework|exercise|quiz|problem[ _-]*set|worksheet|past[ _-]*paper|practice|mock|rubric|assignment|solutions?)(?![a-z])/i;
const classes = /课件|讲义|课堂|讲课|笔记|第.{1,5}讲|lecture|slides?|seminar|tutorial|discussion|recitation/i;
const scopeMarker =
  /考试范围|考试重点|考核范围|复习范围|命题范围|必考(?:内容|考点)?|(?:主要|只|仅)考(?:查)?|考点(?:清单|如下|包括)?\s*[:：]|(?:exam|test|midterm|final)\s+(?:scope|topics?|coverage|covers?|includes?)|topics?\s+(?:on|for)\s+(?:the\s+)?(?:exam|test|midterm|final)/i;
const noMarker =
  /不讲|略过|不(?:在考试范围|考(?!虑)(?:查|察|核)?|要求|包含|包括|列入)|排除(?:项)?|无需掌握|非考点|不是考点|\b(?:not\s+(?:be\s+)?(?:covered|included|examined|tested|on the exam|required)|out of scope|exclud(?:ed?|es|ing)|exclusions?|will not cover|does not include)\b/i;
const logistics =
  /^(?:考试时间|考试地点|考试形式|考试时长|考场|注意事项|联系方式|开卷|闭卷|exam (?:date|time|format)|duration|location|instructor|date|room|office hours)\b|^(?:考试时间|考试地点|考试形式|考试时长|考场|注意事项|总分|满分|分值)/i;

// A question may ask how to calculate "test coverage". Only a scope
// declaration at the start of a line introduces an administrative list.
export function startsScopeList(line: string) {
  const value = cleanPoint(line);
  const marker = scopeMarker.exec(value);
  return !question.test(line) && (isDeclaration(value, marker) || /^考纲/.test(value));
}

// Only administrative headings can start a course-wide list. Mentions in
// brackets, problem statements and local method notes remain ordinary text.
function isDeclaration(line: string, match: RegExpExecArray | null) {
  if (!match) return false;
  const prefix = line.slice(0, match.index).trim();
  return /^(?:本次|本学期|本课程|课程|本次期末|期末|期中|本次期中|本门课|通知[：:]?|the|this|our|course|final|midterm)?$/i.test(prefix)
    && !/^[）)\]】]/.test(line.slice(match.index + match[0].length).trim());
}

// Slide decks often give an unnumbered situation followed by a few questions.
// A rhetorical heading and a numbered list of instructions are not a problem.
export const answerMarker = answerHeading;
export const caseAnswer =
  /^[ \t>#*•-]*case[ \t]*\d+[.:：\s–—-]+[#>*•-]*[ \t]*(?:answers?|solutions?|参考答案|答案|解析|解答)(?:[：:\s]|$)/im;

// PDF text runs can split a heading anywhere inside a word. Keep the printed
// label for page/line lookups and use the number only to pair an answer.
const spacing = '[^\\S\\r\\n]*';
const activityHeading = new RegExp(
  '^[ \\t>#*•-]*(' + [...'activelearning', '#?', '(\\d+)'].join(spacing) + ')\\b',
  'im',
);

export function activeLearning(text: string) {
  const heading = activityHeading.exec(text);
  if (!heading) return;
  const rest = text.slice(heading.index + heading[0].length).replace(/^[\s#*:：.\-–—]+/, '');
  const title = rest.split('\n', 1)[0]!;
  const answer =
    /(?:^|[/:：\-–—(])(?:answers?|solutions?)\b/i.test(title.replace(/[\s*]/g, '')) ||
    /^(?:answers?|solutions?)\b|\b(?:answers?|solutions?)\s*$/i.test(title);
  const prompt = withoutPagePlaceholders(rest.split(answerMarker, 1)[0]!);
  const question =
    !answer &&
    withoutPagePlaceholders(text).split('\n').some(hasBodyLine) &&
    /[?？]|\b(?:calculate|determine|compute|find|explain|compare|draw|show|identify|decide|predict|use|suppose|assume|given)\b/i.test(
      prompt,
    );
  return { label: heading[1]!, number: heading[2]!, answer, question };
}

export function isSolutionBook(opening: string, title?: string) {
  if (title && answerFile.test(title.replace(/\.\w+$/, '').trim())) return true;
  if (/^[\s#]*(?:solution|解答|정답|उत्तर|đáp án)[ \t]*(?:\r?\n|$)/i.test(opening)) return true;
  const heading = opening.search(answerBook);
  if (heading < 0) return false;
  const before = opening.slice(0, heading);
  return !/[?？]/.test(before) && !before.split('\n').some((line) => question.test(line.trim()));
}

export function answerLead(text: string) {
  return normalized(text.split(answerMarker, 1)[0]!.replace(/^\s*(?:[-•]|[a-z][.)])\s*/i, ''));
}

function isCaseQuestion(prompt: string) {
  return (
    /[?？]|(?:请|试)(?:求|判断|分析|说明|计算)|\b(?:calculate|determine|compute|decide whether)\b/i.test(
      prompt,
    ) &&
    /(?:案例|例题|情境|假设|已知|某(?:公司|人|企业|实验|学校|工厂)|给定)|\b(?:example|case study|suppose|assume|given|imagine|you (?:are|have|learn)|a firm)\b/i.test(
      prompt,
    )
  );
}

// The same question can be followed by several answer slides, each repeating
// a subquestion. An independent case with an answer on the same page still counts.
export function caseQuestions<T extends { text: string; chunkIndex: number; sourceId?: string }>(
  chunks: T[],
) {
  const previous = new Map<string, string>();
  const cases = new Set<T>();
  for (const chunk of [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex)) {
    const id = chunk.sourceId ?? '';
    if (caseAnswer.test(chunk.text)) continue;
    const activity = activeLearning(chunk.text);
    if (activity) {
      if (activity.question) cases.add(chunk);
      continue;
    }
    const prompt = answerLead(chunk.text);
    if (!prompt || (answerMarker.test(chunk.text) && previous.get(id)?.includes(prompt))) continue;
    previous.set(id, prompt);
    if (isCaseQuestion(prompt)) cases.add(chunk);
  }
  return cases;
}

export function materialRole(title: string): Role {
  return scopeTitle.test(title) || stageList.test(title)
    ? '范围'
    : exercises.test(title)
      ? '题目'
      : classes.test(title)
        ? '讲义'
        : '参考';
}

export function normalized(value: string) {
  return passageText(value).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function reviewMethodKey(value: string) {
  return normalized(value)
    .replace(/^[\d一二三四五六七八九十]+[.、)]\s*/, '')
    .replace(/[*\x60#\s【】[\]]/g, '');
}

// A label inside an assignment or a transition is part of the local
// expression. An explicit instruction to select / exclude files wins.
export function sourceLabels(text: string) {
  const symbols = new Set<number>();
  if (
    !/资料|材料|课件|文件|来源|原文|只(?:用|查|看|读)|仅(?:限|用|查|看)|排除|忽略|跳过|\b(?:source|file|document|exclude|only)s?\b/i.test(
      text,
    )
  ) {
    const expression =
      /(?<![a-z0-9])S[1-9]\d*\s*(?:[=<>≥≤≠]|(?:→|->|⇒|到|至|\bto\b)\s*S[1-9]\d*(?![a-z0-9]))/gi;
    for (const span of text.matchAll(expression)) {
      if (
        /(?:到|至|\bto\b)/i.test(span[0]) &&
        !/(?:状态|变量|转移|转换|\bstates?\b|\btransitions?\b)/i.test(text)
      )
        continue;
      for (const match of span[0].matchAll(/S[1-9]\d*/gi)) symbols.add(span.index + match.index);
    }
  }
  return [...text.matchAll(/(?<![a-zA-Z0-9])S([1-9]\d*)(?![a-zA-Z0-9])/g)].filter(
    (m) => !symbols.has(m.index),
  );
}

export function namedSourceNumbers(docs: ReviewSource[], text: string, questionOnly = false) {
  const line = normalized(text);
  const refs = new Set(Array.from(sourceLabels(text.normalize('NFKC')), (m) => Number(m[1])));
  docs.forEach((s, i) => {
    const stem = normalized(s.title.replace(/\.(?:pdf|pptx?|txt|md|docx?)$/i, ''));
    if (stem.length < 2 || !/\p{L}/u.test(stem)) return;
    for (let pos = line.indexOf(stem); pos >= 0; pos = line.indexOf(stem, pos + 1)) {
      if (/^[a-z0-9]/.test(stem) && /[a-z0-9]/.test(line[pos - 1] ?? '')) continue;
      if (/[a-z0-9]$/.test(stem) && /[a-z0-9]/.test(line[pos + stem.length] ?? '')) continue;
      if (
        questionOnly &&
        stem.length <= 3 &&
        !/(?:按|见|依据|参照|参考|结合|对照|资料|文件|来自|用|《)\s*$/.test(line.slice(0, pos))
      )
        continue;
      refs.add(i + 1);
      break;
    }
  });
  return refs;
}

// In a page address "s2p17" is two tokens. A bare lower-case s2 can
// still be a variable, so don't promote it without a location.
export function readerReferenceText(raw: string) {
  return raw.normalize('NFKC').replace(
    /(?<![a-z0-9])s([1-9]\d*)(?!\d)\s*(?=(?:[:·•,]|的)?\s*(?:p(?:ages?)?\.?\s*#?\s*\d{1,5}(?![a-z0-9])|第?\s*\d{1,5}(?:\s*[-~—–、,到至和及]\s*第?\s*\d{1,5})*\s*[页张]))/gi,
    'S$1 ',
  );
}

// Parse source controls only from the original reader input. A search
// translation or a chapter subtitle must never grant access to another file.
export function readerSelection(docs: ReviewSource[], question: string) {
  const text = readerReferenceText(question);
  const requested = namedSourceNumbers(docs, text, true);
  const mentions: Array<{n:number; start:number; end:number; excluding:boolean}> = [];
  const omitted = new Set<number>();
  const only =
    /(?:只(?:看|用|读|讲|查|比较|对照|引用|参考)|仅(?:限|看|用|读|查|比较|对照|引用|参考|使用)|剩余|其余|剩下|余下|未讲)|\b(?:only|exclusively|solely)\b/i.test(
      text,
    );
  let last = 0;
  let excluding = false;
  for (const m of text.matchAll(/(?<![a-z0-9])s([1-9]\d*)(?![a-z0-9])/gi)) {
    const before = text.slice(last, m.index);
    excluding =
      /(?:(?:不(?:要|用)?|别)(?:再)?(?:看|读|用|引用|讲|查|包括|参考)|排除|除去|去掉|跳过|忽略|不含|\b(?:except|exclude|excluding|omit|skip|without|ignore))\s*$/i.test(
        before,
      ) ||
      (excluding && /^\s*(?:[,、]|和|及|and)\s*$/i.test(before));
    if (excluding) {
      omitted.add(Number(m[1]));
      requested.delete(Number(m[1]));
    } else if (/(?:\b(?:compare|sources?|files?)|对比|比较|资料|文件|只看|仅用)\s*$/i.test(before)) {
      requested.add(Number(m[1]));
    }
    last = m.index + m[0].length;
    const n = Number(m[1]);
    if (excluding || requested.has(n) || omitted.has(n)) mentions.push({n,start:m.index,end:last,excluding});
  }
  return { requested, omitted, only, mentions, text };
}

function cleanPoint(line: string) {
  return line
    .replace(/^[#>*·•▪●\s:：、\-]+/, '')
    .replace(/^(?:[（(]?\d{1,3}[）).、:：]|[一二三四五六七八九十]+[、.])\s*/, '')
    .replace(/^(?:包括|包含|如下|是|为|仅限|about)\s*[:：]?\s*/i, '')
    .replace(/[。，.,:：；;！!]+$/, '')
    .trim();
}

// A list of topics or a slide title alone is not a lesson. Look for an
// independent explanation, worked step or equation outside the scope list.
function teachingLine(raw: string, line: string, inList: boolean) {
  return hasBodyLine(raw) && (
    (answerMarker.test(raw) && !!raw.replace(answerMarker, '').trim()) ||
    /\S\s*[=＝≈⇒]\s*\S|先.+再|若.+则|因此|由此可得|等于|定义为|\b(?:equals?|because|therefore)\b/i.test(line) ||
    (!inList && line.length >= 12 && /[。.!！]\s*$/.test(raw) && !/考试|考场|复习|[开闭]卷|\bexam\b/i.test(line))
  );
}

/** Only take a list from an actual scope signal. A chapter heading alone is not a requirement. */
export function scopePoints(raw: string, scopeFile = false, lecture = false) {
  const included: string[] = [],
    excluded: string[] = [];
  let mode: 'on' | 'off' | undefined = scopeFile ? 'on' : undefined;
  let found = false;
  const teaching: string[] = [];
  const text = (lecture ? withoutPagePlaceholders(passageText(raw)) : raw)
    .replace(/<!--\s*page:\d+\s*-->/g, '\n')
    .replace(/\*\*/g, '')
    .replace(/(?:^|[\s,，；;。])(?=\d{1,3}[.、)）]\s*(?!\d))/gm, '\n')
    .replace(
      /(?:[，,。;；]|\.(?=\s))\s*(?=不考(?!虑)|排除|必考|考查|只考|考试范围|exclud|exclusions?\b|not (?:tested|included)|out of scope|(?:exam|test) (?:scope|topics?))/gi,
      '\n',
    );
  // Isolate each clause before determining the sign. In particular, "A, B, C
  // is excluded" must not turn A and B into exclusions.
  const lines = text
    .split(lecture ? /[\r\n；;]+|(?<=。)/ : /[\r\n；;]+/)
    .flatMap((line) =>
      noMarker.test(line) && (scopeMarker.test(line) || /[，,]/.test(line)) &&
        !/^(?:exclude(?:d)?|excluding|exclusions?|out of scope|not (?:tested|included))\b/i.test(cleanPoint(line))
        ? line.split(/(?:，|,(?!\d)|。|、(?=[^、，,]*不考(?!虑))|\s+but\s+)/i)
        : [line],
    );
  for (const rawLine of lines) {
    let line = cleanPoint(rawLine);
    if (!line) continue;
    line = line.replace(/^(?:但(?:是)?|而|不过|其中|except that |but )\s*/i, '');
    const match = scopeMarker.exec(line);
    const positive = isDeclaration(line, match) ? match : null;
    const neg = noMarker.exec(line);
    // "Exclude zero from the denominator" is not an exclusion from an exam.
    const negative = neg && (/不考(?!虑)|不在考试范围|非考点|不是考点|(?:考|测验).*(?:排除|不要求)|\b(?:not (?:on|tested|examined)|out of scope|will not cover|excluded from (?:the )?(?:exam|test))\b/i.test(line)
      || /^(?:排除项?|不要求|不讲|略过|无需掌握|exclusions?|excluded|out of scope)\s*[:：]/i.test(rawLine.trim())
      || scopeFile && !teachingLine(rawLine, line, true)) ? neg : null;
    if (match && !positive && !negative) { mode = undefined; continue; }
    const bullet = /^\s*(?:[-*•▪●]|[（(]?\d+[.)）、]|[一二三四五六七八九十]+[、.])/.test(rawLine);
    if (logistics.test(line) || question.test(line)) {
      mode = undefined;
      continue;
    }
    if (negative) {
      found = true;
      const left = cleanPoint(line.slice(0, negative.index).replace(/\b(?:will|is|are)\s*$/i, ''));
      const right = cleanPoint(line.slice(negative.index + negative[0].length));
      line = left && (!right || /^(?:in |on |from |for |内容|部分)/i.test(right)) ? left : right;
      // “X is excluded” is a full sentence; only “Excluded:” starts a negative list.
      mode = line ? (scopeFile ? 'on' : undefined) : 'off';
    } else if (positive) {
      found = true;
      line = cleanPoint(line.slice(positive.index + positive[0].length));
      mode = 'on';
    } else if ((lecture || !!mode) && teachingLine(rawLine, line, !!mode)) {
      teaching.push(line);
      mode = undefined;
      continue;
    } else if (!mode || (!found && !bullet && !scopeFile)) continue;
    if (!line || /^(?:大纲|范围|考点|考试|复习|考试复习|topics?|exam|scope|including|includes?)$/i.test(line))
      continue;
    if (
      line.length > 145 ||
      (/(?:^#{1,4}\s|^\w+\s+(?:\d|[A-Z]))/.test(rawLine) && !bullet && !positive && !negative)
    ) {
      mode = undefined;
      continue;
    }
    if ((!mode && !negative) || (!found && !bullet && !/[,，、]/.test(line))) continue;
    if (/<\/?[a-z][^>]*>|\\(?:d?frac|int|begin)\b|\\[,;!]|[\\{}]$|^[)\]）]/i.test(line)) { mode = undefined; continue; }
    const points = line
      .split(/、|，|,\s+(?=[\p{L}])/u)
      .map(cleanPoint)
      .filter(
        (s) =>
          s && s.length <= 100 && !logistics.test(s) && !/^(?:及|和|与|and|or|etc|等|仅|其余|其他)$/i.test(s),
      );
    (negative || mode === 'off' ? excluded : included).push(...points);
  }
  return { included: [...new Set(included)], excluded: [...new Set(excluded)], found, teaching };
}

export function containsQuestion(text: string, label: string) {
  const content = normalized(text),
    key = normalized(label);
  if (!key) return false;
  for (let i = content.indexOf(key); i !== -1; i = content.indexOf(key, i + 1)) {
    if (/^[a-z0-9]/.test(key) && /[a-z0-9]/.test(content[i - 1] ?? '')) continue;
    if (/\d$/.test(key) && /\d/.test(content[i + key.length] ?? '')) continue;
    return true;
  }
  return false;
}

function solutionSheet(title: string) {
  return isSolutionBook('', title) || /答案(?:卷)?(?:\.\w+)?$/.test(title);
}

const hiddenMarkup = /<(?:script|style|template)\b|<\w+[^<>\n]*\s(?:aria-)?hidden(?:\s|=|>)/i;
function visibleText(raw: string) {
  return hiddenMarkup.test(raw) ? extractTextFromHtml(raw).content : planningText(raw);
}

function catalogForSource(source: ReviewSource, chunks: Iterable<SourceChunkInput>) {
  const slides = documentFormat(source) === 'pptx' || classes.test(source.title);
  const solutions = solutionSheet(source.title);
  const lists = solutions || materialRole(source.title) === '题目' || !!source.meta?.scanPages?.length;
  if (!slides) return collectStems(chunks, { lists, solutions });

  const rows = Array.from(chunks);
  const scenarios = new Map<number, { label: string; excerpt: string }>();
  for (const chunk of caseQuestions(rows)) {
    const activity = activeLearning(chunk.text);
    if (!chunk.lineStart || (!chunk.pageNum && !activity)) continue;
    if (!activity && chunk.text.split('\n').some(line => question.test(line.trim()))) continue;
    const label = activity?.label ?? chunk.text.split('\n', 1)[0]!.replace(/^#+\s*/, '').trim().slice(0, 72);
    const excerpt = chunk.text.split(answerMarker, 1)[0]!.replace(/\s+/g, ' ').trim().slice(0, 320);
    scenarios.set(chunk.lineStart, { label, excerpt });
  }
  return collectStems(rows, { lists, solutions, scenarios });
}

// Question headings need a complete pass. Pick up the scope hits during
// that same pass, without a second search or a full copy of the book.
export function indexedReviewSource(source: BookSource, chunks: Iterable<SourceChunkInput>, original: () => string) {
  const declarations: SourceChunkInput[] = [], mentions: SourceChunkInput[] = [];
  let opening = '';
  let html = false;
  function* read(rows: Iterable<SourceChunkInput>) {
    for (const row of rows) {
      if (!html && (hiddenMarkup.test(row.text) ||
          /<(?:!doctype\s+html|html\b|body\b|h[1-6]\b|p(?:\s|>))|<\/(?:div|span|li|p)>/i.test(row.text))) {
        html = true;
        return;
      }
      if (!opening) opening = row.text.slice(0, 240);
      const hits = scopeMarker.test(row.text) || noMarker.test(row.text) ? declarations
        : /考纲|考点|复习|考试|考核|\b(?:exam|final|midterm|syllabus)\b/i.test(row.text) ? mentions : undefined;
      if (hits) {
        hits.push(row);
        if (hits.length > 8) hits.splice(4, 1);
      }
      yield row;
    }
  }
  let stems = catalogForSource(source, read(chunks));
  if (html) {
    // Legacy HTML pasted as text can open a hidden subtree many chunks
    // before it closes. Parse the document once, never isolated HTML slices.
    const raw = withoutReferences(original());
    const plain = visibleText(raw);
    const headings = plain.split('\n').filter(line => /^#{1,3}\s/.test(line));
    source = { ...source, meta: { ...source.meta, skeletonSummary: headings.join('\n').slice(0, 4500) || plain.slice(0, 2000) } };
    declarations.length = mentions.length = 0;
    opening = '';
    stems = htmlLocations(catalogForSource(source, read(buildChunksForSource(plain))), raw, plain);
  }
  const reviewExcerpt = [...declarations, ...mentions].slice(0, 8).sort((a, b) => a.chunkIndex - b.chunkIndex)
    .map(row => (row.pageNum ? '<!-- page:' + row.pageNum + ' -->\n' : '') + row.text).join('\n');
  return {
    ...source,
    content: undefined,
    reviewExcerpt: reviewExcerpt || undefined,
    [reviewCatalog]: { stems, opening },
  };
}

export type ReviewInventory = ReturnType<typeof reviewInventory>;
export function reviewInventory(input: ReviewRequest) {
  const t = (zh: string, en: string) => studyText(input, zh, en);
  const docs = input.sources ?? [];
  const intent = reviewIntent(input);
  const instructions = [input.focusDirective, input.goal, input.title].filter(Boolean).join(' ');
  const selection = readerSelection(docs, instructions);
  const permitted = (n: number) => !selection.omitted.has(n)
    && (!selection.only || !selection.requested.size || selection.requested.has(n));
  const named = new Set([...namedSourceNumbers(docs, instructions)].filter(permitted));
  const parts = new Map<number, string[]>();
  for (const [i, mention] of selection.mentions.entries()) {
    if (!permitted(mention.n)) continue;
    const part = selection.text.slice(mention.end, selection.mentions[i + 1]?.start);
    parts.set(mention.n, [...(parts.get(mention.n) ?? []), part]);
  }
  const common = questionRequest(selection.text);
  const requests = docs.map((_, i) => {
    const local = parts.get(i + 1);
    if (local && selection.mentions.length > 1) return questionRequest(local.join('\n'));
    if (local || (!parts.size && (!named.size || named.has(i + 1)))) return common;
  });
  const priority = (i: number) =>
    Number(!docs[i]?.provenance || docs[i]?.provenance === 'user') * 2 + Number(named.has(i + 1));
  const hashes = docs.map((s) =>
    s.content ? createHash('sha256').update(s.content).digest('hex') : undefined,
  );
  const originals = new Map<string, number>();
  hashes.forEach((hash, i) => {
    if (!hash || !permitted(i + 1)) return;
    const previous = originals.get(hash);
    if (!previous || priority(i) > priority(previous - 1)) originals.set(hash, i + 1);
  });
  const entries = docs.map((source, index) => {
    const n = index + 1;
    const catalog = source[reviewCatalog];
    const raw = withoutReferences(source.content ?? source.reviewExcerpt ?? '');
    const body = visibleText(raw);
    const owner = hashes[index] && originals.get(hashes[index]!);
    const alias = owner && owner !== n ? owner : undefined;
    const role = materialRole(source.title);
    const user = !source.provenance || source.provenance === 'user';
    const slides = documentFormat(source) === 'pptx' || classes.test(source.title);
    const firstLine = body.replace(/<!--\s*page:\d+\s*-->/g, '').trim().split('\n')[0]?.slice(0,120) ?? '';
    const stages = examStages(source.title);
    if (!stages.length && /考纲|复习|范围|考点|topics?|scope|coverage|exam|midterm/i.test(firstLine))
      stages.push(...examStages(firstLine));
    if (!stages.length) {
      const titleLine = (source.meta?.skeletonSummary ?? body).slice(0,520).split('\n').find(line =>
        /(?:期中|期末|mid[\s_-]*term|exam\s*\d|final)[\s\d_-]*(?:复习|范围|review|scope|topics|study guide|exam)/i.test(line));
      if (titleLine) stages.push(...examStages(titleLine));
    }
    const listTitle = stageList.test(source.title) || (stages.length && /^#*\s*topics? (?:for|on)\b/i.test(firstLine));
    const scopeBody = listTitle && !scopeMarker.test(firstLine)
      ? 'Exam topics:\n' + (examStages(firstLine).length ? body.slice(body.indexOf(firstLine) + firstLine.length) : body) : body;
    const scope = scopePoints(scopeBody, role === '范围', slides && (role === '范围' || scopeMarker.test(scopeBody) || noMarker.test(scopeBody)));
    const declared = role === '范围' || scope.found;
    const stageOnly = stages.length > 0 && (intent.across || intent.relative || (!named.has(n) &&
      (intent.stages.length ? !stages.some(s => stageMatches(s, intent.stages)) : docs.length > 1)));
    const isScope = user && declared && !stageOnly && permitted(n);
    const stems = !permitted(n) ? [] : catalog?.stems ?? (source.content === undefined ? []
      : htmlLocations(catalogForSource(source, buildChunksForSource(body)), raw, body));
    const request = requests[index];
    const questions = stems.map((q, i) => ({ code: 'S' + n + 'Q' + (i + 1), ...q }))
      .filter(q => !request?.omitted(q));
    const skeleton = body !== raw && !source.reviewExcerpt ? body.split('\n').filter(l => /^#+\s/.test(l)).join('\n') || body.slice(0,2000)
      : visibleText(source.meta?.skeletonSummary ?? '');
    // Large documents expose only scope hits in reviewExcerpt. The outline
    // can identify a lecture, but must not contribute additional scope items.
    if (isScope && slides && source.reviewExcerpt && skeleton && !scope.teaching.length) {
      scope.teaching = scopePoints(skeleton.replace(/^p\.\d+ +/gm, ''), false, true).teaching;
    }
    // The catalog is the only source of numbered rows. Cached headings
    // may repeat a continuation, an answer, or a line no longer indexed.
    const overview = stems.length && !(slides || body !== raw || stages.length > 0)
      ? '' : skeleton || (!stems.length ? body.slice(0, 2000) : '');
    const summary = alias
      ? t('S' + n + ' 与 S' + alias + ' 内容相同，合并取材。', 'S' + n + ' duplicates S' + alias + '. Use it only once.')
      : solutionSheet(source.title) ? '' : overview.split('\n').filter(line => {
        const value = line.replace(/^p\.\d+\s+/, '');
        return !question.test(value) && !answerMarker.test(value);
      }).join('\n');
    return {
      n,
      alias,
      stages,
      stageOnly,
      permitted: permitted(n),
      user,
      named: named.has(n),
      role,
      scope,
      isScope,
      questions,
      body: catalog || body !== raw ? catalogBody(questions, catalog?.opening ?? body, body) : body,
      digest: {
        ...source,
        content: undefined,
        meta: {
          ...source.meta,
          skeletonSummary: summary || source.title + '\n',
          hasExercises: questions.length > 0 || source.meta?.hasExercises,
        },
      },
    };
  });
  const explicit = entries.filter((e) => e.named && e.isScope && (e.scope.found || e.scope.included.length));
  const declared = entries.filter((e) => e.isScope && !e.alias);
  const latest = declared.filter((e) =>
    /(?:最新|更正|修订后|更新版|以此为准|revised|updated)/i.test(e.digest.title),
  );
  // A named or updated lecture with just an exclusion cannot supersede
  // a separate syllabus. Keep the named exclusion alongside the current scope.
  const setsScope = (e: (typeof entries)[number]) => !e.scope.teaching.length || e.scope.included.length > 0;
  const scopeDocs = explicit.some(setsScope)
    ? explicit
    : latest.some(setsScope)
      ? [...new Set([...latest, ...explicit])]
      : declared;
  const directions = [input.focusDirective, input.goal, input.title]
    .filter((s): s is string => !!s)
    .map((text) => ({ text, ...scopePoints(text.replace(/(?:^|[，,。；;：:\n])\s*(?=(?:只考|仅考|考试范围|考核范围|exam scope|test topics))/gi, '\n')) }));
  const limited = directions.find(
    (d) =>
      /(?:只考|仅考|考试范围[：:为]|考核范围[：:为]|(?:exam|test) (?:scope|topics?)\s*:)/i.test(d.text) &&
      d.included.length &&
      !d.included.every((v) => /^(?:以|按|参照|参考|见|跟随)?\s*S\d+/i.test(v)),
  );
  const listed = scopeDocs.flatMap((e) => e.scope.included.map((label) => ({ label, ref: 'S' + e.n })));
  const positive = limited ? limited.included.map((label) => ({ label, ref: '读者' })) : listed;
  const userExcluded = directions.flatMap((d) => d.excluded.map((label) => ({ label, ref: '读者' })));
  const docExcluded = scopeDocs.flatMap((e) => e.scope.excluded.map((label) => ({ label, ref: 'S' + e.n })));
  const excluded = [
    ...userExcluded,
    ...docExcluded.filter((x) => !limited?.included.some((t) => normalized(t) === normalized(x.label))),
  ];
  const negatives = new Set(excluded.map((t) => normalized(t.label)));
  const uniquePoints = new Map(positive.map((t) => [normalized(t.label), t]));
  const conflicts = [...uniquePoints.values()]
    .filter(
      (t) =>
        t.ref !== '读者' &&
        negatives.has(normalized(t.label)) &&
        !userExcluded.some((e) => normalized(e.label) === normalized(t.label)),
    )
    .map((t) => t.label);
  const required = [...uniquePoints.values()]
    .filter((t) => !negatives.has(normalized(t.label)))
    .map((t, i) => ({ ...t, id: 'K' + (i + 1) }));
  const sheets = entries.filter(e => e.permitted && !e.alias && e.questions.length)
    .sort((a, b) => Number(b.named) - Number(a.named) || Number(b.user) - Number(a.user)
      || Number(solutionSheet(a.digest.title)) - Number(solutionSheet(b.digest.title)));
  // References and search phrases stay in their source language. Localize
  // only the annotations shown to the planner.
  const reference = (ref: string) => ref === '读者' ? t('读者', 'Reader') : ref;
  const notes = [
    ...(intent.across ? [t('本次跨阶段复习。各阶段的范围与不考项都仅对该阶段生效，不得据此遗漏其他阶段。', 'This review spans periods. Apply local scope and exclusions only within their period.')] : []),
    ...required.map((item) => item.id + ' · ' + reference(item.ref) + ' · ' + item.label),
    ...excluded.map((item) => t('排除 · ', 'Excluded · ') + reference(item.ref) + ' · ' + item.label),
    ...conflicts.map((item) => t('范围冲突，暂不列入必讲：', 'Conflicting scope, omit for now — ') + item),
    ...entries.filter((e) => e.named).map((e) => t('读者点名 S', 'Requested source S') + e.n + ' · ' + e.digest.title),
    ...entries.filter(e => e.permitted && e.stageOnly && e.user && !e.alias).map(e =>
      t('仅限相应阶段，不能限定全书 ', 'Stage-specific, not a course-wide limit ') + 'S' + e.n + ' · ' + e.digest.title),
    ...scopeDocs.filter(e => !e.questions.length).map((e) => t('范围原文 S', 'Original scope S') + e.n + t('：', ' — ') + e.body.slice(0, 2200)),
  ].join('\n').slice(0, 14000);
  // Reserve question space even when every document has long stage notes.
  // The corpus builder still allocates a heading to every source first.
  const normal = outlineBudget(docs.length);
  const room = Math.min(48_000, normal + 14_000) - notes.length - 4;
  const reserve = Math.min(12_000, sheets.reduce((n, e) => n + e.questions.length * 200, 0));
  const digest = buildOutlineCorpusDigest(
    entries.map(e => e.permitted ? e.digest : { title: t('不在读者选定范围', 'Outside the requested sources') }),
    { focusDirective: input.focusDirective, title: input.title, goal: input.goal,
      explanationLanguage: input.explanationLanguage, totalBudgetChars: Math.min(normal, room - reserve) },
  );
  const questions = questionDigest(sheets.map(e => ({
    named: e.named,
    questions: e.questions,
    requested: requests[e.n - 1]?.requested ?? (() => false),
  })), room - digest.length);
  return {
    ...(input.explanationLanguage ? { explanationLanguage: input.explanationLanguage } : {}),
    entries,
    intent,
    selection,
    limited: !!limited,
    scopeDocs,
    required,
    excluded,
    conflicts,
    digest: [notes, questions, digest].filter(Boolean).join('\n\n'),
  };
}
