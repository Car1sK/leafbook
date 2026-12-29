import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { numberedSpans, type ChunkReader } from '../ai/numbered-recall.js';
import {figurePages, searchText, searchSources} from './source-figures.js';
import { spreadIndexes } from '../ai/source-chunks.js';
import { planningText } from '../ai/review-boundary.js';
import { containsQuestion } from '../ai/review-materials.js';
import type { ReviewIndex } from '../ai/review-evidence.js';
import { sourceTitle } from '../ai/source-name.js';
import { sourceLimitError } from '../ai/source-text.js';
import { uiText } from '../languages.js';
import { sourceMetaWithSkeleton } from '../ai/source-skeleton.js';
import { MAX_AUTO_SOURCES_PER_BOOK, MAX_SOURCES_PER_BOOK, MAX_SOURCE_CHARS } from '../source-limits.js';
import type { OriginalFormat } from '../shared/document-format.js';
import type { Book, BookSource, BookSourceMeta, SourceDocument, SourceDraft, SourceIndexStatus } from '../types.js';
import { originalBytes } from './source-originals.js';
import { isPaged, SourcePageChecks } from './source-page-check.js';

export class SourceDraftError extends Error {
  constructor(readonly code: 'draft_changed' | 'draft_expired') {
    super(code === 'draft_changed'
      ? uiText('这批资料已变化，请核对最新清单后再建书。', 'The sources have changed. Review the updated list before creating the book.')
      : uiText('这批资料已用于建书或已过期，请重新选择文件。', 'These sources have already been used to create a book or have expired. Select the files again.'));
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
  if (input.origin?.includes('\0') && input.kind !== 'file') throw new Error(uiText('资料来源地址包含无效字符，请重新选择。',
    'The source address contains invalid characters. Select the source again.'));
  const origin = input.origin?.replaceAll('\0', '').trim();
  const meta = cleanSummary(input.meta);
  const content = input.kind === 'local-file' ? input.content.trimEnd() : input.content.trim();
  if (!content.trim()) throw new Error(uiText('参考资料正文不能为空。', 'The source must contain text.'));
  if (input.kind !== 'local-file' && content.length > MAX_SOURCE_CHARS + 2000) {
    throw new Error(uiText('单份资料文字超过 200 万字，请拆分后导入。',
      'This source exceeds the 2 million character limit. Split it into smaller files before importing.'));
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
  readonly pageChecks: SourcePageChecks;

  constructor(private readonly db: DatabaseSync) {
    this.pageChecks = new SourcePageChecks(db);
  }

  // A single bounded query per open side panel, without loading the book,
  // originals, embeddings, excerpts or any credentials.
  indexStatus(bookId: string, semantic: boolean, canRead: (digest: string) => boolean): SourceIndexStatus[] {
    const rows = this.db.prepare(`
      SELECT s.id,s.kind,l.digest,f.digest AS indexed,pc.report,
        EXISTS(SELECT 1 FROM source_chunks c WHERE c.book_id=s.book_id AND c.source_id=s.id) AS present,
        EXISTS(SELECT 1 FROM source_chunks c WHERE c.book_id=s.book_id AND c.source_id=s.id AND c.e5_v1 IS NULL) AS pending
      FROM sources s JOIN books b ON b.id=s.book_id AND b.draft_expires_at IS NULL
      LEFT JOIN source_pdf_links l ON l.book_id=s.book_id AND l.source_id=s.id
      LEFT JOIN source_figures f ON f.book_id=s.book_id AND f.source_id=s.id
      LEFT JOIN source_page_checks pc ON pc.book_id=s.book_id AND pc.source_id=s.id
      WHERE s.book_id=? ORDER BY s.added_at,s.rowid
    `).all(bookId);
    return rows.map(r=>({
      id:String(r.id),
      semantic: !r.present ? 'empty' : !semantic || r.kind === 'local-file' ? 'keywords' : r.pending ? 'building' : 'ready',
      figures: !r.digest ? undefined : r.indexed === r.digest ? 'ready' : canRead(String(r.digest)) ? 'reading' : 'unavailable',
      pageCheck:r.report ? JSON.parse(String(r.report)) : undefined,
    }));
  }

  read(bookId: string, projection: SourceProjection | 'detail', id?: string): BookSource[] {
    const body = projection === 'full' || projection === 'detail' ? 'content,' : '';
    const meta = projection === 'summary'
      ? "CASE WHEN json_valid(meta_json) THEN json_remove(meta_json, '$.skeletonSummary') END"
      : 'meta_json';
    // Only reader requests need the local file size. Planning, grounding and exports use extracted text.
    const reader = projection === 'summary' || projection === 'detail';
    const original = reader ? 'l.format, l.size,' : '';
    const links = reader ? 'LEFT JOIN source_pdf_links l ON l.book_id=sources.book_id AND l.source_id=sources.id' : '';
    const checks = projection === 'outline' ? '' :
      'LEFT JOIN source_page_checks pc ON pc.book_id=sources.book_id AND pc.source_id=sources.id';
    // node:sqlite truncates strings at NUL. Only read the affected labels as
    // bytes, so old titles can be recovered without touching the book on disk.
    const stmt = this.db.prepare(`SELECT id, kind,
      CASE WHEN instr(title,char(0))>0 THEN CAST(title AS BLOB) ELSE title END AS title,
      CASE WHEN instr(origin,char(0))>0 THEN CAST(origin AS BLOB) ELSE origin END AS origin, ${body} ${original} char_count AS charCount,
      ${meta} AS metadata, ${checks ? 'pc.report,' : ''} added_at AS addedAt, provenance FROM sources ${links} ${checks}
      WHERE sources.book_id = ? ${id === undefined ? '' : 'AND id = ?'} ORDER BY added_at ASC, sources.rowid ASC`);
    const rows = stmt.all(bookId, ...(id === undefined ? [] : [id])) as unknown as
      (Omit<BookSource, 'meta' | 'title' | 'origin'> & {
        title: string | Uint8Array; origin?: string | Uint8Array | null; metadata: string | null;
        format?: OriginalFormat | null; size?: number | null; report?: string | null;
      })[];
    const legacyBody = projection === 'outline'
      ? this.db.prepare('SELECT content FROM sources WHERE book_id=? AND id=?') : undefined;
    const sources = rows.map(({metadata, title, origin: rawOrigin, format, size, report, ...fields}): BookSource => {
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
        ...(report ? { pageCheck: JSON.parse(report) } : {}),
        ...(origin ? { origin } : {}), ...(info ? {meta: info} : {}) };
    });
    if (checks) this.pageChecks.record(bookId, sources.filter(s => !s.pageCheck && isPaged(s)));
    return sources;
  }

  // Short notices and problem sheets fit locally. For large books consult the existing index
  // for buried scope declarations instead of loading every document body into the planner.
  forSearch(bookId:string,id:string) {
    return this.read(bookId,'full',id).map(s=>{
      const content=searchText(this.db,bookId,id,s.content!);
      return {...s,content,charCount:content.length};
    });
  }

  forReview(bookId: string, sources: BookSource[]) {
    sources = searchSources(this.db, bookId, sources);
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
        return { ...source, content: searchText(this.db,bookId,source.id,String(small.get(bookId, source.id)?.content ?? '')) };
      // HTML exported as text often has CSS rather than course headings in its
      // cached summary. Rebuild just the headings, never send the full file.
      if (/<(?:!doctype\s+html|html\b|style\b)/i.test(source.meta?.skeletonSummary ?? '')) {
        const plain = planningText(String(small.get(bookId,source.id)?.content ?? ''));
        const headings = plain.split('\n').filter(line => /^#{1,3}\s/.test(line));
        if (headings.length) source = {...source, meta:{...source.meta, skeletonSummary:headings.join('\n').slice(0,4500)}};
      }
      const extra = extracts.get(source.id);
      return extra ? { ...source, reviewExcerpt: extra.join('\n') } : source;
    });
  }

