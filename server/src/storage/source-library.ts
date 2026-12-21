import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { containsQuestion } from '../ai/review-materials.js';
import type { ReviewIndex } from '../ai/review-evidence.js';
import { sourceTitle } from '../ai/source-name.js';
import { sourceMetaWithSkeleton } from '../ai/source-skeleton.js';
import { MAX_AUTO_SOURCES_PER_BOOK, MAX_SOURCES_PER_BOOK, MAX_SOURCE_CHARS } from '../source-limits.js';
import type { OriginalFormat } from '../shared/document-format.js';
import type { Book, BookSource, BookSourceMeta, SourceDocument, SourceDraft } from '../types.js';
import { originalBytes } from './source-originals.js';

export class SourceDraftError extends Error {
  constructor(readonly code: 'draft_changed' | 'draft_expired') {
    super(code === 'draft_changed'
      ? '这批资料已变化，请核对最新清单后再建书。'
      : '这批资料已用于建书或已过期，请重新选择文件。');
  }
}

export type SourceProjection = 'summary' | 'outline' | 'full';
export type NewSource = Pick<SourceDocument, 'title' | 'kind' | 'origin' | 'content' | 'meta' | 'provenance'> & {id?: string};
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export function sourceSummary(source: BookSource): BookSource {
  const { content: _content, meta, ...row } = source;
  if (!meta) return row;
  const { skeletonSummary: _skeleton, ...info } = meta;
  return { ...row, meta: info };
}

export function bookForReader(book: Book): Book {
  return { ...book, sources: book.sources?.map(sourceSummary) };
}

function cleanSummary(meta?: BookSourceMeta) {
  return meta?.skeletonSummary?.includes('\0')
    ? { ...meta, skeletonSummary: meta.skeletonSummary.replaceAll('\0', '') }
    : meta;
}

export function newDocument(input: NewSource, now: string): SourceDocument {
  const title = sourceTitle(input.title);
  if (input.origin?.includes('\0') && input.kind !== 'file') throw new Error('资料来源地址包含无效字符，请重新选择。');
  const origin = input.origin?.replaceAll('\0', '').trim();
  const meta = cleanSummary(input.meta);
  const content = input.kind === 'local-file' ? input.content.trimEnd() : input.content.trim();
  if (!content.trim()) throw new Error('参考资料正文不能为空。');
  if (input.kind !== 'local-file' && content.length > MAX_SOURCE_CHARS + 2000) {
    throw new Error('单份资料文字超过 200 万字，请拆分后导入。');
  }
  return {
    id: input.id ?? 'src_' + randomUUID().replace(/-/g, ''),
    title,
    kind: input.kind, provenance: input.provenance ?? 'user',
    ...(origin ? { origin } : {}),
    content, charCount: content.length, addedAt: now,
    meta: meta?.skeletonSummary !== undefined ? meta : sourceMetaWithSkeleton({ ...input, title, origin, content, meta }),
  };
}

// A draft owns its final book ID. Index each upload once, then publish by changing only
// the book row and adding the outline. Check the ordered IDs again after a slow model call.
export class SourceLibrary {
  constructor(private readonly db: DatabaseSync) {}

