import type { BookSource } from '../types.js';
import { readerReferenceText } from './review-materials.js';

const digits = '零一二三四五六七八九';
function chineseOrdinal(word: string) {
  const [a, b] = word.split('十');
  if (b === undefined) return digits.indexOf(word);
  return (a ? digits.indexOf(a) : 1) * 10 + (b ? digits.indexOf(b) : 0);
}

export function numericQuestions(text: string) {
  return text.replace(/第\s*([一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])\s*(?=题|页|小?问|道)/g,
    (_, n: string) => '第' + chineseOrdinal(n));
}

// Padded digits preserve offsets into original lines when an ordinal
// changes from three printed characters to two decimal digits.
export function printedOrdinals(text: string) {
  return text.replace(/(?<=第)([一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])(?=题)/g,
    word => String(chineseOrdinal(word)).padStart(word.length,'0'));
}

export function subquestion(raw:string) {
  const text = numericQuestions(raw.normalize('NFKC')).toLowerCase();
  const named = /(?:第\s*([1-9]\d?)|(?<![a-z0-9])([a-z])|\(\s*([a-z]|[1-9]\d?)\s*\))\s*小?问(?!题)|\bpart\s+([a-z]|[1-9]\d?)\b/.exec(text);
  if (named) return named.slice(1).find(Boolean);
  const ordinal = /\b(first|second|third)\s+part\b/.exec(text);
  if (ordinal) return String(['first', 'second', 'third'].indexOf(ordinal[1]!) + 1);
  // Whitespace alone cannot distinguish "f (x)" or "equation (2)"
  // from a part. Require a question address or a conversational prefix.
  const bracket = /(?:^|那|还有|第|题|问|,|讲解?|解释|只看|\b(?:explain|part|what about)|\b(?:problem|question|exercise|q)\.?\s*#?\s*\d+)\s*\(\s*([a-z]|[1-9]\d?)\s*\)(?!\d|\s*[=+*/^<>≥≤×÷−(-])/.exec(text);
  return bracket?.[1];
}

function canonical(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/(?<!\d)(\d{4})\s*年?\s*(?=[春秋夏冬期模考])/g,'$1')
    .replace(/(期末|期中|模拟|考)试卷/g,'$1卷').replace(/[ _]+|(?<!\d)-|-(?!\d)/g,' ');
}

// Bind each title to its own text span before interpreting any question numbers.
// Never search inside chapter summaries or generated answers for source commands.
export function bindPaperTitles(sources: BookSource[], raw: string) {
  const aliases = new Map<string,number[]>();
  const years = new Map<string,number[]>();
  sources.forEach((s,i) => {
    if (s.kind === 'local-file') return;
    const name = canonical(s.title.replace(/\.(?:pdf|pptx?|docx?|epub|txt|md|xlsx|csv|tsv|png|jpe?g)$/i,'')).trim();
    if (name.length < 3 || !/\p{L}/u.test(name) || /^s\d+$/i.test(name)) return;
    aliases.set(name,[...(aliases.get(name) ?? []),i+1]);
    const year = name.match(/(?:19|20)\d\d/)?.[0];
    if (year && !/(?:参考答案|答案|解答|solutions?|answer key)$/i.test(name) && /卷|期末|期中|考试|练习|作业|quiz|exam|paper|test|homework/i.test(name))
      years.set(year, [...(years.get(year) ?? []),i+1]);
  });
  const text = canonical(readerReferenceText(raw).replace(/去年|今年|前年/g, word =>
    String(new Date().getFullYear() - (word==='今年' ? 0 : word==='去年' ? 1 : 2)) + '年'));
  // Treat an isolated year as an address only beside an actual request.
  // Values inside a calculation are not source selectors.
  const yearNames = /(?<![a-z\d])((?:19|20)\d\d)(?=\s*年?\s*的?\s*(?:第|question|problem|q\d|期末|期中|模拟|[春秋夏冬]季|试卷|卷|真题|考题))/gi;
  for (const m of text.matchAll(yearNames)) {
    const id = m[1]!;
    if (years.has(id)) aliases.set(id,years.get(id)!);
    else if (years.size && ![...aliases.keys()].some(name=>name.includes(id) && text.includes(name)))
      return {missing:id};
  }
  const hits: {start:number;end:number;ids:number[]}[] = [];
  for (const [name,ids] of aliases) {
    for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name,i+name.length)) {
      if (/^[a-z0-9]/.test(name) && /[a-z0-9]/.test(text[i-1] ?? '')) continue;
      if (/[a-z0-9]$/.test(name) && /[a-z0-9]/.test(text[i+name.length] ?? '')) continue;
      hits.push({start:i,end:i+name.length,ids});
    }
  }
  if (!hits.length) return;
  let end = 0, out = '';
  for (const hit of hits.sort((a,b)=>a.start-b.start || b.end-a.end)) {
    if (hit.start < end) continue;
    if (hit.ids.length > 1) return { ambiguous: hit.ids };
    out += text.slice(end,hit.start) + ' S' + hit.ids[0] + ' ';
    end = hit.end;
  }
  return { text: (out + text.slice(end)).replace(/(?<![a-z0-9])s(?=\d+\b)/g,'S') };
}
