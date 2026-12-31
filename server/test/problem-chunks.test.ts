import { afterEach, beforeEach, expect, it } from 'vitest';
import { numberedRecall } from '../src/ai/numbered-recall.js';
import { SourceLibrary } from '../src/storage/source-library.js';
import { openStudyBookDatabase } from '../src/storage/sqlite-db.js';
import type { BookSource } from '../src/types.js';

let db: ReturnType<typeof openStudyBookDatabase>;
let library: SourceLibrary;

beforeEach(() => {
  db = openStudyBookDatabase(':memory:');
  library = new SourceLibrary(db);
});
afterEach(() => db.close());

function sheet(book: string, id: string, count: number, body = ''): BookSource {
  db.prepare("INSERT OR IGNORE INTO books(id,title,overview,created_at,updated_at) VALUES(?,?,'','','')").run(book, book);
  db.prepare("INSERT INTO sources(book_id,id,title,kind,content,char_count,added_at) VALUES(?,?,?,'file','',0,'')")
    .run(book, id, id);
  const insert = db.prepare(`INSERT INTO source_chunks
    (book_id,source_id,id,chunk_index,page_num,line_start,line_end,text) VALUES(?,?,?,?,?,?,?,?)`);
  for (let i = 0; i < count; i++) {
    const text = `## Problem ${i + 1}\n${book}/${id}/${i + 1} ${body}`.trimEnd();
    insert.run(book, id, id + '#' + i, i, i + 1, 2 * i + 1, 2 * i + 2, text);
  }
  return { id, title: id, kind: 'file', charCount: count * body.length, addedAt: '' };
}

// Count actual text reads, including range lookups, without timing the test
// or retaining a copy of the rows in a mock.
function trackReads() {
  let reads = 0;
  db.function('count_text', text => {
    reads++;
    return text;
  });
  db.exec(`CREATE TEMP VIEW source_chunks AS
    SELECT book_id,source_id,id,chunk_index,page_num,line_start,line_end,heading,count_text(text) AS text,e5_v1
    FROM main.source_chunks`);
  return () => reads;
}

it('五组讲题和复习证据共用一次原文扫描，保存进度和写入向量不引起重扫', () => {
  const doc = sheet('a', 'paper', 120, '已知条件'.repeat(100));
  const reads = trackReads();
  for (const n of [1, 25, 49, 73, 118]) {
    const numbers = [n, n + 1, n + 2];
    const result = numberedRecall([doc], [doc.id], { kind: 'problem', numbers }, 6000, library.chunks('a'));
    expect(result?.problemNumbers).toEqual(numbers);
    expect(result?.citations.map(c => c.pageNum)).toEqual(numbers);
    db.prepare("UPDATE books SET updated_at=? WHERE id='a'").run(String(n));
    db.prepare("UPDATE main.source_chunks SET e5_v1=x'01' WHERE page_num=?").run(n);
  }
  expect(reads()).toBe(120);
  const index = library.reviewIndex('a', async () => []);
  expect(index.problems!(doc, new Set([120]))[0]?.[0]?.text).toContain('a/paper/120');
  expect(reads()).toBe(120);
});

it('冷读页码和区间只取指定块，半途停止扫描不会漏掉后续题目', () => {
  sheet('a', 's', 200);
  const reads = trackReads();
  const reader = library.chunks('a');
  const pages = new Set([198, 2]);
  expect([...reader.scan('s', pages)].map(r => r.pageNum)).toEqual([2, 198]);
  expect([...reader.range('s', 8, 9)].map(r => r.chunkIndex)).toEqual([8, 9]);
  for (const row of reader.scan('s')) {
    expect(row.chunkIndex).toBe(0);
    break;
  }
  expect(reads()).toBe(5);
  const rows = [...reader.scan('s')];
  expect(rows).toHaveLength(200);
  rows[1]!.text = 'changed by caller';
  expect([...reader.scan('s', pages)].map(r => r.text)).toEqual(['## Problem 2\na/s/2', '## Problem 198\na/s/198']);
  expect([...reader.range('s', 198, 199)].map(r => r.pageNum)).toEqual([199, 200]);
  expect(reads()).toBe(205);
});

