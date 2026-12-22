import { figureNotice, figureRowPrefix, withoutPagePlaceholders } from '../shared/page-text.js';
import { withoutReferences } from './source-text.js';

// Any prefix should cover the beginning, end and progressively smaller gaps.
// Bound the queue by the requested sample size, not the document length.
export function spreadIndexes(count: number, limit: number): number[] {
  if (!count || !limit) return [];
  const order = [0];
  if (count > 1 && limit > 1) order.push(count - 1);
  const intervals: [number, number][] = [[0, count]];
  for (const [start, end] of intervals) {
    if (order.length >= limit) break;
    if (start >= end) continue;
    const mid = Math.floor((start + end) / 2);
    if (mid > 0 && mid < count - 1) order.push(mid);
    intervals.push([start, mid], [mid + 1, end]);
  }
  return order;
}

export interface SourceChunkInput {
  chunkIndex: number;
  pageNum?: number;
  lineStart?: number;
  lineEnd?: number;
  heading?: string;
  text: string;
}

/**
 * Splits a source document into page/heading-aware chunks for SQLite FTS5 indexing.
 * Recognizes optional `<!-- page:N -->` markers (used by lossless paged PDFs in P1-2)
 * as well as Markdown `#` headings and paragraph boundaries.
 */
export function buildChunksForSource(content: string, targetChars = 900): SourceChunkInput[] {
  const text = /<!--\s*page:\d+\s*-->/i.test(content) ? withoutPagePlaceholders(content) : content;
  const clean = withoutReferences(text).replace(/\r\n?/g, '\n');
  if (!clean) return [];
  const hasFigures = clean.includes(figureNotice);

  const chunks: SourceChunkInput[] = [];
  const lines = clean.split('\n');
  let curPage: number | undefined;
  let curHeading: string | undefined;
  let bufLines: string[] = [];
  let bufStartLine = 1;
  let bufChars = 0;

  const flush = (endLine: number) => {
    let start = 0;
    while (start < bufLines.length && !bufLines[start]!.trim()) start++;
    const text = bufLines.slice(start).join('\n').trimEnd();
    if (!text) {
      bufLines = [];
      bufChars = 0;
      return;
    }
    const lineStart = bufStartLine + start;
    const lineEnd = Math.min(endLine, lineStart + text.split('\n').length - 1);
    const previous = chunks.at(-1);
    // A short caption tail (sometimes a single word) has little meaning on
    // its own. Keep it with the chart while preserving the original line range.
    if (
      hasFigures && curPage !== undefined && previous?.pageNum === curPage &&
      previous.lineEnd === lineStart - 1 && previous.text.length + 1 + text.length <= targetChars * 1.6 &&
      (previous.text.includes(figureNotice) || previous.text.startsWith(figureRowPrefix)) &&
      text.split('\n').every(row => row.startsWith(figureRowPrefix))
    ) {
      previous.text += '\n' + text;
      previous.lineEnd = lineEnd;
    } else {
      chunks.push({
        chunkIndex: chunks.length,
        ...(curPage !== undefined ? { pageNum: curPage } : {}),
        lineStart,
        lineEnd,
        ...(curHeading ? { heading: curHeading } : {}),
        text,
      });
    }
    bufLines = [];
    bufChars = 0;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const line = lines[i]!;
    const pageMatch = line.trim().match(/^<!--\s*page:(\d+)\s*-->$/i);
    if (pageMatch?.[1]) {
      flush(lineNum - 1);
      curPage = Number(pageMatch[1]);
      // A heading printed on the previous page is not a heading on this
      // page. Cross-page continuity is checked separately against the body.
      curHeading = undefined;
      bufStartLine = lineNum + 1;
      continue;
    }

    // A chart is independent search evidence on the same physical page.
    // Appending it must not change the native passage vector or its rank.
    if (curPage && line === figureNotice && lines[i + 1]?.startsWith(figureRowPrefix)) {
      flush(lineNum - 1);
      curHeading = undefined;
    }

    const headingMatch = line.trim().match(/^#{1,4}\s+(.+)$/);
    if (headingMatch?.[1]) {
      if (bufChars > 180) {
        flush(lineNum - 1);
        bufStartLine = lineNum;
      }
      curHeading = headingMatch[1].trim().slice(0, 120);
    }

    if (bufLines.length === 0) bufStartLine = lineNum;

    if (line.length > targetChars * 1.6) {
      flush(lineNum - 1);
      for (let off = 0; off < line.length; off += targetChars) {
        const piece = line.slice(off, off + targetChars).trim();
        if (piece) {
          chunks.push({
            chunkIndex: chunks.length,
            ...(curPage !== undefined ? { pageNum: curPage } : {}),
            lineStart: lineNum,
            lineEnd: lineNum,
            ...(curHeading ? { heading: curHeading } : {}),
            text: piece,
          });
        }
      }
      bufStartLine = lineNum + 1;
      continue;
    }

    if (bufChars + line.length + 1 > targetChars && bufLines.length > 0 && line.trim() === '') {
      flush(lineNum - 1);
      bufStartLine = lineNum + 1;
      continue;
    }

    bufLines.push(line);
    bufChars += line.length + 1;

    if (bufChars >= targetChars * 1.35) {
      flush(lineNum);
      bufStartLine = lineNum + 1;
    }
  }
  flush(lines.length);
  return chunks;
}
