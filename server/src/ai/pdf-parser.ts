import type { BookSourceMeta, SourceDocument } from '../types.js';
import type { PDFPageProxy } from 'unpdf/pdfjs';
import { parseDocument, type ParseJob } from './document-parser.js';
import { appendixPattern, cleanPagedText, MAX_SOURCE_CHARS, referenceHeading, resumesAfterReferences, SourceError } from './source-text.js';
import { sourceMetaWithSkeleton } from './source-skeleton.js';
import { PdfMathLimitError, placePdfMath, type PdfItem as TextItem } from './pdf-math.js';

type PageSize = { width: number; height: number };
type Row = { y: number; items: TextItem[] };
type Line = { text: string; size: number; y: number };
const MAX_PAGES = 3000;
const MAX_PAGE_ITEMS = 20_000;
const MAX_PAGE_CHARS = 100_000;
const MAX_LINES = 400_000;
const MIN_TEXT_CHARS = 10;
const MIN_TEXT_RATIO = 0.4;

function median(values: number[]): number {
  if (!values.length) return 10;
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)]!;
}

function lineFrom(items: TextItem[]): Line {
  let text = '';
  let previous: TextItem | undefined;
  for (const item of items) {
    if (previous && item.x - previous.x - previous.width > item.fontSize * 0.13 &&
        !/[\s\u3400-\u9fff]$/.test(previous.str) && !/^[\s\u3400-\u9fff.,;:!?)]/.test(item.str)) text += ' ';
    text += item.str;
    previous = item;
  }
  return { text: text.trim(), size: median(items.map(i => i.fontSize)), y: items[0]!.y };
}

function readPage(items: TextItem[], { width }: PageSize): Line[] {
  const rows: Row[] = [];
  for (const item of items.filter(i => i.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x)) {
    const last = rows.at(-1);
    if (last && last.y - item.y <= Math.max(2, item.fontSize * 0.45)) last.items.push(item);
    else rows.push({ y: item.y, items: [item] });
  }
  for (const row of rows) row.items.sort((a, b) => a.x - b.x);
  // Find a persistent gutter between fragments, before joining fragments at the same baseline.
  let gutter: number | undefined;
  let best = -Infinity;
  for (let step = -8; step <= 8; step++) {
    const x = width * (0.5 + step / 100);
    const margin = width * 0.018;
    let left = 0, right = 0, crossed = 0;
    for (const row of rows) {
      if (row.items.some(i => i.x < x + margin && i.x + i.width > x - margin)) {
        crossed++;
        continue;
      }
      // A contents page's right-aligned page numbers do not form a text column.
      if (row.items.some(i => i.x < x && /\p{L}/u.test(i.str))) left++;
      if (row.items.some(i => i.x > x && /\p{L}/u.test(i.str))) right++;
    }
    const score = Math.min(left, right) - crossed * 0.3 - Math.abs(step) * 0.01;
    if (left >= 3 && right >= 3 && crossed <= rows.length * 0.45 && score > best) {
      best = score;
      gutter = x;
    }
  }
  if (gutter === undefined) return rows.map(row => lineFrom(row.items));
  const lines: Line[] = [];
  let left: Line[] = [], right: Line[] = [];
  function flush() { lines.push(...left, ...right); left = []; right = []; }
  for (const row of rows) {
    const x = gutter;
    const touches = row.items.some(i => i.x < x + width * 0.018 && i.x + i.width > x - width * 0.018);
    const span = row.items.at(-1)!.x + row.items.at(-1)!.width - row.items[0]!.x;
    if (touches && (span >= width * 0.55 || row.items.some(i => i.x < x && i.x + i.width > x))) {
      flush();
      lines.push(lineFrom(row.items));
      continue;
    }
    const l = row.items.filter(i => i.x < x);
    const r = row.items.filter(i => i.x >= x);
    if (l.length) left.push(lineFrom(l));
    if (r.length) right.push(lineFrom(r));
  }
  flush();
  return lines;
}

const headingPattern = /^(?:(?:Abstract|Introduction|Background|Data and Methods?|Methodology|Methods?|Results?|Discussion|Conclusions?|Summary|Bibliography|References)\b|摘要|引言|绪论|方法|结果|讨论|结论|小结|参考文献|\d+(?:\.\d+){0,2}\s+[A-Za-z\u4e00-\u9fff]|第[一二三四五六七八九十\d]+[章节篇讲])/i;

