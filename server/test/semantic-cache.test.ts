import { StatementSync } from 'node:sqlite';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Encoder } from '../src/ai/semantic-encoder.js';
import { SemanticIndex } from '../src/storage/semantic-index.js';
import { openStudyBookDatabase } from '../src/storage/sqlite-db.js';
import type { BookSource } from '../src/types.js';

let db: ReturnType<typeof openStudyBookDatabase>;
let index: SemanticIndex;

beforeEach(() => {
  db = openStudyBookDatabase(':memory:');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  index?.close();
  db.close();
});

const encoder: Encoder = {
  async embed(texts) {
    return texts.map(() => new Float32Array([1, 0]));
  },
};

function source(book: string, id: string, kind: BookSource['kind'] = 'file'): BookSource {
  db.prepare("INSERT OR IGNORE INTO books(id,title,overview,created_at,updated_at) VALUES(?,?,'','','')").run(
    book,
    book,
  );
  db.prepare(
    "INSERT INTO sources(book_id,id,title,kind,content,char_count,added_at) VALUES(?,?,?,?,'',0,'')",
  ).run(book, id, id, kind);
  return { id, title: id, kind, charCount: 0, addedAt: '' };
}

function chunks(book: string, id: string, vectors: (number[] | null)[], start = 0) {
  const insert = db.prepare(`INSERT INTO source_chunks
    (book_id,source_id,id,chunk_index,text,page_num,line_start,line_end,e5_v1) VALUES(?,?,?,?,?,?,?,?,?)`);
  vectors.forEach((v, i) => {
    const n = i + start;
    insert.run(
      book,
      id,
      id + '#' + n,
      n,
      book + '/' + id + '/' + n,
      n + 1,
      n,
      n + 1,
      v && Float32Array.from(v),
    );
  });
}

// Count BLOBs crossing the SQLite boundary, independent of timings or the cache layout.
function trackReads() {
  const rows = vi.spyOn(StatementSync.prototype, 'all');
  const one = vi.spyOn(StatementSync.prototype, 'get');
  return () => {
    const read = [...rows.mock.results.flatMap((r) => r.value), ...one.mock.results.map((r) => r.value)];
    rows.mockClear();
    one.mockClear();
    return {
      vectors: read.filter((r) => ArrayBuffer.isView(r?.e5_v1)).length,
      texts: read.filter((r) => typeof r?.text === 'string').length,
    };
  };
}

it('仅检索本书且双方都允许的资料，其他书写入不会丢弃正在编码的问句', async () => {
  const doc = source('a', 's');
  const local = source('a', 'local', 'local-file');
  const hidden = source('a', 'hidden');
  source('b', 's');
  chunks('a', 's', [[0.5, 0]]);
  chunks('a', 'hidden', [[1, 0]]);
  chunks('a', 'local', [[1, 0], null]);
  index = new SemanticIndex(db, encoder);
  const docs: BookSource[] = [doc, { ...local, kind: 'file' }, { ...hidden, kind: 'local-file' }];
  const searching = index.searchWithSignals('a', docs, ['q']);
  chunks('b', 's', [[1, 0]]);
  index.schedule();
  const result = await searching;
  expect(result.hits).toMatchObject([[{ text: 'a/s/0' }]]);
  expect(result.pending).toBe(false);
  expect(await index.search('a', docs, ['q'])).toEqual(result.hits);
  expect(await index.search('b', [doc], ['q'])).toMatchObject([[{ text: 'b/s/0' }]]);
  db.exec("UPDATE sources SET kind='local-file' WHERE book_id='a' AND id='s'");
  expect((await index.search('a', docs, ['q'])).flat()).toEqual([]);
});

