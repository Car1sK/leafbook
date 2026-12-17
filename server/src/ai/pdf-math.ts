import type { extractTextItems } from 'unpdf';
import type { PDFPageProxy } from 'unpdf/pdfjs';

export type PdfItem = Pick<Awaited<ReturnType<typeof extractTextItems>>['items'][number][number],
  'str' | 'x' | 'y' | 'width' | 'height' | 'fontSize' | 'hasEOL'>;
type Rule = { left: number; right: number; y: number };
type Page = Pick<PDFPageProxy, 'getOperatorList'>;
export class PdfMathLimitError extends Error {}

// Only consider a horizontal, stroked path between the two glyphs. A stacked
// column of numbers, a binomial or two short lines alone are not a fraction.
async function horizontalRules(page: Page): Promise<Rule[]> {
  const { OPS, Util } = await import('unpdf/pdfjs');
  const { fnArray, argsArray } = await page.getOperatorList();
  if (fnArray.length > 200_000) throw new PdfMathLimitError();
  let matrix = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const rules: Rule[] = [];
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i];
    const args = argsArray[i];
    if (op === OPS.save) stack.push(matrix);
    else if (op === OPS.restore) matrix = stack.pop() ?? matrix;
    else if (op === OPS.transform) matrix = Util.transform(matrix, args);
    else if (op === OPS.constructPath && args?.[0] === OPS.stroke) {
      const bounds = args[2];
      if (!bounds || bounds[1] !== bounds[3] || bounds[0] >= bounds[2] || matrix[1] !== 0) continue;
      const [a,,c,d,e,f] = matrix;
      const y = bounds[1];
      const x = (v:number) => v*a! + y*c! + e!;
      rules.push({left:x(bounds[0]), right:x(bounds[2]), y:y*d! + f!});
    }
  }
  return rules;
}

function isScript(base: PdfItem, glyph: PdfItem) {
  const gap = (glyph.x - base.x - base.width) / base.fontSize;
  const lift = Math.abs(glyph.y - base.y) / base.fontSize;
  const scale = glyph.fontSize / base.fontSize;
  return gap > -0.16 && gap < 0.26 && lift > 0.16 && lift < 0.85 && scale >= 0.4 && scale <= 0.87 &&
    /(?:^|[^\p{L}])[\p{L}\d)\]]$/u.test(base.str.trimEnd());
}

// Recover the placement before the normal row grouper flattens raised glyphs.
// Preserve baseline arguments such as y(0) and prime notation such as y′′.
export async function placePdfMath(raw: PdfItem[], page: Page): Promise<PdfItem[]> {
  const items = raw.filter(i => i.str.trim());
  const placed: PdfItem[] = [];
  let rules: Rule[] | undefined;
  let comparisons = 0;
  for (let i = 0; i < items.length; i++) {
    const glyph = items[i]!;
    const prev = placed.at(-1);
    const lower = items[i+1], right = items[i+2];
    const text = glyph.str.trim();
    if (prev && lower && right && prev.str.trimEnd().endsWith('(') && right.str.trimStart().startsWith(')') &&
        /^[\p{L}\d]+$/u.test(text) && /^[\p{L}\d]+$/u.test(lower.str.trim()) &&
        Math.abs(prev.y - right.y) < 1 && glyph.y > prev.y && lower.y < prev.y &&
        glyph.y - lower.y < prev.fontSize * 2 && Math.abs(glyph.x - lower.x) < prev.fontSize * 0.6) {
      rules ??= await horizontalRules(page);
      comparisons += rules.length;
      if (comparisons > 2_000_000) throw new PdfMathLimitError();
      const bar = rules.find(b => b.y > lower.y && b.y < glyph.y &&
        Math.abs(b.left - (prev.x + prev.width)) < prev.fontSize * 0.35 &&
        Math.abs(b.right - right.x) < prev.fontSize * 0.35 &&
        [glyph,lower].every(g => g.x+g.width/2 >= b.left && g.x+g.width/2 <= b.right));
      if (bar) {
        placed.push({...glyph, str:text + '/' + lower.str.trim(), y:prev.y, x:bar.left, width:bar.right - bar.left});
        i++;
        continue;
      }
    }
    if (prev && isScript(prev, glyph)) {
      const upper = glyph.y > prev.y;
      if (/^[′″‴]+$/.test(text)) {
        placed.push({...glyph, y:prev.y});
        continue;
      }
      if (/^(?:\(\d+\)|[+−-]?[\p{L}\d]+)$/u.test(text)) {
        placed.push({...glyph, y:prev.y, str:(upper ? '^{' : '_{') + text + '}'});
        continue;
      }
    }
    placed.push(glyph);
  }
  return placed;
}
