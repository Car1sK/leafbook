import {figurePages} from './source-figures.js';
import type { DatabaseSync } from 'node:sqlite';
import { withoutReferences } from '../ai/source-text.js';
import { documentFormat } from '../shared/document-format.js';
import { hasBodyLine, withoutPagePlaceholders } from '../shared/page-text.js';
import type { BookSource, SourcePageCheck } from '../types.js';

export function isPaged(source: BookSource) {
  return !!(documentFormat(source) || source.meta?.pageCount || source.meta?.slideCount);
}

const range = (first: number, last: number) => (first === last ? String(first) : first + '–' + last);

function ranges(numbers: number[]) {
  const parts: string[] = [];
  for (let i = 0; i < numbers.length; i++) {
    const first = numbers[i]!;
    while (numbers[i + 1] === numbers[i]! + 1) i++;
    parts.push(range(first, numbers[i]!));
  }
  return parts.join('、');
}

type Page = { hasText: boolean; bodyChars: number };
function scan(text: string, total: number | undefined) {
  const pages = new Map<number, Page>();
  const duplicate = new Set<number>(),
    outOfRange = new Set<number>();
  let page: Page | undefined;
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.trim();
    const marker = /^<!--\s*page:(\d+)\s*-->$/i.exec(line);
    if (marker) {
      const n = Number(marker[1]);
      if (!Number.isSafeInteger(n) || n < 1 || (total !== undefined && n > total)) {
        outOfRange.add(n);
        page = undefined;
      } else {
        page = pages.get(n);
        if (page) duplicate.add(n);
        else pages.set(n, (page = { hasText: false, bodyChars: 0 }));
      }
      continue;
    }
    if (!page || !line || line === '> **讲师备注**' || line.startsWith('<!--')) continue;
    const chars = line.replace(/<br>/gi, '').replace(/[^\p{L}\p{N}]/gu, '').length;
    if (!chars) continue;
    page.hasText = true;
    if (hasBodyLine(line)) page.bodyChars += chars;
  }
  return { pages, duplicate, outOfRange };
}

// Measure the extracted text independently of the index. Preserve the distinction
// between a missing marker, an empty page and an intentionally omitted bibliography.
export function checkPages(source: BookSource, text: string, indexed: Set<number>, figures=new Set<number>()): SourcePageCheck {
  const count = source.meta?.slideCount ?? source.meta?.pageCount;
  const total = count && Number.isSafeInteger(count) && count > 0 ? count : undefined;
  const { pages, duplicate, outOfRange } = scan(text, total);
  const visible = text.includes('<!-- ref-section:start -->') ? scan(withoutReferences(text), total).pages : pages;
  const report: SourcePageCheck = { markedPages: pages.size, textPages: 0, indexedPages: 0 };
  if (total) report.totalPages = total;
  const ascending = (a: number, b: number) => a - b;
  const missing: string[] = [];
  const issues = {
    figures: [] as number[],
    blank: [] as number[],
    titleOnly: [] as number[],
    sparse: [] as number[],
    unindexed: [] as number[],
    references: [] as number[],
    duplicate: [...duplicate].sort(ascending),
    outOfRange: [...outOfRange].sort(ascending),
  };
  // Never allocate or iterate up to an untrusted page count from a backup.
  let next = 1;
  for (const n of [...pages.keys()].sort(ascending)) {
    if (n > next) missing.push(range(next, n - 1));
    next = n + 1;
    if (figures.has(n) && indexed.has(n)) {
      issues.figures.push(n);
      report.indexedPages++;
      if (pages.get(n)!.hasText) report.textPages++;
      continue;
    }
    if (!pages.get(n)!.hasText) {
      issues.blank.push(n);
      continue;
    }
    report.textPages++;
    const page = visible.get(n);
    if (indexed.has(n)) report.indexedPages++;
    if (!page?.hasText) {
      issues.references.push(n);
      continue;
    }
    if (!indexed.has(n)) issues.unindexed.push(n);
    if (!page.bodyChars) issues.titleOnly.push(n);
    else if (page.bodyChars < 20) issues.sparse.push(n);
  }
  if (total && next <= total) missing.push(range(next, total));
  if (missing.length) report.missing = missing.join('、');
  for (const key of Object.keys(issues) as (keyof typeof issues)[]) {
    if (issues[key].length) report[key] = ranges(issues[key]);
  }
  return report;
}

// FTS5 stores the book and source IDs unindexed. For new uploads restrict the
// join to this transaction's inserted rowids. Batch legacy lookups by book.
export class SourcePageChecks {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS source_page_checks (
        book_id TEXT NOT NULL, source_id TEXT NOT NULL, report TEXT NOT NULL,
        PRIMARY KEY (book_id, source_id),
        FOREIGN KEY (book_id, source_id) REFERENCES sources(book_id, id) ON DELETE CASCADE
      );
      CREATE TRIGGER IF NOT EXISTS invalidate_source_pages AFTER UPDATE OF content, meta_json ON sources
      BEGIN DELETE FROM source_page_checks WHERE book_id=old.book_id AND source_id=old.id; END;
      CREATE TRIGGER IF NOT EXISTS invalidate_deleted_pages AFTER DELETE ON source_chunks
      BEGIN DELETE FROM source_page_checks WHERE book_id=old.book_id AND source_id=old.source_id; END;
    `);
  }

  record(bookId: string, sources: BookSource[], first?: number, last?: number) {
    if (!sources.length) return;
    const ids = sources.map(s => s.id);
    const indexed = new Map(ids.map(id => [id, new Set<number>()]));
    const rows = this.db
      .prepare(
        `
      SELECT sc.source_id, sc.page_num FROM source_chunks_fts f
      CROSS JOIN source_chunks sc ON sc.book_id=f.book_id AND sc.id=f.chunk_id AND sc.source_id=f.source_id
      WHERE f.book_id=? AND f.source_id IN (${ids.map(() => '?').join(',')})
      ${first === undefined ? '' : 'AND f.rowid BETWEEN ? AND ?'}
      AND sc.page_num IS NOT NULL AND length(f.text)>0 AND length(sc.text)>0
    `,
      )
      .iterate(bookId, ...ids, ...(first === undefined ? [] : [first, last!]));
    for (const row of rows) indexed.get(String(row.source_id))!.add(Number(row.page_num));
    const body = this.db.prepare('SELECT content FROM sources WHERE book_id=? AND id=?');
    const save = this.db.prepare(
      'INSERT OR REPLACE INTO source_page_checks(book_id,source_id,report) VALUES(?,?,?)',
    );
    for (const source of sources) {
      // Legacy summaries need at most one uncached body in memory at a time.
      const text = source.content ?? body.get(bookId, source.id)?.content;
      if (typeof text !== 'string') continue;
      source.pageCheck = checkPages(source, withoutPagePlaceholders(text), indexed.get(source.id)!,
        new Set(figurePages(this.db,bookId,source.id).map(f=>f.page)));
      save.run(bookId, source.id, JSON.stringify(source.pageCheck));
    }
  }
}