it('书和资料分别隔离，同编号替换、重排行页、移入另一份资料和级联删除都立即生效', () => {
  sheet('a', 's', 2);
  sheet('a', 't', 1);
  sheet('b', 's', 1);
  const a = library.chunks('a'), b = library.chunks('b');
  expect([...a.scan('s')][0]?.text).toContain('a/s/1');
  expect([...a.scan('t')][0]?.text).toContain('a/t/1');
  expect([...b.scan('s')][0]?.text).toContain('b/s/1');
  db.exec("BEGIN; UPDATE source_chunks SET text='draft' WHERE book_id='a'");
  expect([...a.scan('s')][0]?.text).toBe('draft');
  db.exec('ROLLBACK');
  expect([...a.scan('s')][0]?.text).toContain('a/s/1');
  db.exec(`BEGIN;
    DELETE FROM source_chunks WHERE book_id='a' AND source_id='s';
    INSERT INTO source_chunks(book_id,source_id,id,chunk_index,page_num,line_start,line_end,text)
      VALUES('a','s','s#0',0,1,1,2,'OCR'),('a','s','s#1',1,2,3,4,'续页');
    COMMIT`);
  expect([...a.range('s', 0, 0)][0]?.text).toBe('OCR');
  expect([...a.scan('s')].map(r => r.text)).toEqual(['OCR', '续页']);
  db.exec("UPDATE source_chunks SET chunk_index=3,page_num=8,line_start=9,line_end=10 WHERE text='OCR'");
  expect([...a.scan('s')]).toMatchObject([{ text: '续页' }, { text: 'OCR', pageNum: 8, lineStart: 9, lineEnd: 10 }]);
  expect([...a.range('s', 2, 3)].map(r => r.text)).toEqual(['OCR']);
  db.exec("UPDATE source_chunks SET source_id='t' WHERE text='OCR'");
  expect([...a.scan('s')].map(r => r.text)).toEqual(['续页']);
  expect([...a.scan('t')].at(-1)?.text).toBe('OCR');
  db.exec("UPDATE source_chunks SET text='new' WHERE text='OCR'");
  expect([...a.scan('t', new Set([8]))][0]?.text).toBe('new');
  db.exec("DELETE FROM sources WHERE book_id='a' AND id='s'; DELETE FROM books WHERE id='b'");
  expect([...a.scan('s')]).toEqual([]);
  expect([...b.scan('s')]).toEqual([]);
  sheet('b', 's', 1, 'new');
  expect([...b.scan('s')][0]?.text).toContain('b/s/1 new');
});

it('补入、改页、改行只重读变动的资料', () => {
  sheet('a', 's', 1);
  sheet('b', 's', 1);
  const reads = trackReads();
  const a = library.chunks('a'), b = library.chunks('b');
  expect([...a.scan('s')]).toHaveLength(1);
  expect([...b.scan('s')]).toHaveLength(1);
  db.exec(`INSERT INTO main.source_chunks(book_id,source_id,id,chunk_index,page_num,line_start,line_end,text)
    VALUES('a','s','s#1',1,2,3,4,'补录')`);
  expect([...a.scan('s')]).toHaveLength(2);
  db.exec("UPDATE main.source_chunks SET page_num=4 WHERE text='补录'");
  expect([...a.scan('s')].at(-1)?.pageNum).toBe(4);
  db.exec("UPDATE main.source_chunks SET line_start=8,line_end=9 WHERE text='补录'");
  expect([...a.scan('s')].at(-1)).toMatchObject({ lineStart: 8, lineEnd: 9 });
  const before = reads();
  expect([...b.scan('s')][0]?.text).toContain('b/s/1');
  expect(reads()).toBe(before);
});

it('另一连接改写等长原文也能失效', () => {
  db.close();
  const shared = 'file:problem-chunks?mode=memory&cache=shared';
  db = openStudyBookDatabase(shared);
  library = new SourceLibrary(db);
  sheet('a', 's', 1, 'old');
  const reader = library.chunks('a');
  expect([...reader.scan('s')][0]?.text).toContain('old');
  const other = openStudyBookDatabase(shared);
  try {
    other.exec("UPDATE source_chunks SET text=replace(text,'old','new')");
  } finally {
    other.close();
  }
  expect([...reader.scan('s')][0]?.text).toContain('new');
});

it('长资料累计超过预算后只保留近期使用的资料，淘汰后仍能读全', () => {
  for (let i = 0; i < 12; i++) sheet('a', String(i), 1000, '题'.repeat(960));
  const reads = trackReads();
  const reader = library.chunks('a');
  for (let i = 0; i < 12; i++) expect([...reader.scan(String(i))]).toHaveLength(1000);
  expect([...reader.scan('11')]).toHaveLength(1000);
  expect(reads()).toBe(12000);
  expect([...reader.scan('0')]).toHaveLength(1000);
  expect(reads()).toBe(13000);
});

it('大量短块超过单份预算后仍能读到末尾，不能把前缀当成完整资料', () => {
  sheet('a', 'large', 20000, '题'.repeat(52));
  const reads = trackReads();
  const reader = library.chunks('a');
  for (let pass = 1; pass <= 2; pass++) {
    let last = 0;
    for (const row of reader.scan('large')) last = row.chunkIndex;
    expect(last).toBe(19999);
    expect(reads()).toBe(20000 * pass);
  }
});
