import type { DatabaseSync } from 'node:sqlite';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { figureText, hasBodyLine, passageText } from '../shared/page-text.js';
import { headingTerms } from '../shared/search-terms.js';
import { SemanticCache } from './semantic-cache.js';
import { spreadIndexes } from '../ai/source-chunks.js';
import type { Encoder } from '../ai/semantic-encoder.js';
import type { ExternalSourceChunkHit as Hit } from '../ai/source-context.js';
import type { BookSource } from '../types.js';

// One row owns both text and embedding. Deleting/replacing chunks invalidates
// the vectors atomically. A late worker result must still match the exact text.
const batch = 12;
const slots = (ids: unknown[]) => ids.map(() => '?').join(',');
const eligible = `EXISTS (SELECT 1 FROM sources s WHERE s.book_id=source_chunks.book_id
  AND s.id=source_chunks.source_id AND s.kind!='local-file')`;
type Row = { book_id: string; source_id: string; chunk_index: number; text: string };
type Request = { bookId: string; ids: string[]; firstPass: string[]; ready: () => void; needFirst: boolean };
type Signals = {
  hits: Hit[][];
  vectors: Float32Array[];
  bestCosines: (number | undefined)[];
  pending: boolean;
};

function empty(pending = false): Signals {
  return { hits: [], vectors: [], bestCosines: [], pending };
}

export class SemanticIndex {
  private stopped = false;
  private active?: Promise<void>;
  private priority = new Set<Request>();
  private warmup?: Request;
  private readonly cache?: SemanticCache;

  get available() {
    return !!this.encoder && !this.stopped;
  }

  constructor(
    private db: DatabaseSync,
    private encoder?: Encoder,
    cacheBytes = 24 * 1024 * 1024,
  ) {
    if (!encoder) return;
    this.cache = new SemanticCache(db, cacheBytes);
    this.schedule();
  }

  close() {
    this.stopped = true;
    for (const request of this.priority) request.ready();
    this.priority.clear();
    this.warmup = undefined;
    this.cache?.clear();
    this.encoder?.close?.();
  }

  // Start loading the CPU model during the optional remote translation.
  // Keep the actual query and its translations in one inference batch.
  prepareQuery() {
    if (!this.available) return;
    try {
      this.encoder?.prepare?.();
    } catch {
      this.disable();
    }
  }

  private disable() {
    if (this.stopped) return;
    console.warn('[LeafBook] 本地语义模型不可用，仍可按关键词、标题和原页查找资料。');
    this.close();
  }

  schedule() {
    if (this.stopped || !this.encoder) return;
    this.active ??= yieldTurn()
      .then(() => this.populate())
      .catch(() => this.disable())
      .finally(() => {
        this.active = undefined;
      });
  }