  read(bookId: string, projection: SourceProjection | 'detail', id?: string): BookSource[] {
    const body = projection === 'full' || projection === 'detail' ? 'content,' : '';
    const meta = projection === 'summary'
      ? "CASE WHEN json_valid(meta_json) THEN json_remove(meta_json, '$.skeletonSummary') END"
      : 'meta_json';
    // Only reader requests need the local file size. Planning, grounding and exports use extracted text.
    const reader = projection === 'summary' || projection === 'detail';
    const original = reader ? 'l.format, l.size,' : '';
    const links = reader ? 'LEFT JOIN source_pdf_links l ON l.book_id=sources.book_id AND l.source_id=sources.id' : '';
    // node:sqlite truncates strings at NUL. Only read the affected labels as
    // bytes, so old titles can be recovered without touching the book on disk.
    const stmt = this.db.prepare(`SELECT id, kind,
      CASE WHEN instr(title,char(0))>0 THEN CAST(title AS BLOB) ELSE title END AS title,
      CASE WHEN instr(origin,char(0))>0 THEN CAST(origin AS BLOB) ELSE origin END AS origin, ${body} ${original} char_count AS charCount,
      ${meta} AS metadata, added_at AS addedAt, provenance FROM sources ${links}
      WHERE sources.book_id = ? ${id === undefined ? '' : 'AND id = ?'} ORDER BY added_at ASC, sources.rowid ASC`);
    const rows = stmt.all(bookId, ...(id === undefined ? [] : [id])) as unknown as
      (Omit<BookSource, 'meta' | 'title' | 'origin'> & {
        title: string | Uint8Array; origin?: string | Uint8Array | null; metadata: string | null;
        format?: OriginalFormat | null; size?: number | null;
      })[];
    const legacyBody = projection === 'outline'
      ? this.db.prepare('SELECT content FROM sources WHERE book_id=? AND id=?') : undefined;
    return rows.map(({metadata, title, origin: rawOrigin, format, size, ...fields}) => {
      const row = {...fields, title: typeof title === 'string' ? title : sourceTitle(Buffer.from(title).toString('utf8'))};
      const origin = typeof rawOrigin === 'string' ? rawOrigin
        : rawOrigin && fields.kind === 'file' ? Buffer.from(rawOrigin).toString('utf8').replaceAll('\0', '') : undefined;
      let info: BookSourceMeta | undefined;
      if (metadata) {
        try { info = cleanSummary(JSON.parse(metadata)); } catch { /* Legacy metadata may be missing. */ }
      }
      // Older books can lack the cached summary or have only placeholders for normal slide text.
      // Rebuild just the missing summary, keeping at most one legacy document body in scope.
      if (legacyBody && (!info?.skeletonSummary || info.skeletonSummary.includes('无文字标题'))) {
        const content = legacyBody.get(bookId, row.id)?.content;
        if (typeof content === 'string') {
          info = sourceMetaWithSkeleton({ ...row, origin, content, meta: info });
        }
      }
      return { ...row, ...(format && size ? originalBytes(format, size) : {}), provenance: row.provenance ?? 'user',
        ...(origin ? { origin } : {}), ...(info ? {meta: info} : {}) };
    });
  }

  // Short notices and problem sheets fit locally. For large books consult the existing index
  // for buried scope declarations instead of loading every document body into the planner.
  forReview(bookId: string, sources: BookSource[]) {
    const small = this.db.prepare('SELECT content FROM sources WHERE book_id=? AND id=?');
    const extracts = new Map<string, string[]>();
    const large = sources.filter(s => s.charCount > 24_000).map(s => s.id);
    if (large.length) {
      const matches = this.db
        .prepare(
          `WITH hits AS (
        SELECT f.source_id,f.chunk_id,sc.chunk_index,
          CASE WHEN sc.text LIKE '%考试范围%' OR sc.text LIKE '%复习范围%' OR sc.text LIKE '%考核范围%'
            OR sc.text LIKE '%不考%' OR sc.text LIKE '%exam topic%' OR sc.text LIKE '%exam scope%'
            OR sc.text LIKE '%excluded%' THEN 0 ELSE 1 END AS priority
        FROM source_chunks_fts f JOIN source_chunks sc ON sc.id=f.chunk_id AND sc.book_id=f.book_id
        WHERE f.book_id=? AND f.source_id IN (${large.map(() => '?').join(',')}) AND source_chunks_fts MATCH ?
      ), ranked AS (
        SELECT chunk_id,
          row_number() OVER (PARTITION BY source_id ORDER BY priority,chunk_index) AS first_match,
          row_number() OVER (PARTITION BY source_id ORDER BY priority,chunk_index DESC) AS last_match
        FROM hits
      )
      SELECT sc.source_id,sc.text,sc.page_num FROM ranked JOIN source_chunks sc ON sc.id=ranked.chunk_id
      WHERE (first_match<=4 OR last_match<=4) AND sc.book_id=? ORDER BY sc.chunk_index`,
        )
        .all(
          bookId,
          ...large,
          'text : ("考纲" OR "考点" OR "复习" OR "排除" OR "不考" OR "考试" OR "考核" OR "必考" OR "exam" OR "final" OR "midterm" OR "excluded" OR "syllabus")',
          bookId,
        );
      for (const hit of matches) {
        const key = String(hit.source_id);
        const collected = extracts.get(key) ?? [];
        collected.push((hit.page_num ? '<!-- page:' + hit.page_num + ' -->\n' : '') + String(hit.text));
        extracts.set(key, collected);
      }
    }
    return sources.map(source => {
      if (source.charCount <= 24_000)
        return { ...source, content: String(small.get(bookId, source.id)?.content ?? '') };
      const extra = extracts.get(source.id);
      return extra ? { ...source, reviewExcerpt: extra.join('\n') } : source;
    });
  }

