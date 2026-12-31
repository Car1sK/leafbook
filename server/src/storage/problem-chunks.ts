import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { ChunkReader, ChunkRow } from '../ai/numbered-recall.js';
import { MAX_AUTO_SOURCES_PER_BOOK, MAX_SOURCES_PER_BOOK } from '../source-limits.js';

const maxDocuments = MAX_SOURCES_PER_BOOK + MAX_AUTO_SOURCES_PER_BOOK;
const maxBytes = 16 * 1024 * 1024;
// A normal two-million-character source fits, but a file with tens of
// thousands of tiny chunks must not monopolize the cache.
const maxDocumentBytes = 5 * 1024 * 1024;
const select = 'SELECT chunk_index,page_num,line_start,line_end,text FROM source_chunks WHERE book_id=? AND source_id=? AND ';

type CachedDocument = {
  key: string;
  token: number | bigint;
  version: number;
  rows: ChunkRow[];
  bytes: number;
  complete: boolean;
};

// Range lookups use stored indices, which need not be dense.
function lowerBound(rows: ChunkRow[], first: number) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid]!.chunkIndex < first) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class ProblemChunks {
  private readonly documents = new Map<string, CachedDocument>();
  private used = 0;
  private readonly watch: StatementSync;
  private readonly forget: StatementSync;
  private readonly valid: StatementSync;
  private readonly version: StatementSync;

  constructor(private readonly db: DatabaseSync) {
    // Only watch cached documents. Local changes (including cascades) remove
    // the token in the writer's transaction. Other connections advance
    // data_version. Progress checkpoints and embedding fills leave text intact.
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS problem_documents (
        token INTEGER PRIMARY KEY AUTOINCREMENT, book_id TEXT, source_id TEXT, UNIQUE(book_id,source_id)
      );
      CREATE TEMP TRIGGER IF NOT EXISTS problem_insert AFTER INSERT ON main.source_chunks
      BEGIN DELETE FROM problem_documents WHERE book_id=new.book_id AND source_id=new.source_id; END;
      CREATE TEMP TRIGGER IF NOT EXISTS problem_delete AFTER DELETE ON main.source_chunks
      BEGIN DELETE FROM problem_documents WHERE book_id=old.book_id AND source_id=old.source_id; END;
      CREATE TEMP TRIGGER IF NOT EXISTS problem_update
      AFTER UPDATE OF book_id,source_id,chunk_index,page_num,line_start,line_end,text ON main.source_chunks
      BEGIN
        DELETE FROM problem_documents WHERE book_id=old.book_id AND source_id=old.source_id;
        DELETE FROM problem_documents WHERE book_id=new.book_id AND source_id=new.source_id;
      END;
    `);
    this.watch = db.prepare('INSERT OR REPLACE INTO problem_documents(book_id,source_id) VALUES(?,?)');
    this.forget = db.prepare('DELETE FROM problem_documents WHERE token=?');
    this.valid = db.prepare(`SELECT data_version FROM pragma_data_version
      WHERE EXISTS (SELECT 1 FROM problem_documents WHERE token=?)`);
    this.version = db.prepare('PRAGMA main.data_version');
  }

  private discard(doc: CachedDocument) {
    this.documents.delete(doc.key);
    this.used -= doc.bytes;
    if (!doc.complete) doc.rows.length = 0;
    this.forget.run(doc.token);
  }

  private remember(doc: CachedDocument, row: ChunkRow) {
    // Charge UTF-16 storage and per-row objects even for tiny/empty chunks.
    const bytes = 2 * row.text.length + 128;
    if (doc.bytes + bytes > maxDocumentBytes) {
      this.discard(doc);
      return;
    }
    while (this.used + bytes > maxBytes || this.documents.size > maxDocuments) {
      const oldest = this.documents.values().next().value!;
      this.discard(oldest);
      if (oldest === doc) return;
    }
    doc.rows.push(row);
    doc.bytes += bytes;
    this.used += bytes;
  }

  reader(book: string): ChunkReader {
    return {
      cacheKey: id => {
        if (this.db.isTransaction) return;
        const doc = this.documents.get(JSON.stringify([book,id]));
        if (doc?.complete && this.valid.get(doc.token)?.data_version === doc.version) return doc;
      },
      scan: (id, pages) => this.read(book, id, undefined, undefined, pages),
      range: (id, first, last) => this.read(book, id, first, last),
    };
  }

  private *read(book: string, id: string, first?: number, last?: number, pages?: Set<number>) {
    const key = JSON.stringify([book, id]);
    const cached = this.db.isTransaction ? undefined : this.documents.get(key);
    if (cached?.complete) {
      if (this.valid.get(cached.token)?.data_version === cached.version) {
        this.documents.delete(key);
        this.documents.set(key, cached);
        const rows = cached.rows;
        for (let i = first === undefined ? 0 : lowerBound(rows, first); i < rows.length; i++) {
          const row = rows[i]!;
          if (last !== undefined && row.chunkIndex > last) break;
          if (!pages || (row.pageNum !== undefined && pages.has(row.pageNum))) yield { ...row };
        }
        return;
      }
      this.discard(cached);
    }

    // Keep page and interval reads selective. Only a complete unfiltered
    // scan can serve the next exercise group or a later evidence lookup.
    let doc: CachedDocument | undefined;
    if (!pages && first === undefined && !this.db.isTransaction && !this.documents.has(key)) {
      doc = {
        key, token: this.watch.run(book, id).lastInsertRowid, version: Number(this.version.get()!.data_version),
        rows: [], bytes: 0, complete: false,
      };
      this.documents.set(key, doc);
    }
    try {
      const rows = pages
        ? this.db.prepare(select + 'page_num IN (SELECT value FROM json_each(?)) ORDER BY chunk_index')
            .iterate(book, id, JSON.stringify([...pages]))
        : this.db.prepare(select + 'chunk_index BETWEEN ? AND ? ORDER BY chunk_index')
            .iterate(book, id, first ?? 0, last ?? Number.MAX_SAFE_INTEGER);
      for (const r of rows) {
        const row = {
          chunkIndex: Number(r.chunk_index), pageNum: r.page_num ? Number(r.page_num) : undefined,
          lineStart: Number(r.line_start), lineEnd: Number(r.line_end), text: String(r.text),
        };
        if (doc && this.documents.get(key) === doc) {
          this.remember(doc, row);
          yield { ...row };
        } else yield row;
      }
      if (doc && doc.rows.length) doc.complete = true;
    } finally {
      if (doc && !doc.complete && this.documents.get(key) === doc) this.discard(doc);
    }
  }
}
