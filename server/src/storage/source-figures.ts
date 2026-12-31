import type { DatabaseSync } from 'node:sqlite';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { BookSource, PageFigure } from '../types.js';
import type { OriginalFormat } from '../shared/document-format.js';
import { figureNotice, figureRowPrefix, withoutPagePlaceholders } from '../shared/page-text.js';
import { uiText } from '../languages.js';
import { MAX_SOURCE_CHARS } from '../source-limits.js';

export type FigureFile = { path: string; format: OriginalFormat; digest: string; size: number; scanPages?: number[] };
export interface FigureReader {
  read(file: FigureFile): Promise<PageFigure[]>;
  close(): void;
}

type Link = { book_id: string; source_id: string; format: OriginalFormat; digest: string; size: number };

// Figure text is local derived data. It must never change the stored document,
// be trusted on JSON import, or survive removal of its original-file link.
export class SourceFigures {
  private pending?: Promise<void>;
  private stopped = false;
  private readonly failed = new Set<string>();
  private priority?: string;
  private focused = new Set<string>();
  constructor(
    private db: DatabaseSync,
    private filePath: (format: OriginalFormat, digest: string) => string,
    private apply: (bookId: string, sourceId: string, commit: () => boolean) => void,
    private reader?: FigureReader,
  ) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS source_figures (' +
        'book_id TEXT NOT NULL,source_id TEXT NOT NULL,digest TEXT NOT NULL,extra_chars INTEGER NOT NULL,figures TEXT NOT NULL,' +
        'PRIMARY KEY(book_id,source_id),FOREIGN KEY(book_id,source_id) REFERENCES source_pdf_links(book_id,source_id) ON DELETE CASCADE)',
    );
  }
  schedule(bookId?: string) {
    if (!this.reader || this.stopped) return;
    if (bookId) this.priority = bookId;
    this.pending ??= yieldTurn()
      .then(() => this.run())
      .catch(() => {
        if (!this.stopped) console.warn(uiText('[LeafBook] 图表文字索引未完成，仍可查看原页和检索正文。',
          '[LeafBook] Could not finish indexing text in figures. You can still view the original pages and search the document text.'));
      })
      .finally(() => {
        this.pending = undefined;
      });
  }
  async idle() {
    await this.pending;
  }
  canRead(digest: string) {
    return !!this.reader && !this.stopped && !this.failed.has(digest);
  }
  prioritize(bookId: string, ids?: string[]) {
    if (!this.pending) return;
    this.priority = bookId;
    this.focused = new Set(ids);
  }
  close() {
    this.stopped = true;
    this.reader?.close();
  }

  private async run() {
    if (this.stopped || !this.reader) return;
    const links = this.db.prepare(
      'SELECT l.book_id,l.source_id,l.format,l.digest,l.size FROM source_pdf_links l ' +
        'JOIN books b ON b.id=l.book_id LEFT JOIN source_figures a ON a.book_id=l.book_id AND a.source_id=l.source_id ' +
        'WHERE a.digest IS NULL OR a.digest<>l.digest ORDER BY (l.book_id=?) DESC,b.updated_at DESC,l.format DESC,l.size ASC',
    );
    const insert = this.db.prepare(
      'INSERT OR REPLACE INTO source_figures(book_id,source_id,digest,extra_chars,figures) ' +
        'SELECT book_id,source_id,digest,?,? FROM source_pdf_links WHERE book_id=? AND source_id=? AND format=? AND digest=?',
    );
    const scans = this.db.prepare(`
      SELECT json_extract(meta_json,'$.scanPages') AS pages, json_extract(meta_json,'$.pageCount') AS total
      FROM sources WHERE book_id=? AND id=? AND json_valid(meta_json)
    `);
    // A full-document cache can serve a scanned copy unless the worker may
    // have stopped at the text limit. A partial cache needs the same exclusions.
    const cache = this.db.prepare(`
      SELECT f.figures FROM source_pdf_links l
      JOIN source_figures f ON f.book_id=l.book_id AND f.source_id=l.source_id AND f.digest=l.digest
      JOIN sources s ON s.book_id=l.book_id AND s.id=l.source_id
      WHERE l.format=? AND l.digest=? AND (l.format<>'pdf' OR
        coalesce(CASE WHEN json_valid(s.meta_json) THEN json_extract(s.meta_json,'$.scanPages') END,'[]')
          IN (?, CASE WHEN f.extra_chars < ? THEN '[]' END))
      LIMIT 1
    `);
    while (!this.stopped) {
      const queued = links.all(this.priority ?? '').filter(r => !this.failed.has(String(r.digest)));
      const link = (queued.find(r => r.book_id === this.priority && this.focused.has(String(r.source_id))) ??
        queued[0]) as unknown as Link | undefined;
      if (!link) break;
      try {
        const scan = link.format === 'pdf' ? scans.get(link.book_id, link.source_id) : undefined;
        const scanPages: number[] = scan?.pages ? JSON.parse(String(scan.pages)) : [];
        const skipped = new Set(scanPages);
        const allScanned = skipped.size > 0 && skipped.size === scan?.total &&
          scanPages.every(p => p >= 1 && p <= skipped.size);
        let figures: PageFigure[] = [];
        if (!allScanned) {
          const cached = cache.get(link.format, link.digest, JSON.stringify(scanPages), MAX_SOURCE_CHARS);
          figures = cached
            ? JSON.parse(String(cached.figures))
            : await this.reader.read({
                path: this.filePath(link.format, link.digest),
                format: link.format,
                size: link.size,
                digest: link.digest,
                ...(scanPages.length ? { scanPages } : {}),
              });
          if (this.stopped) return;
          if (skipped.size) figures = figures.filter(f => !skipped.has(f.page));
        }
        const extra = figures.reduce((n, f) => n + f.text.length + 64, 0);
        this.apply(
          link.book_id,
          link.source_id,
          () =>
            !!insert.run(extra, JSON.stringify(figures), link.book_id, link.source_id, link.format, link.digest)
              .changes && extra > 0,
        );
      } catch {
        if (this.stopped) return;
        this.failed.add(link.digest);
        console.warn(uiText('[LeafBook] 一份原件的图表未能读取，原文未改动。',
          '[LeafBook] Could not read the figures in one file. The original text is unchanged.'));
      }
      await yieldTurn();
    }
  }
}