  reviewIndex(bookId: string, search: ReviewIndex['search']): ReviewIndex {
    const sql =
      'SELECT text, page_num, line_start, line_end, heading, chunk_index FROM source_chunks WHERE book_id=? AND source_id=? AND ';
    const neighbor = this.db.prepare(sql + 'chunk_index=?');
    const opening = this.db.prepare('SELECT substr(text,1,300) AS intro FROM source_chunks WHERE book_id=? AND source_id=? AND chunk_index=0');
    const atLine = this.db.prepare(sql + 'line_start<=? AND line_end>=? ORDER BY chunk_index');
    const onPage = this.db.prepare(sql + 'page_num=? ORDER BY chunk_index');
    const location = (row: Record<string, unknown>) => ({
      chunkIndex: Number(row.chunk_index),
      text: String(row.text),
      pageNum: row.page_num ? Number(row.page_num) : undefined,
      lineStart: row.line_start ? Number(row.line_start) : undefined,
      lineEnd: row.line_end ? Number(row.line_end) : undefined,
      heading: row.heading ? String(row.heading) : undefined,
    });
    return {
      search,
      read: id => this.read(bookId, 'full', id)[0],
      opening: id => String(opening.get(bookId, id)?.intro ?? ''),
      locate: (q, doc) => {
        if (!q.lineStart && !q.pageNum) return;
        const chunks = q.lineStart
          ? atLine.iterate(bookId, doc.id, q.lineStart, q.lineStart)
          : onPage.iterate(bookId, doc.id, q.pageNum!);
        for (const row of chunks) {
          if (containsQuestion(String(row.text), q.label))
            return {
              sourceId: doc.id,
              sourceTitle: doc.title,
              sourceKind: doc.kind,
              sourceOrigin: doc.origin,
              provenance: doc.provenance,
              ...location(row),
            };
        }
      },
      next: hit => {
        const row = neighbor.get(bookId, hit.sourceId, hit.chunkIndex + 1);
        if (row) return { ...hit, ...location(row) };
      },
    };
  }

  readOne(bookId: string, id: string): SourceDocument | undefined {
    if (!this.db.prepare('SELECT 1 FROM books WHERE id=? AND draft_expires_at IS NULL').get(bookId)) return;
    const row = this.read(bookId, 'detail', id)[0];
    return row && row.content !== undefined ? { ...row, content: row.content } : undefined;
  }