it('大批新资料先处理标题吻合的文件，不让它占满等待时间或挡住其它文件的尾页', async () => {
  const docs = [source('a', 'a'), source('a', 'b'), source('a', 'z')];
  docs[2]!.title = 'Survey of hydrology';
  for (const doc of docs) chunks('a', doc.id, Array(42).fill(null));
  const batches: string[][] = [];
  index = new SemanticIndex(db, {
    async embed(xs, kind) {
      if (kind === 'passage') batches.push(xs);
      return xs.map((x) => new Float32Array(kind === 'query' || x === 'a/b/41' ? [1, 0] : [0, 1]));
    },
  });
  const [hits] = await index.search('a', docs, ['Hydrology']);
  expect(batches[0]).toContain('a/z/41');
  expect(batches.slice(0, 3).flat()).toEqual(expect.arrayContaining(['a/a/41', 'a/b/41', 'a/z/41']));
  expect(hits?.[0]).toMatchObject({ sourceId: 'b', pageNum: 42 });
  expect(db.prepare('SELECT COUNT(*) n FROM source_chunks WHERE e5_v1 IS NULL').get()?.n).toBe(0);
});

it('一批新资料还没编完时，互动检索在短暂等待后使用已有结果，后台继续补齐', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  const doc = source('a', 's');
  chunks('a', 's', [[0.8, 0], null]);
  const late = Promise.withResolvers<Float32Array[]>();
  index = new SemanticIndex(db, {
    embed: (texts,kind) => kind === 'passage' ? late.promise : encoder.embed(texts,kind),
  });
  let settled = false;
  const search = index.searchWithSignals('a',[doc],['q']).then(result=>{ settled=true; return result; });
  try {
    await yieldTurn();
    await vi.advanceTimersByTimeAsync(200);
    await yieldTurn();
    expect(settled).toBe(true);
    expect(await search).toMatchObject({hits:[[{chunkIndex:0}]],pending:true});
  } finally {
    late.resolve([Float32Array.of(0,1)]);
    await yieldTurn();
    await search;
  }
  expect(db.prepare('SELECT COUNT(*) n FROM source_chunks WHERE e5_v1 IS NULL').get()?.n).toBe(0);
});

it('互动查询已返回时，刚选的讲义仍优先于后台的长文档编入索引', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  source('a','a');
  const requested = source('a','z');
  chunks('a','a',Array(48).fill(null));
  chunks('a','z',[null,null]);
  const late = Promise.withResolvers<void>();
  const first: string[] = [];
  index = new SemanticIndex(db, {
    async embed(xs, kind) {
      if (kind === 'passage') {
        first.push(xs[0]!);
        if (first.length === 1) await late.promise;
      }
      return encoder.embed(xs,kind);
    },
  });
  await yieldTurn();
  const quick = index.searchWithSignals('a',[requested],['q']);
  await vi.advanceTimersByTimeAsync(200);
  expect(await quick).toMatchObject({pending:true, hits:[]});
  late.resolve();
  await yieldTurn();
  await yieldTurn();
  expect(first[1]).toMatch(/^a\/z\//);
});

it('复习选材尚无可用向量时等待首批，无须等完整本资料', async () => {
  vi.useFakeTimers({toFake:['setTimeout']});
  const doc = source('a','z');
  chunks('a','z',Array(48).fill(null));
  const first = Promise.withResolvers<void>(), rest = Promise.withResolvers<void>();
  let batches = 0;
  index = new SemanticIndex(db, {
    async embed(xs,kind) {
      if (kind === 'passage') await (++batches === 1 ? first.promise : rest.promise);
      return encoder.embed(xs,kind);
    },
  });
  const results = index.search('a',[doc],['q']);
  try {
    await yieldTurn();
    await vi.advanceTimersByTimeAsync(200);
    first.resolve();
    await yieldTurn();
    expect((await results)[0]?.length).toBeGreaterThan(0);
  } finally {
    rest.resolve();
  }
});