  // Only for a chapter lookup. Walk the stored page boundaries instead of
  // the book-wide, clipped outline. A preview is a search hint, never evidence.
  reviewPreview(bookId: string, id: string, budget: number): string {
    if (budget < 38) return '';
    const rows = this.db.prepare(
      'SELECT page_num, line_start, substr(text,1,240) AS preview FROM source_chunks WHERE book_id=? AND source_id=? ORDER BY chunk_index'
    ).iterate(bookId, id);
    const entries: string[] = [];
    let previous: number | undefined;
    for (const row of rows) {
      const page = Number(row.page_num);
      if (page && page === previous) continue;
      const text = String(row.preview).replace(/^#{1,6}\s+/gm,'').replace(/\s+/g,' ').trim();
      if (!text || text.includes('未提取到可选中文字')) continue;
      previous = page;
      entries.push((page ? 'p.'+page : 'L'+row.line_start)+' '+text);
    }
    const take = Math.min(entries.length, Math.floor(budget / 38));
    if (!take) return '';
    const width = Math.floor(budget / take) - 1;
    return spreadIndexes(entries.length, take).sort((a,b)=>a-b).map(i => entries[i]!.slice(0,width)).join('\n');
  }

  chunks(bookId: string): ChunkReader {
    const sql = 'SELECT chunk_index, page_num, line_start, line_end, text FROM source_chunks WHERE book_id=? AND source_id=? AND ';
    const interval = this.db.prepare(sql + 'chunk_index BETWEEN ? AND ? ORDER BY chunk_index');
    const onPages = this.db.prepare(sql + 'page_num IN (SELECT value FROM json_each(?)) ORDER BY chunk_index');
    function* range(id:string, first:number, last:number, pages?:Set<number>) {
      const rows = pages ? onPages.iterate(bookId,id,JSON.stringify([...pages])) : interval.iterate(bookId,id,first,last);
      for(const r of rows) yield {
        chunkIndex:Number(r.chunk_index),pageNum:r.page_num?Number(r.page_num):undefined,
        lineStart:Number(r.line_start),lineEnd:Number(r.line_end),text:String(r.text),
      };
    }
    return {range,scan:(id,pages)=>range(id,0,Number.MAX_SAFE_INTEGER,pages)};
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
      problems: (doc,wanted)=>numberedSpans(doc,wanted,this.chunks(bookId)),
      read: id => this.forSearch(bookId,id)[0],
      opening: id => String(opening.get(bookId, id)?.intro ?? ''),
      locate: (q, doc) => {
        if (!q.lineStart && !q.pageNum) return;
        const chunks = q.lineStart && !q.pageNum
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
      neighbor: (hit, offset) => {
        const row = neighbor.get(bookId, hit.sourceId, hit.chunkIndex + offset);
        if (row) return { ...hit, ...location(row) };
      },
    };
  }

  readOne(bookId: string, id: string): SourceDocument | undefined {
    if (!this.db.prepare('SELECT 1 FROM books WHERE id=? AND draft_expires_at IS NULL').get(bookId)) return;
    const row = this.read(bookId, 'detail', id)[0];
    const figures=figurePages(this.db,bookId,id);
    return row && row.content !== undefined ? { ...row, content: row.content, ...(figures.length?{figures}:{}) } : undefined;
  }

  // Spread the fallback over documents AND their contents. Do not infer
  // that the first few slides represent the entire chapter.
  sampleChunks(bookId: string, sources: BookSource[], ids?: string[]) {
    const allowed = ids && new Set(ids);
    const pool = allowed ? sources.filter(s => allowed.has(s.id)) : sources;
    const limit = 48;
    const count = this.db.prepare('SELECT max(chunk_index)+1 AS n FROM source_chunks WHERE book_id=? AND source_id=?');
    const ordered = spreadIndexes(pool.length, limit).map(i => {
      const source = pool[i]!;
      return { source, order: spreadIndexes(Number(count.get(bookId, source.id)?.n), limit) };
    });
    const lookup = this.db.prepare(
      'SELECT text, page_num, line_start, line_end, heading FROM source_chunks WHERE book_id=? AND source_id=? AND chunk_index=?');
    const hits = [];
    for (let i = 0; i < limit && hits.length < limit; i++) {
      for (const { source, order } of ordered) {
        const chunkIndex = order[i];
        if (chunkIndex === undefined) continue;
        const row = lookup.get(bookId, source.id, chunkIndex);
        if (!row) continue;
        hits.push({
          sourceId: source.id, sourceTitle: source.title, sourceKind: source.kind, sourceOrigin: source.origin,
          chunkIndex, text: String(row.text),
          ...(row.page_num ? { pageNum: Number(row.page_num) } : {}),
          ...(row.line_start ? { lineStart: Number(row.line_start) } : {}),
          ...(row.line_end ? { lineEnd: Number(row.line_end) } : {}),
          ...(row.heading ? { heading: String(row.heading) } : {}),
        });
        if (hits.length === limit) break;
      }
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
    if (Number(total?.n) >= limit) throw sourceLimitError(limit, isUser);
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
