import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const server = process.argv[2] ? resolve(process.argv[2]) : resolve(import.meta.dirname, '../server/dist');
const { LocalEncoder } = await import(pathToFileURL(join(server, 'ai/semantic-encoder.js')).href);
const encoder = new LocalEncoder(join(server, 'models/multilingual-e5-small'));
try {
  const questions = [
    '如何判断威胁是否可信？',
    '为什么海水会涨落？',
    '选择一种方案时放弃的最好替代方案有什么价值？',
  ];
  const cases = [
    'A credible threat must be optimal to carry out when the time comes. Examine incentives and commitment.',
    'Tides in the ocean arise mainly from the gravitational pull of the Moon and the Sun.',
    'Opportunity cost measures the value of the best alternative forgone when making a choice.',
    'The samples were gathered on the same day and their temperatures recorded.',
  ];
  const q = await encoder.embed(questions, 'query');
  const p = await encoder.embed(cases, 'passage');
  for (const [i, v] of q.entries()) {
    assert(v.length === 384 && Math.abs(Math.hypot(...v) - 1) < 0.001);
    const scores = p.map(row => row.reduce((sum, val, j) => sum + v[j] * val, 0));
    assert.equal(scores.indexOf(Math.max(...scores)), i, '跨语言检索样例 ' + (i + 1) + ' 未通过');
  }
  console.log('跨语言检索通过', q.length);
  const { BookStore } = await import(pathToFileURL(join(server, 'storage/book-store.js')).href);
  const folder = await mkdtemp(join(tmpdir(), 'leafbook-semantic-'));
  const store = new BookStore(folder, encoder);
  try {
    const content = Array.from(
      { length: 128 },
      (_, i) =>
        '<!-- page:' +
        (i + 1) +
        ' -->\n## Lesson ' +
        (i + 1) +
        '\n' +
        (i === 107 ? cases[0] : i === 64 ? cases[1] : i === 124 ? cases[2] : cases[3]),
    ).join('\n');
    const b = await store.createBook({
      title: '检索测试',
      overview: '',
      learningMode: 'review',
      sources: [{ kind: 'file', title: 'Lecture', content, meta: { docFormat: 'pdf', pageCount: 128 } }],
      chapters: [{ title: '测验', summary: '', keyConcepts: [], sourceRefs: ['S1'] }],
    });
    // Interactive searches can return partial results while the index is
    // building. An installer must verify the completed index on every CPU.
    const deadline = performance.now() + 120_000;
    for (;;) {
      const [source] = store.sourceIndex(b.id);
      assert.equal(source?.pageCheck?.indexedPages, 128, '测试课件未完整进入文字索引');
      if (source.semantic === 'ready') break;
      assert.equal(source.semantic, 'building', '测试课件的语义索引不可用');
      assert(performance.now() < deadline, '测试课件的语义索引未在 120 秒内完成');
      await delay(200);
    }
    const hits = await store.semanticHits(b, questions, b.chapters[0].sourceRefs);
    for (const [i, page] of [108, 65, 125].entries())
      assert(
        hits[i]?.slice(0, 3).some(hit => hit.pageNum === page),
        '语义检索未命中第 ' + page + ' 页',
      );
    const grounded = await store.groundSources(
      b,
      questions[0],
      2500,
      b.chapters[0].sourceRefs,
      '',
      undefined,
      questions[0],
    );
    assert(grounded.citations.some(c => c.pageNum === 108));
    console.log('长课件的中后段检索与真实引用通过。');
  } finally {
    store.close();
    await rm(folder, { recursive: true, force: true });
  }
} finally {
  encoder.close();
}