  private async populate() {
    if (this.stopped || !this.encoder) return;
    const save = this.db.prepare(
      'UPDATE source_chunks SET e5_v1=? WHERE book_id=? AND source_id=? AND chunk_index=? AND text=? ' +
        'AND e5_v1 IS NULL AND ' +
        eligible,
    );
    let pending: { bookId: string; sourceId: string; order: number[] } | undefined;
    const missing = this.db.prepare(
      'SELECT chunk_index FROM source_chunks WHERE book_id=? AND source_id=? AND e5_v1 IS NULL ORDER BY chunk_index',
    );
    const nextFile = this.db.prepare(
      'SELECT book_id,source_id FROM source_chunks WHERE book_id=? AND source_id=? AND e5_v1 IS NULL AND ' +
        eligible +
        ' LIMIT 1',
    );
    while (!this.stopped) {
      const scope = this.priority.values().next().value ?? this.warmup;
      if (
        scope?.firstPass.length ||
        !pending?.order.length ||
        (scope && (scope.bookId !== pending.bookId || !scope.ids.includes(pending.sourceId)))
      ) {
        const filter = scope ? ' AND sc.book_id=? AND sc.source_id IN (' + slots(scope.ids) + ')' : '';
        // While a reader waits, give each selected file one spread-out
        // batch before filling the rest of a single long document.
        let doc;
        while (scope?.firstPass.length && !doc) doc = nextFile.get(scope.bookId, scope.firstPass.pop()!);
        if (scope && scope === this.warmup && !scope.firstPass.length) {
          this.warmup = undefined;
          if (!doc) continue;
        }
        doc ??= this.db
          .prepare(
            'SELECT sc.book_id,sc.source_id FROM source_chunks sc JOIN sources s ON s.book_id=sc.book_id AND s.id=sc.source_id ' +
              "WHERE sc.e5_v1 IS NULL AND s.kind!='local-file'" +
              filter +
              ' ORDER BY sc.book_id,sc.source_id,sc.chunk_index LIMIT 1',
          )
          .get(...(scope ? [scope.bookId, ...scope.ids] : []));
        if (!doc) {
          if (!scope) return;
          this.priority.delete(scope);
          scope.ready();
          continue;
        }
        const bookId = String(doc.book_id),
          sourceId = String(doc.source_id);
        const indices = missing.all(bookId, sourceId);
        // Every batch, including the first one, should reach the back of
        // the file. Keep only chunk numbers in memory while indexing.
        const order = spreadIndexes(indices.length, indices.length)
          .map((i) => Number(indices[i]!.chunk_index))
          .reverse();
        pending = { bookId, sourceId, order };
      }
      const next = pending.order.splice(-batch);
      const rows = this.db
        .prepare(
          'SELECT book_id,source_id,chunk_index,text FROM source_chunks WHERE book_id=? AND source_id=? ' +
            'AND e5_v1 IS NULL AND ' +
            eligible +
            ' AND chunk_index IN (' +
            slots(next) +
            ')',
        )
        .all(pending.bookId, pending.sourceId, ...next) as unknown as Row[];
      if (!rows.length) {
        pending = undefined;
        continue;
      }
      const vectors = await this.encoder.embed(
        rows.map((r) => passageText(r.text)),
        'passage',
      );
      if (this.stopped) return;
      if (vectors.length !== rows.length) throw new Error('Invalid embedding count');
      this.db.exec('BEGIN IMMEDIATE');
      try {
        rows.forEach((r, i) => save.run(vectors[i]!, r.book_id, r.source_id, r.chunk_index, r.text));
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
      for (const request of this.priority) {
        if (request.needFirst && request.bookId === pending.bookId && request.ids.includes(pending.sourceId))
          request.ready();
      }
      await yieldTurn();
    }
  }

  // A slow model must not stall the reader. Until indexing finishes, the
  // lexical index and page previews remain available over the entire corpus.
  async search(bookId: string, docs: BookSource[], questions: string[], limit = 8): Promise<Hit[][]> {
    return (await this.searchWithSignals(bookId, docs, questions, limit, 'evidence')).hits;
  }

  async searchWithSignals(
    bookId: string,
    docs: BookSource[],
    questions: string[],
    limit = 8,
    purpose: 'interactive' | 'evidence' = 'interactive',
  ): Promise<Signals> {
    const byId = new Map(docs.filter((s) => s.kind !== 'local-file').map((d) => [d.id, d]));
    if (this.stopped || !this.encoder || !this.cache || !byId.size || !questions.length || limit <= 0)
      return empty();
    try {
      const ids = [...byId.keys()];
      const filter = 'book_id=? AND source_id IN (' + slots(ids) + ') AND ' + eligible;
      const missing = this.db.prepare(
        'SELECT 1 FROM source_chunks WHERE ' + filter + ' AND e5_v1 IS NULL LIMIT 1',
      );
      const present = this.db.prepare(
        'SELECT 1 FROM source_chunks WHERE ' + filter + ' AND e5_v1 IS NOT NULL LIMIT 1',
      );
      if (this.active && missing.get(bookId, ...ids)) {
        let resolve!: () => void;
        const promise = new Promise<void>((ready) => {
          resolve = ready;
        });
        const words = headingTerms(questions.join(' ').normalize());
        const firstPass = [...byId.values()]
          .map((doc) => {
            const title = doc.title.normalize().toLowerCase();
            return { id: doc.id, overlap: words.filter((w) => title.includes(w)).length };
          })
          .sort((a, b) => b.overlap - a.overlap)
          .map((item) => item.id)
          .reverse();
        // A new review guide needs at least one indexed batch for checking
        // translated evidence. Do not wait for an entire book to be encoded.
        const request = { bookId, ids, firstPass, ready: resolve, needFirst: false };
        this.priority.add(request);
        // The original page and full-text indexes are already searchable.
        // Don't block an interactive question on a full background build.
        let timer = setTimeout(() => {
          if (!this.stopped && purpose === 'evidence' && !present.get(bookId, ...ids)) {
            request.needFirst = true;
            timer = setTimeout(resolve, 8_000 - 150);
          } else resolve();
        }, 150);
        try {
          await Promise.race([this.active, promise]);
        } finally {
          this.priority.delete(request);
          // Keep one bounded first pass, behind all active readers, even if
          // the caller has already continued with keywords and page numbers.
          if (!this.stopped && request.firstPass.length) this.warmup = request;
          clearTimeout(timer);
        }
      }
      if (this.stopped) return empty();
      if (!present.get(bookId, ...ids))
        return empty(!!missing.get(bookId, ...ids));
      const queryVectors = await this.encoder.embed(questions, 'query');
      if (this.stopped || queryVectors.length !== questions.length) return empty();
      const width = queryVectors[0]!.length;
      if (!width || queryVectors.some((q) => q.length !== width)) return empty();
      const result = await this.cache.rank(bookId, ids, queryVectors, limit * 4, (best) => {
        const read = this.db.prepare(
          'SELECT text,heading,page_num,line_start,line_end FROM source_chunks WHERE book_id=? AND source_id=? AND chunk_index=?',
        );
        const passages = new Map<string, ReturnType<typeof read.get>>();
        return best.map((group) => {
          const ranked = group
            .flatMap(({ sourceId, chunkIndex, score }) => {
              const source = byId.get(sourceId)!;
              const key = sourceId + '#' + chunkIndex;
              const r = passages.get(key) ?? read.get(bookId, sourceId, chunkIndex);
              if (!r) return [];
              passages.set(key, r);
              const body = passageText(String(r.text)).split('\n').some(hasBodyLine);
              return [
                {
                  score: body && !figureText(String(r.text)) ? score : score - 0.06,
                  hit: {
                    sourceId,
                    chunkIndex,
                    sourceTitle: source.title,
                    sourceKind: source.kind,
                    sourceOrigin: source.origin,
                    provenance: source.provenance,
                    authorityLabel: source.meta?.authorityLabel,
                    text: String(r.text),
                    heading: r.heading ? String(r.heading) : undefined,
                    pageNum: r.page_num ? Number(r.page_num) : undefined,
                    lineStart: Number(r.line_start),
                    lineEnd: Number(r.line_end),
                  },
                },
              ];
            })
            .sort((a, b) => b.score - a.score);
          const chosen = ranked.slice(0, limit).map((row) => row.hit);
          if (chosen.length > 1 && chosen.every((h) => figureText(h.text))) {
            const native = ranked.find(
              (row) => !figureText(row.hit.text) && row.hit.text.split('\n').some(hasBodyLine),
            );
            if (native) chosen[chosen.length - 1] = native.hit;
          }
          return chosen;
        });
      });
      return result ?? empty(!this.stopped && !!missing.get(bookId, ...ids));
    } catch {
      this.disable();
      return empty();
    }
  }
}

// Reciprocal rank fusion. The two search engines have unrelated score scales.
// Give an exact heading and a matching body priority over a title-only hit.
export function hybridHits(lexical: Hit[], semantic: Hit[], query: string): Hit[] {
  if (!semantic.length) return lexical;
  const scores = new Map<string, { hit: Hit; score: number }>();
  const words = headingTerms(query.normalize());
  for (const [hits, weight] of [
    [lexical, 1.2],
    [semantic, 1],
  ] as const) {
    hits.forEach((hit, i) => {
      const key = hit.sourceId + '#' + hit.chunkIndex;
      const heading = hit.text.match(/^#{1,6}\s+([^\n]+)/m)?.[1]?.toLowerCase() ?? '';
      const normalizedHeader = heading.normalize();
      const boost = words.some((w) => normalizedHeader.includes(w)) ? 1.3 : 1;
      const entry = scores.get(key) ?? { hit, score: 0 };
      entry.score += (weight * boost) / (5 + i);
      scores.set(key, entry);
    });
  }
  return [...scores.values()].sort((a, b) => b.score - a.score).map((v) => v.hit);
}
