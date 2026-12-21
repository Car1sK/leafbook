import { createHash } from 'node:crypto';
import type { BookSource } from '../types.js';
import { buildOutlineCorpusDigest, outlineBudget } from './source-skeleton.js';
import { buildChunksForSource } from './source-chunks.js';
import { withoutReferences } from './source-text.js';

export type ReviewSource = Pick<BookSource, 'title'> &
  Partial<BookSource> & {
    /** Selected text from the indexed draft, never part of a published book. */
    reviewExcerpt?: string;
  };

export interface ReviewRequest {
  title: string;
  goal?: string;
  background?: string;
  focusDirective?: string;
  sources?: ReviewSource[];
}

type Role = '范围' | '题目' | '讲义' | '参考';
const scopeTitle =
  /考纲|考(?:试|核)(?:说明|复习|重点|范围|大纲)|复习(?:提纲|范围|重点)|命题范围|考试要求|考点(?:清单|汇总)|\b(?:exam|test|midterm|final)[ _-]*(?:scope|coverage|topics|guide|review)\b/i;
const exercises =
  /作业|试题|习题|真题|样卷|仿真卷|模拟卷|题集|试卷|例题|练习|评分标准|答案解析|(?:^|[^a-z])(?:hw|homework|exercise|quiz|problem[ _-]*set|worksheet|past[ _-]*paper|practice|mock|rubric|assignment|solutions?)(?![a-z])/i;
const classes = /课件|讲义|课堂|讲课|笔记|第.{1,5}讲|lecture|slides?|seminar|tutorial|discussion|recitation/i;
const scopeMarker =
  /考试范围|考试重点|考核范围|复习范围|命题范围|必考(?:内容|考点)?|(?:主要|只|仅)考(?:查)?|考点(?:清单|如下|包括)?\s*[:：]|(?:exam|test|midterm|final)\s+(?:scope|topics?|coverage|covers?|includes?)|topics?\s+(?:on|for)\s+(?:the\s+)?(?:exam|test|midterm|final)/i;
const noMarker =
  /不讲|略过|不(?:在考试范围|考(?:查|察|核)?|要求|包含|包括|列入)|排除(?:项)?|无需掌握|非考点|不是考点|not\s+(?:be\s+)?(?:covered|included|examined|tested|on the exam|required)|out of scope|exclud(?:ed?|es|ing)|will not cover|does not include/i;
const logistics =
  /^(?:考试时间|考试地点|考试形式|考试时长|考场|注意事项|联系方式|开卷|闭卷|exam (?:date|time|format)|duration|location|instructor|date|room|office hours)\b|^(?:考试时间|考试地点|考试形式|考试时长|考场|注意事项|总分|满分|分值)/i;