const questionEdgePattern = /^(?:(?:Question|Problem|Exercise|Example|Part|Task|Q)\s*#?\d+|[（(]?\d+[.、)）:：]|第\s*[一二三四五六七八九十\d]+\s*[题问]|例\s*\d+|例题|习题|思考题|已知|求|计算|设|证明|(?:Find|Solve|Given|Let|Calculate|Compute|Determine|Prove|Show)\b)/i;
const formulaPattern = /[?？=<>+*/^_≤≥≈±×÷∑∫√−]|\d\s*-\s*\d|\p{No}|\p{Script=Greek}|\b[a-z]\d*\b|[a-z]\(/iu;
const pageNumberPattern = /^(?:(?:page|p\.)\s*\d+(?:\s*(?:of|\/)\s*\d+)?|\d+\s+of\s+\d+|[-–—]\s*\d+\s*[-–—]|第\s*\d+\s*页(?:\s*[,，/]?\s*共\s*\d+\s*页)?)$/i;
const runningPagePattern = /(?:\b(?:journal|proceedings|notes|page|p\.)|期刊|学报|页码|[|·—])\s+(\d+)$/i;

export function formatPdfPages(items: TextItem[][], sizes: PageSize[], bookmarks: string[] = []): string[] {
  return formatLines(items.map((page, i) => readPage(page, sizes[i]!)), sizes, bookmarks);
}

function formatLines(pages: Line[][], sizes: PageSize[], bookmarks: string[]): string[] {
  const bodySize = median(pages.flatMap(page => page.map(line => line.size)));
  const titles = new Set(bookmarks.map(s => s.trim().toLowerCase()));
  const isHeading = (text: string) => headingPattern.test(text) || appendixPattern.test(text) || titles.has(text.toLowerCase());
  function classifyEdge({ y, text, size }: Line, i: number) {
    const height = sizes[i]!.height;
    const edge = y >= height * 0.92 ? 'top' : y <= height * 0.08 ? 'bottom' : '';
    if (!edge || size > bodySize * 1.05) return;
    if (pageNumberPattern.test(text)) return { key: edge + '#', recoverable: false };
    // Printed page numbers advance with physical pages even when an excerpt starts mid-book.
    const number = /^(\d+)(?:\s*\/\s*(\d+))?$/.exec(text);
    if (number) {
      const offset = Number(number[1]) - i;
      if (number[2] && Number(number[2]) < offset + pages.length - 1) return;
      return { key: edge + '#' + offset + '/' + (number[2] ?? ''), recoverable: false };
    }
    if (isHeading(text) || questionEdgePattern.test(text) || formulaPattern.test(text)) return;
    // A trailing value alone is not enough evidence of pagination.
    const suffix = runningPagePattern.exec(text)?.[1];
    if (suffix && Number(suffix) === i + 1) return { key: edge + text.slice(0, -suffix.length) + '#', recoverable: false };
    return { key: edge + text, recoverable: size >= bodySize };
  }
  const edges = new Map<Line, { key: string; recoverable: boolean }>();
  const counts = new Map<string, number>();
  if (pages.length >= 3) pages.forEach((page, i) => {
    const keys = new Set<string>();
    for (const line of page) {
      const edge = classifyEdge(line, i);
      if (!edge) continue;
      edges.set(line, edge);
      keys.add(edge.key);
    }
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  function render(lines: Line[]): string {
    return lines.map(({ text, size }) => {
      if (text.length >= 2 && text.length <= 90 && !/[。.!?！？]$/.test(text) &&
          (size >= bodySize * 1.15 || isHeading(text))) {
        return (/^\d+\.\d+/.test(text) ? '### ' : '## ') + text;
      }
      return text;
    }).join('\n').replace(/([A-Za-z])-\n(?=[a-z])/g, '$1');
  }
  return pages.map(page => {
    const candidates: Line[] = [];
    const filtered = page.filter(line => {
      const edge = edges.get(line);
      const keep = !edge || counts.get(edge.key)! < Math.max(2, pages.length * 0.4);
      if (keep || edge.recoverable) candidates.push(line);
      return keep;
    });
    const formatted = render(filtered);
    // A short running title alone should not trigger recovery on a sparse page.
    if (filtered.length < candidates.length) {
      const original = candidates.reduce((n, line) => n + line.text.length, 0);
      if (Math.max(MIN_TEXT_CHARS, formatted.length) < original * MIN_TEXT_RATIO) return render(candidates);
    }
    return formatted;
  });
}

export function markPdfReferences(pages: string[]): { content: string; referencesExcludedCount: number } {
  const text = pages.join('\n');
  const total = text.length + 1;
  let offset = 0, inReferences = false, count = 0;
  const lines: string[] = [];
  pages.forEach((page, i) => {
    lines.push('<!-- page:' + (i + 1) + ' -->');
    for (const line of page.split('\n')) {
      const trimmed = line.trim();
      if (inReferences && resumesAfterReferences(trimmed, text.slice(offset + line.length))) {
        lines.push('<!-- ref-section:end -->');
        inReferences = false;
      }
      if (offset >= total * 0.6 && referenceHeading.test(trimmed)) {
        if (!inReferences) lines.push('<!-- ref-section:start -->');
        inReferences = true;
      } else if (inReferences && trimmed) count++;
      lines.push(line);
      offset += line.length + 1;
    }
  });
  if (inReferences) lines.push('<!-- ref-section:end -->');
  return { content: cleanPagedText(lines.join('\n')), referencesExcludedCount: count };
}

function samePages(a: string, b: string) {
  const normalize = (text: string) => text.normalize('NFC')
    .replace(/^<!-- ref-section:(?:start|end) -->\r?$/gm, '')
    .replace(/^#{1,6}[ \t]+/gm, '').replace(/\s+/g, ' ').trim();
  return normalize(a) === normalize(b);
}

export function extractPdfTextWithMeta(buffer: Buffer, title = '', original?: SourceDocument) {
  return parseDocument({ format: 'pdf', bytes: buffer, title,
    original: original && { content: original.content, meta: { pageCount: original.meta?.pageCount } } });
}

function densePage(page: number) {
  return new SourceError('PDF 第 ' + page + ' 页的文字或图形过于密集，请简化该页、拆分内容或转为文本后上传。',
    `Page ${page} of this PDF has too much text or graphics. Simplify the page, split the content or export it as text before uploading.`);
}

function tooComplex() {
  return new SourceError('这份 PDF 的内容过于复杂，请按章节拆分或导出为文本后上传。',
    'This PDF is too complex to process. Split it by chapter or export it as text before uploading.');
}

type TextContent = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;
type Budget = { items: number; chars: number; lines: number };

// Consume PDF.js chunks directly. Keep hidden OCR text, without painting or
// calculating image coverage for every page of a searchable book.
async function pageItems(page: PDFPageProxy, n: number, budget: Budget) {
  const reader = page.streamTextContent().getReader();
  const raw: TextItem[] = [];
  let chars = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      for (const item of (chunk.value as TextContent).items) {
        if (!('str' in item)) continue;
        const { str, width, height, hasEOL, transform } = item;
        chars += str.length;
        budget.chars += str.length;
        // The raw stream includes running headers and whitespace removed later.
        if (raw.length >= MAX_PAGE_ITEMS || chars > MAX_PAGE_CHARS) throw densePage(n);
        if (++budget.items > MAX_SOURCE_CHARS || budget.chars > 2 * MAX_SOURCE_CHARS) throw tooComplex();
        const [,, c, d, x, y] = transform;
        raw.push({ str, x, y, width, height, fontSize: Math.hypot(c, d), hasEOL });
      }
    }
  } catch (error) {
    await reader.cancel(error).catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return raw;
}

export async function parsePdf(bytes: Uint8Array, title: string, original?: ParseJob['original'], localScan = false) {
  if (!bytes.length) throw new SourceError('PDF 文件为空。', 'The PDF is empty.');
  const { getDocumentProxy, registerImageDecoders } = await import('unpdf');
  registerImageDecoders();
  const doc = await getDocumentProxy(bytes);
  try {
    const totalPages = doc.numPages;
    if (!Number.isSafeInteger(totalPages) || totalPages < 1) throw new SourceError('PDF 页数异常，请重新导出后上传。',
      'The PDF has an invalid page count. Export it again and upload the new file.');
    if (totalPages > MAX_PAGES) throw new SourceError('单份 PDF 最多 ' + MAX_PAGES + ' 页，请按章节拆分后上传。',
      `Each PDF can have up to ${MAX_PAGES} pages. Split it by chapter before uploading.`);
    const mismatch = () => new SourceError(
      '页数或正文与现有资料不一致。请选用当时上传的同一份 PDF，已有资料和引用已保留。',
      'The page count or text differs from the saved source. Choose the same PDF you originally uploaded. Your source and citations are unchanged.',
    );
    if (original?.meta?.pageCount && original.meta.pageCount !== totalPages) throw mismatch();

    const scanPages: number[] = [];
    const { OPS } = await import('unpdf/pdfjs');
    const sizes: PageSize[] = [];
    const pages: Line[][] = [], prior: Line[][] = [];
    const plain: string[] = [];
    const budget: Budget = { items: 0, chars: 0, lines: 0 };
    let usePlain = false;
    for (let n = 1; n <= totalPages; n++) {
      const page = await doc.getPage(n);
      try {
        const raw = await pageItems(page, n, budget);
        const text = raw.map(item => item.str + (item.hasEOL ? '\n' : '')).join('');
        if (localScan && text.replace(/\s/g,'').length < 64) {
          const ops = await page.getOperatorList();
          if (ops.fnArray.some(op => op===OPS.paintImageXObject || op===OPS.paintInlineImageXObject || op===OPS.paintImageMaskXObject))
            scanPages.push(n);
        }
        plain.push(text);
        const size = page.getViewport({ scale: 1 });
        sizes.push({ width: size.width, height: size.height });
        if (raw.some(t => !Number.isFinite(t.x) || !Number.isFinite(t.y))) usePlain = true;
        if (usePlain) continue;
        const placed = await placePdfMath(raw, page).catch(error => {
          if (error instanceof PdfMathLimitError) throw densePage(n);
          return raw;
        });
        const lines = readPage(placed, size);
        budget.lines += lines.length;
        if (budget.lines > MAX_LINES) throw tooComplex();
        pages.push(lines);
        if (original) prior.push(placed.length === raw.length && placed.every((item, i) => item === raw[i])
          ? lines : readPage(raw, size));
      } finally {
        page.cleanup();
      }
    }
    if (!scanPages.length && plain.join('').replace(/\s/g, '').length < MIN_TEXT_CHARS) {
      // Only textless documents need the scan diagnostic. Stop at the first
      // image instead of computing overlapping image areas on every page.
      const { OPS } = await import('unpdf/pdfjs');
      for (let n = 1; n <= totalPages; n++) {
        const page = await doc.getPage(n);
        try {
          const { fnArray } = await page.getOperatorList();
          if (fnArray.some(op => op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject || op === OPS.paintImageMaskXObject)) {
            throw new SourceError('检测到该 PDF（共 ' + totalPages + ' 页）为纯图片扫描件，建议先用 MinerU 或 Doc2X 转为 Markdown 后导入。',
              `This ${totalPages}-page PDF appears to be an image-only scan. Convert it to Markdown with MinerU or Doc2X before importing.`);
          }
        } finally {
          page.cleanup();
        }
      }
      throw new SourceError('未能从该 PDF（共 ' + totalPages + ' 页）提取出有效文字（可能是纯图片扫描件），建议先用 MinerU 或 Doc2X 转为 Markdown 后导入。',
        `Could not extract usable text from this ${totalPages}-page PDF. It may be a scan. Try converting it to Markdown with MinerU or Doc2X before importing.`);
    }

    const bookmarks: string[] = [];
    const pending = await doc.getOutline().catch(() => null) ?? [];
    let titleChars = 0;
    while (pending.length) {
      if (pending.length + bookmarks.length > 50_000) throw tooComplex();
      const entry = pending.pop()!;
      titleChars += entry.title.length;
      if (titleChars > MAX_SOURCE_CHARS) throw tooComplex();
      bookmarks.push(entry.title);
      for (const child of entry.items) pending.push(child);
    }
    const formatted = usePlain ? plain : formatLines(pages, sizes, bookmarks);
    const { content, referencesExcludedCount } = markPdfReferences(formatted);
    if (original && !samePages(original.content, content) &&
        (usePlain || !samePages(original.content, markPdfReferences(formatLines(prior, sizes, bookmarks)).content))) {
      // Before coordinate-based parsing, empty pages were omitted and PDF text order was retained.
      const text = plain.map((p, i) => p.trim() ? '<!-- page:' + (i+1) + ' -->\n' + p.trim() : '')
        .filter(Boolean).join('\n\n');
      if (!samePages(original.content, text)) throw mismatch();
    }
    const plainChars = content.replace(/<!--\s*(?:page:\d+|ref-section:(?:start|end))\s*-->/g, '').trim().length;
    if (plainChars < MIN_TEXT_CHARS && !scanPages.length) {
      throw new SourceError('检测到该 PDF（共 ' + totalPages + ' 页）几乎没有可提取文字（可能是纯图片扫描件），建议先用 MinerU 或 Doc2X 转为 Markdown 后导入。',
        `This ${totalPages}-page PDF has very little readable text. It may be a scan. Try converting it to Markdown with MinerU or Doc2X before importing.`);
    }
    const meta: BookSourceMeta = { docFormat: 'pdf', pageCount: totalPages, referencesExcludedCount };
    return { content, pageCount: totalPages, ...(scanPages.length ? {scanPages} : {}), meta: sourceMetaWithSkeleton({ title, content, meta }) };
  } finally {
    await doc.loadingTask.destroy();
  }
}
