import { withoutReferences } from './source-text.js';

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
  const clean = withoutReferences(content).replace(/\r\n?/g, '\n');
  if (!clean) return [];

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
    chunks.push({
      chunkIndex: chunks.length,
      ...(curPage !== undefined ? { pageNum: curPage } : {}),
      lineStart: bufStartLine + start,
      lineEnd: Math.min(endLine, bufStartLine + start + text.split('\n').length - 1),
      ...(curHeading ? { heading: curHeading } : {}),
      text,
    });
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
      bufStartLine = lineNum + 1;
      continue;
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