const question =
  /^(?:#+\s*)?(?:(?:problem|question|exercise|example|case|q)\s*[\d一二三四五六七八九十]+(?:[.:-]|\b)|(?:第\s*)?[\d一二三四五六七八九十]+\s*题|(?:例题?|习题|题目)\s*\d+)/i;

// Slide decks often give an unnumbered situation followed by a few questions.
// A rhetorical heading and a numbered list of instructions are not a problem.
export const answerMarker = /^[ \t>#*•-]*(?:参考答案|答案|解析|解答|answers?|solutions?)\s*(?:[：:]|$)/im;

export function isSolutionBook(opening: string) {
  const heading = opening.search(/^[ \t]*#{0,4}[ \t]*(?:worked solutions|answer key|参考答案|试题解析)[ \t]*$/im);
  if (heading < 0) return false;
  const before = opening.slice(0, heading);
  return !/[?？]/.test(before) && !before.split('\n').some(line => question.test(line.trim()));
}

export function answerLead(text: string) {
  return normalized(text.split(answerMarker, 1)[0]!.replace(/^\s*(?:[-•]|[a-z][.)])\s*/i, ''));
}

function isCaseQuestion(prompt: string) {
  return /[?？]|(?:请|试)(?:求|判断|分析|说明|计算)|\b(?:calculate|determine|compute|decide whether)\b/i.test(prompt) &&
    /(?:案例|例题|情境|假设|已知|某(?:公司|人|企业|实验|学校|工厂)|给定)|\b(?:example|case study|suppose|assume|given|imagine|you (?:are|have|learn)|a firm)\b/i.test(prompt);
}

// The same question can be followed by several answer slides, each repeating
// a subquestion. An independent case with an answer on the same page still counts.
export function caseQuestions<T extends { text: string; chunkIndex: number; sourceId?: string }>(chunks: T[]) {
  const previous = new Map<string, string>();
  const cases = new Set<T>();
  for (const chunk of [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex)) {
    const id = chunk.sourceId ?? '';
    const prompt = answerLead(chunk.text);
    if (!prompt || (answerMarker.test(chunk.text) && previous.get(id)?.includes(prompt))) continue;
    previous.set(id, prompt);
    if (isCaseQuestion(prompt)) cases.add(chunk);
  }
  return cases;
}

export function materialRole(title: string): Role {
  return scopeTitle.test(title) ? '范围' : exercises.test(title) ? '题目' : classes.test(title) ? '讲义' : '参考';
}

export function normalized(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function reviewMethodKey(value: string) {
  return normalized(value)
    .replace(/^[\d一二三四五六七八九十]+[.、)]\s*/, '')
    .replace(/[*\x60#\s【】[\]]/g, '');
}

export function namedSourceNumbers(docs: ReviewSource[], text: string, questionOnly = false) {
  const line = normalized(text);
  const refs = new Set(
    Array.from(text.normalize('NFKC').matchAll(/(?<![a-zA-Z0-9])S([1-9]\d*)(?![a-zA-Z0-9])/g), m => Number(m[1])),
  );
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

function cleanPoint(line: string) {
  return line
    .replace(/^[#>*·•▪●\s:：、\-]+/, '')
    .replace(/^(?:[（(]?\d{1,3}[）).、:：]|[一二三四五六七八九十]+[、.])\s*/, '')
    .replace(/^(?:包括|包含|如下|是|为|仅限|about)\s*[:：]?\s*/i, '')
    .replace(/[。，.,:：；;！!]+$/, '')
    .trim();
}

/** Only take a list from an actual scope signal. A chapter heading alone is not a requirement. */
export function scopePoints(raw: string, scopeFile = false) {
  const included: string[] = [],
    excluded: string[] = [];
  let mode: 'on' | 'off' | undefined = scopeFile ? 'on' : undefined;
  let found = false;
  const text = raw
    .replace(/<!--\s*page:\d+\s*-->/g, '\n')
    .replace(/\*\*/g, '')
    .replace(/(?:^|[\s,，；;。])(?=\d{1,3}[.、)）]\s*(?!\d))/gm, '\n')
    .replace(/([，,。;；])\s*(?=不考|排除|必考|考查|只考|考试范围|[Ee]xclud|[Nn]ot (?:tested|included))/g, '\n');
  // Isolate each clause before determining the sign. In particular, "A, B, C
  // is excluded" must not turn A and B into exclusions.
  const lines = text
    .split(/[\r\n；;]+/)
    .flatMap(line =>
      noMarker.test(line) && (scopeMarker.test(line) || /[，,]/.test(line))
        ? line.split(/(?:，|,(?!\d)|。|、(?=[^、，,]*不考)|\s+but\s+)/i)
        : [line],
    );
  for (const rawLine of lines) {
    let line = cleanPoint(rawLine);
    if (!line) continue;
    line = line.replace(/^(?:但(?:是)?|而|不过|其中|except that |but )\s*/i, '');
    const negative = noMarker.exec(line);
    const positive = scopeMarker.exec(line);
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
    const points = line
      .split(/、|，|,\s+(?=[\p{L}])/u)
      .map(cleanPoint)
      .filter(
        s => s && s.length <= 100 && !logistics.test(s) && !/^(?:及|和|与|and|or|etc|等|仅|其余|其他)$/i.test(s),
      );
    (negative || mode === 'off' ? excluded : included).push(...points);
  }
  return { included: [...new Set(included)], excluded: [...new Set(excluded)], found };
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

function stems(text: string, n: number, full: boolean, slides: boolean) {
  const lines = text.split(/\r?\n/);
  const items: {
    code: string;
    label: string;
    position: string;
    excerpt: string;
    pageNum?: number;
    lineStart?: number;
  }[] = [];
  const cases = new Map<number, string>();
  if (slides && full) {
    for (const chunk of caseQuestions(buildChunksForSource(text))) {
      if (!chunk.pageNum || !chunk.lineStart) continue;
      if (!chunk.text.split('\n').some(line => question.test(line.trim()))) cases.set(chunk.lineStart, chunk.text.split(answerMarker, 1)[0]!);
    }
  }
  let page: number | undefined;
  for (const [i, raw] of lines.entries()) {
    const marker = raw.match(/<!--\s*page:(\d+)\s*-->/);
    if (marker) {
      page = Number(marker[1]);
      continue;
    }
    const prefix = /^p\.(\d+)\s+/.exec(raw);
    if (!full && prefix) page = Number(prefix[1]);
    const line = raw
      .replace(/^p\.\d+\s+/, '')
      .replace(/^#+\s*/, '')
      .trim();
    const scenario = cases.get(i + 1);
    const label = scenario ? line.slice(0, 72).trim() : question.exec(line)?.[0]?.trim().replace(/[.:-]$/, '');
    if (!label) continue;
    const next = lines[i + 1]?.trim() ?? '';
    const extra = next && !question.test(next) && !next.startsWith('<!--') ? ' ' + next : '';
    items.push({
      code: 'S' + n + 'Q' + (items.length + 1),
      label,
      position: page ? 'p.' + page : '',
      excerpt: scenario ? scenario.replace(/\s+/g, ' ').slice(0, 320) : (line + extra).slice(0, 180),
      ...(page ? { pageNum: page } : {}),
      ...(full ? { lineStart: i + 1 } : {}),
    });
  }
  return items;
}

export type ReviewInventory = ReturnType<typeof reviewInventory>;
export function reviewInventory(input: ReviewRequest) {
  const docs = input.sources ?? [];
  const named = namedSourceNumbers(docs, [input.title, input.goal, input.focusDirective].filter(Boolean).join(' '));
  const priority = (i: number) =>
    Number(!docs[i]?.provenance || docs[i]?.provenance === 'user') * 2 + Number(named.has(i + 1));
  const hashes = docs.map(s => (s.content ? createHash('sha256').update(s.content).digest('hex') : undefined));
  const originals = new Map<string, number>();
  hashes.forEach((hash, i) => {
    if (!hash) return;
    const previous = originals.get(hash);
    if (!previous || priority(i) > priority(previous - 1)) originals.set(hash, i + 1);
  });
  const entries = docs.map((source, index) => {
    const n = index + 1;
    const body = withoutReferences(source.content ?? source.reviewExcerpt ?? source.meta?.skeletonSummary ?? '');
    const owner = hashes[index] && originals.get(hashes[index]!);
    const alias = owner && owner !== n ? owner : undefined;
    const role = materialRole(source.title);
    const user = !source.provenance || source.provenance === 'user';
    const scope = scopePoints(body, role === '范围');
    const isScope =
      user &&
      (role === '范围' ||
        scopeMarker.test(body) ||
        /不考|不会考|不计入考试|(?:excluded|not included|not on) (?:in |from )?(?:the )?(?:exam|test)/i.test(body));
    const slides = source.meta?.docFormat === 'pptx' || role === '讲义';
    const questions =
      slides || role === '题目' || isScope || named.has(n) || source.meta?.hasExercises
        ? stems(
            source.reviewExcerpt ? body + '\n' + (source.meta?.skeletonSummary ?? '') : body,
            n,
            source.content !== undefined,
            slides,
          )
        : [];
    const skeleton = source.meta?.skeletonSummary ?? '';
    const summary = alias
      ? 'S' + n + ' 与 S' + alias + ' 内容相同，合并取材。'
      : questions.length
        ? [...questions.map(q => [q.code, q.position, q.excerpt].filter(Boolean).join(' ')), ...(slides && skeleton ? [skeleton] : [])].join('\n')
        : skeleton || body.slice(0, 2000);
    return {
      n,
      alias,
      user,
      named: named.has(n),
      role,
      scope,
      isScope,
      questions,
      body,
      digest: {
        ...source,
        content: undefined,
        meta: {
          ...source.meta,
          skeletonSummary: summary,
          hasExercises: questions.length > 0 || source.meta?.hasExercises,
        },
      },
    };
  });
  const explicit = entries.filter(e => e.named && e.isScope && (e.scope.found || e.scope.included.length));
  const declared = entries.filter(e => e.isScope && !e.alias);
  const latest = declared.filter(e => /(?:最新|更正|修订后|更新版|以此为准|revised|updated)/i.test(e.digest.title));
  const scopeDocs = explicit.length ? explicit : latest.length ? latest : declared;
  const directions = [input.focusDirective, input.goal, input.title]
    .filter((s): s is string => !!s)
    .map(text => ({ text, ...scopePoints(text) }));
  const limited = directions.find(
    d =>
      /(?:只考|仅考|考试范围[：:为]|考核范围[：:为]|(?:exam|test) (?:scope|topics?)\s*:)/i.test(d.text) &&
      d.included.length &&
      !d.included.every(v => /^(?:以|按|参照|参考|见|跟随)?\s*S\d+/i.test(v)),
  );
  const listed = scopeDocs.flatMap(e => e.scope.included.map(label => ({ label, ref: 'S' + e.n })));
  const positive = limited ? limited.included.map(label => ({ label, ref: '读者' })) : listed;
  const userExcluded = directions.flatMap(d => d.excluded.map(label => ({ label, ref: '读者' })));
  const docExcluded = scopeDocs.flatMap(e => e.scope.excluded.map(label => ({ label, ref: 'S' + e.n })));
  const excluded = [
    ...userExcluded,
    ...docExcluded.filter(x => !limited?.included.some(t => normalized(t) === normalized(x.label))),
  ];
  const negatives = new Set(excluded.map(t => normalized(t.label)));
  const uniquePoints = new Map(positive.map(t => [normalized(t.label), t]));
  const conflicts = [...uniquePoints.values()]
    .filter(
      t =>
        t.ref !== '读者' &&
        negatives.has(normalized(t.label)) &&
        !userExcluded.some(e => normalized(e.label) === normalized(t.label)),
    )
    .map(t => t.label);
  const required = [...uniquePoints.values()]
    .filter(t => !negatives.has(normalized(t.label)))
    .map((t, i) => ({ ...t, id: 'K' + (i + 1) }));
  const digest = buildOutlineCorpusDigest(
    entries.map(e => e.digest),
    { totalBudgetChars: outlineBudget(docs.length) },
  );
  const missedStems = entries
    .filter(e => e.user && e.named && !e.alias)
    .flatMap(e =>
      e.questions
        .filter(q => !digest.includes(q.excerpt))
        .map(q => [q.code, q.position, q.excerpt].filter(Boolean).join(' ')),
    );
  const notes = [
    ...required.map(t => t.id + ' · ' + t.ref + ' · ' + t.label),
    ...excluded.map(t => '排除 · ' + t.ref + ' · ' + t.label),
    ...conflicts.map(t => '范围冲突，暂不列入必讲：' + t),
    ...missedStems,
    ...scopeDocs.map(e => '范围原文 S' + e.n + '：' + e.body.slice(0, 2200)),
    ...entries.filter(e => e.named).map(e => '读者点名 S' + e.n + ' · ' + e.digest.title),
  ];
  return {
    entries,
    scopeDocs,
    required,
    excluded,
    conflicts,
    digest: [notes.join('\n').slice(0, 14000), digest].filter(Boolean).join('\n\n'),
  };
}