it('等待超时只返回已就绪片段，迟到向量按视图有效范围写入且不能覆盖更新的同文向量', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  const doc = source('a', 's');
  chunks('a', 's', [[0.8, 0], null, null]);
  let release!: (vectors: Float32Array[]) => void;
  const late = new Promise<Float32Array[]>((resolve) => {
    release = resolve;
  });
  index = new SemanticIndex(db, {
    embed: (texts, kind) => (kind === 'passage' ? late : encoder.embed(texts, kind)),
  });
  const search = () => index.searchWithSignals('a', [doc], ['q']);
  const first = search();
  await yieldTurn();
  vi.advanceTimersByTime(8000);
  expect(await first).toMatchObject({ hits: [[{ chunkIndex: 0 }]], pending: true });
  db.prepare('UPDATE source_chunks SET e5_v1=? WHERE chunk_index=1').run(new Float32Array([0, 1]));
  const batch = new Float32Array([1, 0, 0.9, 0]);
  release([batch.subarray(0, 2), batch.subarray(2)]);
  await yieldTurn();
  const result = await search();
  expect(result.pending).toBe(false);
  expect(result.hits[0]?.map((h) => h.chunkIndex)).toEqual([2, 0, 1]);
});

it('并发首次检索共用一份向量，热检索换问句和资料范围时只读入围的原文', async () => {
  const a = source('a', 's');
  const b = source('a', 't');
  chunks('a', 's', Array(1500).fill([1, 0]));
  chunks('a', 't', [[2, 0]]);
  index = new SemanticIndex(db, encoder);
  const reads = trackReads();
  const search = (q: string) => index.search('a', [a], [q], 1);
  expect((await Promise.all([search('x'), search('y')])).map((r) => r[0]![0]!.sourceId)).toEqual(['s', 's']);
  expect(reads().vectors).toBe(1500);
  await index.search('a', [a, b], ['z'], 1);
  expect(reads().vectors).toBe(1);
  expect(await index.search('a', [b, a], ['q', 'r'], 1)).toMatchObject([
    [{ sourceId: 't' }],
    [{ sourceId: 't' }],
  ]);
  expect(reads()).toEqual({ vectors: 0, texts: 4 });
  expect(await search('w')).toMatchObject([[{ sourceId: 's' }]]);
  expect(reads().vectors).toBe(0);
});

it('预算按总字节限制，超大资料分批扫到尾页，稀疏片段和不同维度不产生虚假答案', async () => {
  const a = source('a', 'a'),
    b = source('a', 'b'),
    c = source('a', 'c');
  chunks('a', 'a', Array(80).fill([0.1, 0]));
  chunks('a', 'b', Array(80).fill([0.2, 0]));
  chunks('a', 'c', Array(1600).fill([0, 1]));
  chunks(
    'a',
    'c',
    [
      [1, 0, 2],
      [1, 0],
    ],
    1800,
  );
  index = new SemanticIndex(db, encoder, 1024);
  const reads = trackReads();
  const search = (doc: BookSource) => index.searchWithSignals('a', [doc], ['q'], 1);
  await search(a);
  reads();
  await search(a);
  expect(reads().vectors).toBe(0);
  await search(b);
  reads();
  await search(a);
  expect(reads().vectors).toBeGreaterThanOrEqual(80);
  for (let n = 0; n < 2; n++) {
    const scanning = search(c);
    await yieldTurn();
    expect(reads().vectors).toBeLessThan(1600);
    expect(await scanning).toMatchObject({ hits: [[{ chunkIndex: 1801 }]], bestCosines: [1] });
    expect(reads().vectors).toBeGreaterThan(0);
  }
});

it.each([0, 4096])(
  '多问一次编码，减均值和标题降权后按实际首条原文与原问算余弦，预算 %i 字节',
  async (budget) => {
    const doc = source('a', 's');
    chunks('a', 's', [...Array(8).fill([1, 0]), [0.4, 0.7], [0.3, 0.7]]);
    db.exec("UPDATE source_chunks SET text='## Title' WHERE chunk_index=8");
    const vectors = [new Float32Array([1, 0.5]), new Float32Array([2, 0])];
    const embed = vi.fn<Encoder['embed']>().mockResolvedValue(vectors);
    index = new SemanticIndex(db, { embed }, budget);
    const questions = ['问题'.repeat(330) + '末尾的限定条件', 'Another question'];
    const result = await index.searchWithSignals('a', [doc], questions, 1);
    expect(embed).toHaveBeenCalledExactlyOnceWith(questions, 'query');
    expect(result.hits[0]).toMatchObject([{ chunkIndex: 9, pageNum: 10, text: 'a/s/9' }]);
    expect(result.hits[1]).toMatchObject([{ chunkIndex: 0 }]);
    expect(result.vectors.map((v) => [...v])).toEqual([
      [1, 0.5],
      [2, 0],
    ]);
    expect(result.bestCosines[0]).toBeCloseTo(0.65 / (Math.hypot(1, 0.5) * Math.hypot(0.3, 0.7)));
    expect(result.bestCosines[1]).toBeCloseTo(1);
    expect(result.pending).toBe(false);
    expect(await index.search('a', [doc], questions, 1)).toEqual(result.hits);
  },
);

