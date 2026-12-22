import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { spreadIndexes } from '../ai/source-chunks.js';
import { figureNotice, figureText } from '../shared/page-text.js';
import type { ExternalSourceChunkHit as Hit } from '../ai/source-context.js';

type Matrix = {
  data: Float32Array;
  // 0 absent, 1 native text, 2 figure. Keep one byte per row.
  present: Uint8Array;
  ready?: Promise<void>;
  users: number;
};
type Source = { id: string; size: number; pending: boolean; matrix?: Matrix };
type Scope = { bookId: string; sources: Map<string, Source>; cancelled: boolean };
type Candidate = { sourceId: string; chunkIndex: number; score: number };
const pageSize = 512;
const key = (book: string, id: string) => JSON.stringify([book, id]);
const bytes = (m: Matrix) => m.data.byteLength + m.present.byteLength;

function vector(value: unknown, width: number) {
  const blob = value as Uint8Array | null;
  if (blob?.byteLength === width * 4) return new Float32Array(blob.buffer, blob.byteOffset, width);
}

// Passage embeddings blend two vectors, so their norms need not be one.
export function cosine(q: Float32Array, v: Float32Array | undefined) {
  if (!v || v.length !== q.length) return undefined;
  let dot = 0,
    a = 0,
    b = 0;
  for (let j = 0; j < q.length; j++) {
    dot += q[j]! * v[j]!;
    a += q[j]! ** 2;
    b += v[j]! ** 2;
  }
  const value = dot / Math.sqrt(a * b);
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : undefined;
}

// Stable ties follow SQLite's source_id, chunk_index order in both scan paths.
function score(
  queries: Float32Array[],
  best: Candidate[][],
  limit: number,
  sourceId: string,
  chunkIndex: number,
  data: Float32Array,
  offset: number,
) {
  for (let i = 0; i < queries.length; i++) {
    const q = queries[i]!;
    let value = 0;
    for (let j = 0; j < q.length; j++) value += q[j]! * data[offset + j]!;
    const top = best[i]!;
    if (!Number.isFinite(value) || (top.length === limit && value <= top[limit - 1]!.score)) continue;
    let pos = top.length;
    while (pos && top[pos - 1]!.score < value) pos--;
    top.splice(pos, 0, { sourceId, chunkIndex, score: value });
    if (top.length > limit) top.pop();
  }
}

export class SemanticCache {
  private entries = new Map<string, Matrix>();
  private used = 0;
  private rowsSinceYield = 0;
  private scans = new Set<Scope>();
  private dataVersion: StatementSync;
  private version: number;
  private changes: StatementSync;
  private read: StatementSync;
  private page: StatementSync;