export function figurePages(db: DatabaseSync, bookId: string, sourceId: string): PageFigure[] {
  const row = db
    .prepare('SELECT figures FROM source_figures WHERE book_id=? AND source_id=? AND extra_chars>0')
    .get(bookId, sourceId);
  return row ? JSON.parse(String(row.figures)) : [];
}

export function searchText(db: DatabaseSync, bookId: string, id: string, original: string) {
  const figures = figurePages(db, bookId, id);
  if (!figures.length) return original;
  const pages = new Map(figures.map(f => [f.page, f.text]));
  return original
    .split(/(?=^<!--\s*page:\d+\s*-->)/im)
    .map(part => {
      const number = Number(/^<!--\s*page:(\d+)\s*-->/i.exec(part)?.[1]);
      const extra = pages.get(number);
      if (!extra) return part;
      const native = withoutPagePlaceholders(part).trimEnd();
      // Keep repeated page headers and OCR lookalikes out of the question
      // boundary detector. Never turn a figure into a new Markdown heading.
      const recognized = extra
        .split('\n')
        .filter(line => line.trim() && !native.includes(line.trim()))
        .map(line => figureRowPrefix + line)
        .join('\n');
      return (
        native + (recognized ? '\n' + figureNotice + '\n' + recognized : '') + '\n'
      );
    })
    .join('');
}

// Do not attach every figure to the book payload. Only fetch the augmented
// copy through the small-document reader when an excerpt actually needs it.
export function searchSources(db: DatabaseSync, bookId: string, sources: BookSource[]) {
  const rows = db
    .prepare('SELECT source_id,extra_chars FROM source_figures WHERE book_id=? AND extra_chars>0')
    .all(bookId);
  if (!rows.length) return sources;
  const sizes = new Map(rows.map(r => [String(r.source_id), Number(r.extra_chars)]));
  return sources.map(s =>
    sizes.has(s.id) ? { ...s, content: undefined, charCount: s.charCount + sizes.get(s.id)! } : s,
  );
}
