import type { ExternalSourceChunkHit as Hit } from './source-context.js';
import { activeLearning, answerMarker, caseAnswer, normalized } from './review-materials.js';

const independent =
  /^[ \t#>*•-]*(?:(?:question|exercise|problem|example|q|例题?|习题|题目)\s*#?\s*\d+|第\s*\d+\s*题|(?:chapter|unit)\s+\d+|第.{1,5}章)/im;
const variant =
  /(?:^|[：:–—-])[ \t#>*•-]*(?:case|情形|情境|情况|场景|方案|案例)[ \t]*#?[ \t]*(\d+|[一二三四五六七八九十])/im;
const asks =
  /[?？]|\b(?:calculate|compute|determine|decide|find|evaluate|compare|explain)\b|(?:请|试)(?:求|计算|判断|比较|分析)/i;
const change =
  /\b(?:instead|same|still|now (?:suppose|assume|consider)|this time|what if|as before)\b|仍然|保持不变|改为|改成|其余条件|换成|此时/i;
const setup = /\b(?:example|case study|suppose|assume|given|imagine|you (?:are|have))\b|案例|情境|假设|已知|给定/i;
const condition =
  /(?:^|\n)[ \t#>*•-]*\(?[a-z][.)：:]|[$£€¥￥]\s*\d|\d\s*(?:元|万|%|美元)|\b(?:if|assume|given|suppose)\b|已知|条件|假定/i;
const step = /[=⇒→]|\b(?:therefore|hence|because|thus|derivation|solution|step \d+)\b|因此|所以|推导|解得|由此/i;

function describe(hit: Hit) {
  const text = hit.text;
  const number = variant.exec(text)?.[1];
  const answer = answerMarker.test(text) || caseAnswer.test(text);
  const prompt = !answer && asks.test(text);
  // The stored heading can be inherited from a different page. Only a
  // printed, non-generic heading can establish a shared scenario.
  const first = text.split('\n', 1)[0]!.trim();
  const title =
    first.startsWith('#') || (text.includes('\n') && !/[.。?？!]$/.test(first))
      ? normalized(first)
          .replace(/^#+\s*/, '')
          .split(variant, 1)[0]!
          .replace(/^(?:(?:worked )?examples?|case stud(?:y|ies)|案例|例题|情境)\s*[:：-]?\s*/, '')
          .replace(/\s*(?:\(?(?:cont['’]?d|continued|续)\)?|[:：-]\s*)$/, '')
          .trim()
      : '';
  const words = new Set(
    normalized(text)
      .match(/[a-z]{4,}|[\u3400-\u9fff]{2}/g)
      ?.filter(
        w =>
          !/^(?:cases?|worked|examples?|answers?|what|would|should|could|have|that|this|from|with|your|suppose|given|assume|calculate|determine|questions?|案例|假设|条件|已知)$/.test(
            w,
          ),
      ),
  );
  return {
    hit,
    number,
    words,
    answer,
    prompt,
    title: /[?？=$]|^(?:answers?|solutions?|cases?|questions?|答案|解析)$/i.test(title) ? '' : title,
    condition: condition.test(text),
    step: step.test(text),
    setup: setup.test(text),
  };
}

type Slide = ReturnType<typeof describe>;

function joins(group: Slide[], pages: Slide[], index: number) {
  const next = pages[index]!;
  const last = group.at(-1)!;
  if (last.hit.pageNum === next.hit.pageNum && !next.number) return true;
  const prior = [...group].reverse().find(s => s.number);
  const common = next.title && group.some(s => s.title === next.title);
  const related = (s: Slide) => [...s.words].filter(word => group.some(p => p.words.has(word))).length >= 2;
  if (next.number && prior) {
    // Consecutive numbers alone are common in banks of independent cases.
    if (next.number === prior.number) return common || !next.title || !prior.title;
    if (next.answer) return false;
    const ordinal = (s: string) => Number(s) || '零一二三四五六七八九十'.indexOf(s);
    if (ordinal(next.number) !== ordinal(prior.number!) + 1) return false;
    if (common || change.test(next.hit.text)) return true;
    // A bare "Case 2" can precede the repeated givens by a page or two.
    for (let i = index; i < Math.min(index + 4, pages.length); i++) {
      const part = pages[i]!;
      if (part.answer || (i > index && part.number)) break;
      if (related(part)) return true;
      if (part.prompt) break;
    }
    return false;
  }
  if (common) return true;
  if (next.number)
    return (
      !last.answer &&
      !last.prompt &&
      group.some(s => s.setup) &&
      (!next.title || !last.title || change.test(next.hit.text))
    );
  if (next.title && group.some(s => s.title) && !next.step && !related(next)) return false;
  if (next.answer) return !last.answer && !!prior;
  if (last.answer && !change.test(next.hit.text)) return false;
  if (next.prompt && next.setup && !change.test(next.hit.text) && !related(next) && group.some(s => s.prompt))
    return false;
  if (!prior)
    return (
      group.some(s => s.setup) && !last.prompt && (next.setup || next.condition || next.prompt || related(next))
    );
  return next.prompt || next.condition || next.step || change.test(next.hit.text) || related(next);
}

// Search can land in the middle of a derivation. Reconstruct the local
// sequence in reading order before deciding which neighbours belong to it.
export function caseSpan(seed: Hit, neighbor: (hit: Hit, offset: number) => Hit | undefined, excluded: string[]) {
  const boundary = (hit: Hit) =>
    independent.test(hit.text.replace(answerMarker, '')) ||
    activeLearning(hit.text) ||
    excluded.some(term => normalized(hit.text).includes(term) || normalized(hit.heading ?? '').includes(term));
  if (boundary(seed)) return [];
  const window = [seed];
  for (const direction of [-1, 1]) {
    let previous = seed;
    for (let i = 0; i < 24; i++) {
      const hit = neighbor(previous, direction);
      if (
        !hit?.pageNum ||
        hit.sourceId !== seed.sourceId ||
        hit.chunkIndex !== previous.chunkIndex + direction ||
        ![0, 1].includes((hit.pageNum - previous.pageNum!) * direction) ||
        boundary(hit)
      )
        break;
      if (direction < 0) window.unshift(hit);
      else window.push(hit);
      previous = hit;
    }
  }
  // Some decks lay out a single scenario, chart and follow-up prompts
  // under one heading without numbered cases.
  const center = window.indexOf(seed);
  let start = center;
  while (start > 0 && !/^#{1,6}\s/.test(window[start]!.text)) start--;
  if (/^#{1,6}\s+(?:(?:an? |worked )?example\b|case study\b|例题|案例|情境)/i.test(window[start]!.text)) {
    const run: Slide[] = [];
    for (const hit of window.slice(start, start + 12)) {
      if (run.length && /^(?:#{1,6}\s|\s*(?:a general lesson|summary|takeaways?|总结|小结|结论)\b)/i.test(hit.text))
        break;
      run.push(describe(hit));
    }
    if (
      run.some(s => s.hit === seed) &&
      !run.some(s => s.number) &&
      run.some(s => s.prompt) &&
      (run.some(s => s.condition || s.hit.text.includes('【图表文字')) || run.filter(s => s.prompt).length > 1)
    )
      return run;
  }
  if (!window.some(hit => variant.test(hit.text))) return [];
  const group: Slide[] = [];
  const pages = window.map(describe);
  for (const [i, slide] of pages.entries()) {
    if (group.length && !joins(group, pages, i)) {
      if (group.some(s => s.hit === seed)) break;
      group.length = 0;
    }
    group.push(slide);
  }
  return group.some(s => s.number) && group.some(s => s.prompt) ? group : [];
}