  constructor(
    private db: DatabaseSync,
    private budget: number,
  ) {
    // Connection-local markers roll back with the source transaction, including
    // cascading deletions. A NULL -> vector fill only extends an uncached source.
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS semantic_changes (
        book_id TEXT, source_id TEXT, PRIMARY KEY(book_id,source_id)
      ) WITHOUT ROWID;
      CREATE TEMP TRIGGER IF NOT EXISTS semantic_insert AFTER INSERT ON main.source_chunks
      BEGIN INSERT OR IGNORE INTO semantic_changes VALUES(new.book_id,new.source_id); END;
      CREATE TEMP TRIGGER IF NOT EXISTS semantic_delete AFTER DELETE ON main.source_chunks
      BEGIN INSERT OR IGNORE INTO semantic_changes VALUES(old.book_id,old.source_id); END;
      CREATE TEMP TRIGGER IF NOT EXISTS semantic_update AFTER UPDATE ON main.source_chunks
      WHEN old.e5_v1 IS NOT NULL OR old.text!=new.text OR old.chunk_index!=new.chunk_index
           OR old.book_id!=new.book_id OR old.source_id!=new.source_id
      BEGIN
        INSERT OR IGNORE INTO semantic_changes VALUES(old.book_id,old.source_id);
        INSERT OR IGNORE INTO semantic_changes VALUES(new.book_id,new.source_id);
      END;
      CREATE TEMP TRIGGER IF NOT EXISTS semantic_kind AFTER UPDATE OF kind ON main.sources
      BEGIN INSERT OR IGNORE INTO semantic_changes VALUES(old.book_id,old.id); END;
    `);
    this.dataVersion = db.prepare('PRAGMA main.data_version');
    this.version = Number(this.dataVersion.get()!.data_version);
    this.changes = db.prepare('DELETE FROM semantic_changes RETURNING book_id,source_id');
    this.read = db.prepare(
      'SELECT e5_v1 FROM source_chunks WHERE book_id=? AND source_id=? AND chunk_index=?',
    );
    this.page =
      db.prepare(`SELECT chunk_index,e5_v1,substr(text,1,${figureNotice.length}) AS prefix FROM source_chunks
      WHERE book_id=? AND source_id=? AND chunk_index>? ORDER BY chunk_index LIMIT ${pageSize}`);
  }

  clear() {
    for (const scope of this.scans) scope.cancelled = true;
    for (const matrix of this.entries.values()) if (!matrix.users) this.used -= bytes(matrix);
    this.entries.clear();
  }

  private sync() {
    // Neither the new vectors nor their markers are durable until COMMIT.
    if (this.db.isTransaction) {
      this.clear();
      return false;
    }
    // Only commits from other connections advance data_version. Their writes
    // bypass our TEMP triggers, so the affected source IDs are unknown.
    const version = Number(this.dataVersion.get()!.data_version);
    if (version !== this.version) {
      this.clear();
      this.version = version;
    }
    for (const row of this.changes.all()) {
      const bookId = String(row.book_id),
        id = String(row.source_id);
      const k = key(bookId, id);
      const matrix = this.entries.get(k);
      if (matrix && !matrix.users) this.used -= bytes(matrix);
      this.entries.delete(k);
      for (const scope of this.scans) {
        if (scope.bookId === bookId && scope.sources.has(id)) scope.cancelled = true;
      }
    }
    return true;
  }

  private current(scope: Scope) {
    if (!scope.cancelled) this.sync();
    return !scope.cancelled;
  }

  // Charge a matrix before loading it. Simultaneous searches share its load
  // and pin it until the last reader releases it, even after invalidation.
  private acquire(book: string, src: Source, width: number) {
    if (!src.size || src.pending) return;
    const k = key(book, src.id);
    let m = this.entries.get(k);
    if (m) {
      if (m.data.length !== src.size * width || m.present.length !== src.size) return;
      this.entries.delete(k);
    } else {
      const size = src.size * (width * 4 + 1);
      if (size > this.budget) return;
      for (const [oldKey, old] of this.entries) {
        if (this.used + size <= this.budget) break;
        if (old.users) continue;
        this.entries.delete(oldKey);
        this.used -= bytes(old);
      }
      if (this.used + size > this.budget) return;
      this.used += size;
      const data = new Float32Array(src.size * width);
      const present = new Uint8Array(src.size);
      m = { data, present, users: 0 };
      m.ready = this.stream(
        book,
        src.id,
        width,
        () => this.entries.get(k) === m,
        (i, v, figure) => {
          data.set(v, i * width);
          present[i] = figure ? 2 : 1;
        },
      );
    }
    this.entries.set(k, m);
    m.users++;
    src.matrix = m;
    return m.ready;
  }

  private async stream(
    book: string,
    id: string,
    width: number,
    active: () => boolean,
    visit: (index: number, v: Float32Array, figure: boolean) => void,
  ) {
    let index = -1;
    for (;;) {
      const rows = this.page.all(book, id, index);
      for (const row of rows) {
        index = Number(row.chunk_index);
        const v = vector(row.e5_v1, width);
        if (v) visit(index, v, figureText(String(row.prefix)));
      }
      // Several short documents can cost as much as one long one.
      this.rowsSinceYield += rows.length;
      if (this.rowsSinceYield >= pageSize) {
        this.rowsSinceYield = 0;
        await yieldTurn();
        if (!active()) return;
        this.sync();
        if (!active()) return;
      }
      if (rows.length < pageSize) return;
    }
  }

  private lookup(book: string, src: Source, index: number, width: number) {
    const m = src.matrix;
    if (!m) return vector(this.read.get(book, src.id, index)?.e5_v1, width);
    if (m.present[index]) return m.data.subarray(index * width, (index + 1) * width);
  }

  // Sample in the caller's source order, across the entire selected collection.
  private center(scope: Scope, ids: string[], queries: Float32Array[]) {
    const mean = new Float32Array(queries[0]!.length);
    let count = 0;
    const books = spreadIndexes(ids.length, 64);
    for (const pos of books) {
      const src = scope.sources.get(ids[pos]!)!;
      for (const index of spreadIndexes(src.size, Math.floor(256 / books.length))) {
        const v = this.lookup(scope.bookId, src, index, mean.length);
        if (!v) continue;
        for (let j = 0; j < mean.length; j++) mean[j] = mean[j]! + v[j]!;
        count++;
      }
    }
    if (count < 8) return queries;
    return queries.map((q) => q.map((x, j) => x - (0.9 * mean[j]!) / count));
  }

  async rank(
    bookId: string,
    ids: string[],
    queries: Float32Array[],
    limit: number,
    finish: (best: Candidate[][]) => Hit[][],
  ) {
    if (!this.sync()) return;
    const sources = new Map<string, Source>();
    const rows = this.db
      .prepare(
        `
      SELECT id,
        (SELECT max(chunk_index)+1 FROM source_chunks WHERE book_id=s.book_id AND source_id=s.id) AS n,
        EXISTS(SELECT 1 FROM source_chunks WHERE book_id=s.book_id AND source_id=s.id AND e5_v1 IS NULL) AS pending
      FROM sources s WHERE book_id=? AND kind!='local-file' AND id IN (${ids.map(() => '?')}) ORDER BY id
    `,
      )
      .all(bookId, ...ids);
    for (const row of rows) {
      const id = String(row.id);
      sources.set(id, { id, size: Number(row.n), pending: !!row.pending });
    }
    if (!sources.size) return;
    const scope = { bookId, sources, cancelled: false };
    this.scans.add(scope);
    const width = queries[0]!.length;
    try {
      for (const src of sources.values()) {
        const loading = this.acquire(bookId, src, width);
        if (loading) {
          await loading;
          if (!this.current(scope)) return;
          src.matrix!.ready = undefined;
        }
      }
      const centered = this.center(
        scope,
        ids.filter((id) => sources.has(id)),
        queries,
      );
      const best = queries.map(() => [] as Candidate[]);
      // Do not let repeated chart labels consume all candidates before the
      // native passages are even read. The same bounds apply in both paths.
      const charts = queries.map(() => [] as Candidate[]);
      let nextYield = performance.now() + 6;
      for (const src of sources.values()) {
        const m = src.matrix;
        if (!m) {
          await this.stream(
            bookId,
            src.id,
            width,
            () => !scope.cancelled,
            (i, v, figure) => score(centered, figure ? charts : best, limit, src.id, i, v, 0),
          );
          if (!this.current(scope)) return;
          continue;
        }
        for (let i = 0; i < src.size; i++) {
          if (m.present[i])
            score(centered, m.present[i] === 2 ? charts : best, limit, src.id, i, m.data, i * width);
          if (i % 256 === 0 && performance.now() >= nextYield) {
            await yieldTurn();
            if (!this.current(scope)) return;
            nextYield = performance.now() + 6;
          }
        }
      }
      const hits = finish(best.map((body, i) => body.concat(charts[i]!)));
      const bestCosines = hits.map(([first], i) => {
        if (!first) return undefined;
        const v = this.lookup(bookId, sources.get(first.sourceId)!, first.chunkIndex, width);
        return cosine(queries[i]!, v);
      });
      if (this.current(scope))
        return { hits, vectors: queries, bestCosines, pending: rows.some((r) => r.pending) };
    } finally {
      this.scans.delete(scope);
      for (const src of sources.values()) {
        const m = src.matrix;
        if (!m) continue;
        m.users--;
        if (!m.users && this.entries.get(key(bookId, src.id)) !== m) this.used -= bytes(m);
      }
    }
  }
}
