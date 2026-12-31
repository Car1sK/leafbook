import { expect, it } from 'vitest';
import { numberedRecall, type ChunkRow } from '../src/ai/numbered-recall.js';
import { paperLesson, paperRequest, questionContext } from '../src/ai/review-paper.js';
import { renderExcerpts } from '../src/ai/source-context.js';
import type { Book, BookSource, Chapter } from '../src/types.js';

it.each([
  '只要2026期末试卷第3题原题',
  '只要 S2 第3题的原题',
  '只要第二问的题面',
  '只看第(2)问的原题',
  '只要原题，S2 第3、4题',
  '只看第（２）问的题干，不用解释',
])('本轮只取题面，覆盖默认讲解要求 %s', question => {
  expect(paperRequest({ title: '复习', goal: '逐题讲解' }, undefined, question)).toBe(true);
});

it.each([
  '只用2026期末试卷第3题原题',
  '只要 S2 第3题的原题和详细讲解',
  '只看第(2)问的原题，解释一下为什么这样做',
  '不要只给原题，给我解法',
  '只要第二问的题面解析',
  '别告诉我答案，讲解一下思路',
])('求解和限定题源不能误判为只取题面 %s', question => {
  expect(paperRequest({ title: '复习' }, undefined, question)).toBe(false);
});

const docs: BookSource[] = ['讲义', '2026期末试卷'].map((title, i) => ({
  id: 'doc' + i, title, kind: 'file', charCount: 1000, addedAt: '',
}));
const source = docs[1]!;
const third = '第3题 请选择正确答案：\nA、甲\nB、乙\nC、丙';
const fourth = '第4题 请回答：为什么水会结冰？';

function fixture(texts: string[]) {
  let line = 1;
  const rows: ChunkRow[] = texts.map((text, chunkIndex) => {
    const lineStart = line;
    line += text.split('\n').length;
    return { chunkIndex, pageNum: 7, lineStart, lineEnd: line - 1, text };
  });
  const reader = {
    scan: () => rows,
    range: (_id: string, first: number, last: number) => rows.slice(first, last + 1),
  };
  const excerpts = (from = 0) => renderExcerpts(docs, rows.slice(from).map(row => ({
    ...row, sourceId: source.id, sourceIndex: 2, sourceKind: source.kind, sourceTitle: source.title,
  })), 5000, false);
  return { reader, excerpts };
}

it('同一页取第3、4题，保留两道题及选项，逐题移除答案和页脚', () => {
  const { reader, excerpts } = fixture([
    [third, '【答案】泄漏甲', '第 7 页，共 12 页', fourth, 'Page 7 of 12', '参考解法：泄漏乙'].join('\n'),
  ]);
  const numbered = numberedRecall(docs, [source.id], { kind: 'problem', numbers: [3, 4] }, 5000, reader, true)!;
  for (const raw of [numbered, excerpts()]) {
    const result = questionContext(raw, docs, reader);
    expect(result.promptText).toContain(third);
    expect(result.promptText).toContain(fourth);
    expect(JSON.stringify(result)).not.toMatch(/泄漏|参考解法|【答案】|共 12 页|Page 7/);
  }
});

it.each(['【答案】', '参考解法：', '答：', '**答：**', '【解析】', '解答：'])(
  '跨块续答不回流，检索遗漏标记时也保留下道题 %s', label => {
    const { reader, excerpts } = fixture([
      third + '\n' + label + '泄漏甲', '泄漏续答', '泄漏尾段\n' + fourth + '\n答：泄漏乙',
    ]);
    for (const start of [0, 1]) {
      const result = questionContext(excerpts(start), docs, reader);
      expect(result.promptText).toContain(fourth);
      expect(JSON.stringify(result)).not.toContain('泄漏');
    }
  },
);

it('同页答案附录的题号不能重新开启题面', () => {
  const { reader, excerpts } = fixture([
    third + '\n## 参考答案\n第3题 泄漏甲', '第4题 泄漏乙',
  ]);
  const result = questionContext(excerpts(), docs, reader);
  expect(result.citations[0]?.snippet).toBe(third);
  expect(JSON.stringify(result)).not.toContain('泄漏');
});

it('单独的页脚不会截断下一块选项，内联短答和续答不回流', () => {
  const { reader, excerpts } = fixture([
    '第3题 正确答案是什么？', '第 7 页 共 12 页', 'A、甲\nB、乙。答：泄漏甲', '泄漏乙',
  ]);
  const result = questionContext(excerpts(), docs, reader);
  expect(result.promptText).toContain('正确答案是什么？');
  expect(result.promptText).toContain('A、甲\nB、乙。');
  expect(JSON.stringify(result)).not.toMatch(/泄漏|共 12 页/);
});

it('原题卷按题分开核验，共用页码不带出解答或相邻题干', () => {
  const { excerpts } = fixture([third + '\n【答案】泄漏甲\n' + fourth + '\n答：泄漏乙']);
  const chapter: Chapter = {
    id: 'c', index: 1, title: '试卷', summary: '', keyConcepts: [], nodes: {}, status: 'pending', updatedAt: '',
  };
  const book: Book = {
    id: 'b', title: '复习', overview: '', learningMode: 'review', sources: docs,
    chapters: [chapter], createdAt: '', updatedAt: '',
  };
  const methods = ['第3题', '第4题'].map(name => ({ name, queries: [name], sourceIds: [source.id], scope: [] }));
  const result = paperLesson(book, chapter, { methods, scopeSourceIds: [], excluded: [] }, {
    ...excerpts(), evidence: methods.map(() => ({ examples: ['S2:p7'], support: [] })),
  });
  expect(result.review.tasks.map(t => t.stems?.get('S2:p7'))).toEqual([third, fourth]);
  expect(JSON.stringify(result)).not.toContain('泄漏');
});

it.each(['第3题 求2+2的值（5分）答案：泄漏','第3题 求导数，参考答案：泄漏'])('行内解答不进入模型或引文 %s',line=>{
  const {reader,excerpts}=fixture([line]);
  const q=questionContext(excerpts(),docs,reader);
  expect(q.promptText).toContain('第3题');
  expect(JSON.stringify(q)).not.toContain('泄漏');
});