it('回滚保留缓存，提交同编号替换、撤回和跨书迁移后按新原文、页码和向量检索', async () => {
  const a = source('a', 's');
  const b = source('b', 's');
  chunks('a', 's', [
    [1, 0],
    [0, 1],
  ]);
  chunks('b', 's', [
    [0, 1],
    [0.4, 0],
  ]);
  index = new SemanticIndex(db, encoder);
  const search = (book: string) => index.search(book, [book === 'a' ? a : b], ['q'], 1);
  const reads = trackReads();
  expect(await search('a')).toMatchObject([[{ text: 'a/s/0' }]]);
  expect(await search('b')).toMatchObject([[{ text: 'b/s/1' }]]);
  reads();
  db.exec("BEGIN; DELETE FROM sources WHERE book_id='a'; ROLLBACK");
  index.schedule();
  expect(await search('a')).toMatchObject([[{ text: 'a/s/0' }]]);
  expect(reads().vectors).toBe(0);
  db.exec("BEGIN; DELETE FROM source_chunks WHERE book_id='a'");
  chunks('a', 's', [
    [0, 1],
    [1, 0],
  ]);
  db.exec("UPDATE source_chunks SET text='new',page_num=42 WHERE book_id='a' AND chunk_index=1; COMMIT");
  index.schedule();
  expect(await search('b')).toMatchObject([[{ text: 'b/s/1' }]]);
  expect(reads().vectors).toBe(0);
  expect(await search('a')).toMatchObject([[{ text: 'new', pageNum: 42 }]]);
  db.exec("UPDATE source_chunks SET book_id='b',chunk_index=2 WHERE book_id='a' AND chunk_index=1");
  expect(await search('b')).toMatchObject([[{ text: 'new', chunkIndex: 2 }]]);
  expect(await search('a')).toMatchObject([[{ text: 'a/s/0' }]]);
  db.exec("DELETE FROM sources WHERE book_id='a'; DELETE FROM books WHERE id='b'");
  expect(await search('a')).toEqual([]);
  expect(await search('b')).toEqual([]);
  source('a', 's');
  chunks('a', 's', [
    [0, 1],
    [1, 0],
  ]);
  expect(await search('a')).toMatchObject([[{ text: 'a/s/1' }]]);
});

it('同一书库的另一连接替换了相同数量的向量时，不能沿用旧排序', async () => {
  db.close();
  const shared = 'file:semantic-test?mode=memory&cache=shared';
  db = openStudyBookDatabase(shared);
  const doc = source('a', 's');
  chunks('a', 's', [
    [1, 0],
    [0.8, 0],
  ]);
  index = new SemanticIndex(db, encoder);
  const search = () => index.search('a', [doc], ['q'], 1);
  expect(await search()).toMatchObject([[{ chunkIndex: 0 }]]);
  const other = openStudyBookDatabase(shared);
  try {
    other.prepare('UPDATE source_chunks SET e5_v1=? WHERE chunk_index=0').run(new Float32Array([0, 1]));
  } finally {
    other.close();
  }
  expect(await search()).toMatchObject([[{ chunkIndex: 1 }]]);
});

it('未提交的向量不能在回滚后继续参与排序', async () => {
  const doc = source('a', 's');
  chunks('a', 's', [
    [1, 0],
    [0.8, 0],
  ]);
  index = new SemanticIndex(db, encoder);
  const search = () => index.search('a', [doc], ['q'], 1);
  await search();
  db.exec('BEGIN');
  db.prepare('UPDATE source_chunks SET e5_v1=? WHERE chunk_index=0').run(new Float32Array([0, 1]));
  await search();
  db.exec('ROLLBACK');
  expect(await search()).toMatchObject([[{ chunkIndex: 0 }]]);
});