  // Alternate between the ends of the collection, then bisect each remaining
  // interval. A short prompt still gets text from both early and late material.
  openingChunks(bookId: string, sources: BookSource[], ids?: string[]) {
    const allowed = ids && new Set(ids);
    const pool = allowed ? sources.filter(s => allowed.has(s.id)) : sources;
    if (!pool.length) return [];
    const ordered = [pool[0]!];
    if (pool.length > 1) ordered.push(pool.at(-1)!);
    const intervals: [number, number][] = [[1, pool.length - 2]];
    for (const [start, end] of intervals) {
      if (start > end || ordered.length === 24) continue;
      const middle = Math.floor((start + end) / 2);
      ordered.push(pool[middle]!);
      intervals.push([start, middle - 1], [middle + 1, end]);
    }
    const lookup = this.db.prepare(
      'SELECT text, page_num, line_start, line_end, heading FROM source_chunks WHERE book_id=? AND source_id=? AND chunk_index=?');
    const hits = [];
    let active = ordered;
    for (let chunkIndex = 0; active.length && hits.length < 24; chunkIndex++) {
      const next: BookSource[] = [];
      for (const source of active) {
        const row = lookup.get(bookId, source.id, chunkIndex);
        if (!row) continue;
        next.push(source);
        hits.push({
          sourceId: source.id, sourceTitle: source.title, sourceKind: source.kind, sourceOrigin: source.origin,
          chunkIndex, text: String(row.text),
          ...(row.page_num ? { pageNum: Number(row.page_num) } : {}),
          ...(row.line_start ? { lineStart: Number(row.line_start) } : {}),
          ...(row.line_end ? { lineEnd: Number(row.line_end) } : {}),
          ...(row.heading ? { heading: String(row.heading) } : {}),
        });
        if (hits.length === 24) break;
      }
      active = next;
    }
    return hits;
  }

  startOrExtend(id: string | undefined, now: number): string {
    if (id) {
      const update = this.db.prepare('UPDATE books SET draft_expires_at=? WHERE id=? AND draft_expires_at>?')
        .run(now + DRAFT_TTL_MS, id, now);
      if (!update.changes) throw new SourceDraftError('draft_expired');
      return id;
    }
    const key = 'book_' + randomUUID().replace(/-/g, '');
    const stamp = new Date(now).toISOString();
    this.db.prepare("INSERT INTO books (id,title,overview,created_at,updated_at,draft_expires_at) VALUES (?,'','',?,?,?)")
      .run(key, stamp, stamp, now + DRAFT_TTL_MS);
    return key;
  }

  checkRoom(id: string, provenance: BookSource['provenance'] = 'user'): void {
    const isUser = provenance === 'user';
    const total = this.db.prepare(`SELECT count(*) AS n FROM sources WHERE book_id = ? AND provenance ${isUser ? '=' : '<>'} 'user'`).get(id);
    const limit = isUser ? MAX_SOURCES_PER_BOOK : MAX_AUTO_SOURCES_PER_BOOK;
    if (Number(total?.n) >= limit) throw new Error(`每本书最多放 ${limit} 份${isUser ? '用户' : '自动'}资料，请减少后再试。`);
  }

  listDraft(id: string, projection: 'summary' | 'outline' = 'summary'): BookSource[] {
    if (!this.db.prepare('SELECT 1 FROM books WHERE id=? AND draft_expires_at>?').get(id, Date.now())) {
      throw new SourceDraftError('draft_expired');
    }
    return this.read(id, projection);
  }

  checkDraft(draft: SourceDraft, projection: 'summary' | 'outline'): BookSource[] {
    const sources = this.listDraft(draft.id, projection);
    if (sources.length !== draft.sourceIds.length || sources.some((s, i) => s.id !== draft.sourceIds[i])) {
      throw new SourceDraftError('draft_changed');
    }
    return sources;
  }

  removeFromDraft(batch: string, id: string): void {
    this.startOrExtend(batch, Date.now());
    this.db.prepare('DELETE FROM source_chunks_fts WHERE book_id=? AND source_id=?').run(batch, id);
    this.db.prepare('DELETE FROM sources WHERE book_id=? AND id=?').run(batch, id);
  }

  expire(now: number): void {
    const expired = this.db.prepare('SELECT id FROM books WHERE draft_expires_at <= ?').all(now);
    for (const row of expired) {
      this.db.prepare('DELETE FROM source_chunks_fts WHERE book_id=?').run(row.id!);
      this.db.prepare('DELETE FROM books WHERE id=? AND draft_expires_at <= ?').run(row.id!, now);
    }
  }
}
