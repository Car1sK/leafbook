import { extractTextFromHtml } from './html-parser.js';
import type { ReviewRequest } from './review-materials.js';

// A stage name describes this document. It is not evidence that a topic was
// taught before or after a particular lecture number.
const stage = /(?<![a-z])(?:(mid(?:[\s_-]*term)?|exam|test)[\s_#-]*(\d{1,2}|i{1,3})(?![a-z0-9])|mid(?:[\s_-]*term)?[\s_#-]*(\d{1,2})(?=topics?|scope|review)|mid[\s_-]*term(?![a-z])|finals?(?![a-z]))|(?:第([一二三四五六七八九十\d]+)次)?期中(?:考试)?\s*([一二三四五六七八九十\d]+)?|期末/gi;
export function examStages(text: string) {
  const stages = new Set<string>();
  for (const m of text.normalize('NFKC').matchAll(stage)) {
    const number = m[2] || m[3] || m[4] || m[5];
    const kind = /final|期末/i.test(m[0]) ? 'final' : /^(?:exam|test)/i.test(m[0]) ? 'exam' : 'mid';
    const cn = number ? '一二三四五六七八九十'.indexOf(number) : -1;
    const index = cn >= 0 ? cn + 1 : number && /^i+$/i.test(number) ? number.length : number;
    stages.add(kind + (index ?? ''));
  }
  return [...stages];
}

export function reviewIntent(input: ReviewRequest) {
  const fields = [input.focusDirective, input.goal, input.title, input.background].filter((s): s is string => !!s);
  const text = fields.join('\n');
  // A specific override on a book is stronger than its original title.
  const focus = fields.find(s => examStages(s).length || /全(?:部|书|程)|整门|entire course|all (?:units|topics)/i.test(s)) ?? '';
  const stages = examStages(focus);
  const before = /[之以]前|[一二三四五六七八九十\di期末中]\s*前|前半|\b(?:before|through|prior to)\b/i.test(text);
  const after = /[之以]后|[一二三四五六七八九十\di期末中]\s*后|后半|\b(?:after|since|post)\b/i.test(text);
  const relative = stages.length > 0 && (before || after);
  const entire = /全(?:部课程|书|程)|整门|entire course|all (?:units|topics)/i.test(focus);
  const across = entire || stages.length > 1 || (relative && before && after);
  const splitDepth = across && /简略|简要|略讲|略写|带过|从简|简短|简练|精简|brief|skim|lightly|quick(?:ly)?\b/i.test(text)
    && /详细|细讲|详解|深入|展开|从零|没(?:有)?学|detail|in depth|from scratch/i.test(text);
  return { stages, across, relative, entire, splitDepth };
}

export function stageMatches(stage: string, requested: string[]) {
  return requested.some(s => s === stage || (s === 'mid' || stage === 'mid') && s.startsWith('mid') && stage.startsWith('mid'));
}

export function planningText(text: string) {
  if (!/<(?:!doctype\s+html|html\b|body\b|h[1-6]\b|p(?:\s|>))|<\/(?:div|span|li|p)>/i.test(text)) return text;
  return extractTextFromHtml(text).content;
}