it.each([0, 65536])('分批读取中只取消受变更影响的检索，预算 %i 字节', async (budget) => {
  const a = source('a', 's');
  const b = source('b', 's');
  chunks('a', 's', Array(1800).fill([0.5, 0]));
  chunks('b', 's', Array(1800).fill([0.5, 0]));
  index = new SemanticIndex(db, encoder, budget);
  const changed = index.search('a', [a], ['q'], 1);
  const unaffected = index.search('b', [b], ['q'], 1);
  await yieldTurn();
  db.exec("UPDATE source_chunks SET text='replaced' WHERE book_id='a' AND chunk_index=0");
  db.prepare("UPDATE source_chunks SET e5_v1=? WHERE book_id='a' AND chunk_index=0").run(
    new Float32Array([0, 1]),
  );
  index.schedule();
  const refreshed = index.search('a', [a], ['q'], 1);
  expect(await changed).toEqual([]);
  expect(await unaffected).toMatchObject([[{ text: 'b/s/0' }]]);
  expect(await refreshed).toMatchObject([[{ text: 'a/s/1' }]]);
});

it('多份短资料的累计读取也给事件循环让出时间', async () => {
  const docs = Array.from({ length: 12 }, (_, n) => source('a', String(n)));
  for (const doc of docs) chunks('a', doc.id, Array(450).fill([1, 0]));
  index = new SemanticIndex(db, encoder);
  const reads = trackReads();
  const searching = index.search('a', docs, ['q'], 1);
  await yieldTurn();
  expect(reads().vectors).toBeLessThan(5400);
  expect(await searching).toMatchObject([[{ text: 'a/0/0' }]]);
});

it('更换尚未载入的后续资料不会把新向量写入旧尺寸的缓存或停用检索', async () => {
  const a = source('a', 'a'),
    b = source('a', 'b');
  chunks('a', 'a', [[0.3, 0]]);
  chunks('a', 'b', [[0.2, 0]]);
  index = new SemanticIndex(db, encoder);
  const searching = index.search('a', [a, b], ['q'], 1);
  await Promise.resolve();
  chunks('a', 'b', [[1, 0]], 1);
  index.schedule();
  expect((await searching).flat()).not.toContainEqual(expect.objectContaining({ sourceId: 'a' }));
  expect(await index.search('a', [b], ['q'], 1)).toMatchObject([[{ text: 'a/b/1' }]]);
});

it('零向量没有余弦值，编码失败时两个检索入口都安全返回空结果', async () => {
  const doc = source('a', 's');
  chunks('a', 's', [[0, 0]]);
  const embed = vi
    .fn<Encoder['embed']>()
    .mockResolvedValueOnce([new Float32Array([2, 0])])
    .mockRejectedValue(new Error('offline'));
  index = new SemanticIndex(db, { embed });
  const search = () => index.searchWithSignals('a', [doc], ['q']);
  expect((await search()).bestCosines).toEqual([undefined]);
  expect(await search()).toEqual({ hits: [], vectors: [], bestCosines: [], pending: false });
  expect(await index.search('a', [doc], ['q'])).toEqual([]);
});

it('预热启动失败不阻塞词法检索，不反复启动损坏的语义环境', () => {
  const prepare = vi.fn(() => { throw new Error('worker unavailable'); });
  index = new SemanticIndex(db,{prepare,embed:encoder.embed});
  expect(()=>index.prepareQuery()).not.toThrow();
  index.prepareQuery();
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(index.available).toBe(false);
});

it('未提供编码器时不启动任务，已有向量也不产生伪结果', async () => {
  const doc = source('a', 's');
  chunks('a', 's', [[1, 0]]);
  index = new SemanticIndex(db);
  expect(await index.searchWithSignals('a', [doc], ['q'])).toEqual({
    hits: [],
    vectors: [],
    bestCosines: [],
    pending: false,
  });
  expect(await index.search('a', [doc], ['q'])).toEqual([]);
});
