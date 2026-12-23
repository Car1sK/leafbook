import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, it, expect } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { explicitSelection, coverProblems, askedProblems } from '../src/ai/numbered-recall.js';
import { BookStore } from '../src/storage/book-store.js';

let directory: string, store: BookStore;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'leaf-numbered-'));
  store = new BookStore(directory);
});
afterEach(async () => {
  store.close();
  await rm(directory, { recursive: true, force: true });
});

const paper = (answers: boolean, offset: number) => ({
  kind: 'file' as const,
  title: answers ? 'file-a' : 'file-b',
  meta: { docFormat: 'pdf' as const, pageCount: 48 },
  content:
    '<!-- page:1 -->\n## ' +
    (answers ? 'Worked Solutions' : 'Question Bank') +
    '\nExam index for 26 problems.\n' +
    Array.from(
      { length: 26 },
      (_, i) =>
        '<!-- page:' +
        (offset + i) +
        ' -->\n## Problem ' +
        (i + 1) +
        '\n' +
        (answers ? 'SOLUTION' : 'PROMPT') +
        (i + 1) +
        '-A\n' +
        'The lake is surrounded by hills. '.repeat(20) +
        '\n' +
        (answers ? 'SOLUTION' : 'PROMPT') +
        (i + 1) +
        '-B',
    ).join('\n'),
});
const chapter = {
  title: '样卷26题知识点分类与逐题精讲',
  summary: '将S3中第1—26题按主题排列，逐题对照S2的对应解答。',
  keyConcepts: [],
  sourceRefs: ['S3', 'S2'],
};
async function setup() {
  const b = await store.createBook({
    title: '期末复习',
    overview: '',
    learningMode: 'review',
    sources: [
      { kind: 'file', title: '无关练习册', content: '## Problem 6\nWRONG-SOURCE' },
      paper(true, 12),
      paper(false, 2),
    ],
    chapters: [chapter],
  });
  const book = (await store.getBook(b.id, 'summary'))!;
  return { book, c: book.chapters[0]! };
}

it('区分数学变量、排除题号和页码，遗漏全部题号时也能找回目标范围', () => {
  expect(explicitSelection('令 P1=20，Q2=4')).toBeUndefined();
  expect(askedProblems('只看第8题，不看第6题')).toEqual([8]);
  expect(askedProblems('第1至4题，跳过第3题和第4题')).toEqual([1, 2]);
  expect(askedProblems('第9题不考，第11、12题要讲')).toEqual([11, 12]);
  const outline = { parts: [{ id: 'part_1', index: 1, title: '速度', goal: '讲解方法' }], createdAt: '' };
  coverProblems(outline, [1, 2, 3, 4]);
  expect(outline.parts.flatMap(p => askedProblems(p.title))).toEqual([1, 2, 3, 4]);
});

it('fills gaps in the teaching language and preserves original numbering across languages', async () => {
  const { book, c } = await setup();
  book.explanationLanguage = 'en';
  book.examAnswerLanguage = 'French';
  const outline = { parts: [{ id: 'part_1', index: 1, title: '第1题', goal: '中文旧稿' }], createdAt: '' };
  coverProblems(outline, [1, 2, 3, 4, 5], book);
  expect(outline.parts.map(p => p.title)).toEqual(['第1题', 'Questions 2, 3, 4', 'Question 5']);
  expect(outline.parts.slice(1).map(p => p.goal).join(' ')).not.toMatch(/[\p{Script=Han}]|French/u);
  expect(outline.parts.flatMap(p => askedProblems(p.title))).toEqual([1, 2, 3, 4, 5]);
  const pair = await store.groundSources(book, 'compare', 18000, c.sourceRefs, c.summary, undefined,
    'Compare S3 page 7 with S2 page 17');
  expect(pair.citations.map(c => c.tag).sort()).toEqual(['S2:p17', 'S3:p7']);
  const partial = await store.groundSources(book, 'Questions 3 and 77', 18000, c.sourceRefs);
  expect(partial.promptText).toContain('PROMPT3-A');
  expect(partial.locationNotes?.join(' ')).toContain('Unmatched question numbers: 77');
});

it('检索目录和正文均不带出下一道题目', async () => {
  const b = await store.createBook({
    title: '练习',
    overview: '',
    learningMode: 'review',
    sources: [{ kind: 'file', title: '卷', content: '## Problem 6\nFind x.\n## Problem 7\nUNRELATED_ANSWER' }],
    chapters: [{ ...chapter, sourceRefs: ['S1'] }],
  });
  const g = await store.groundSources(b, '第6题', 18000, b.chapters[0]!.sourceRefs);
  expect(g.promptText).toContain('Find x');
  expect(g.promptText).not.toContain('UNRELATED_ANSWER');
});

it('紧凑讲解也能在长英文题库里按中文小题号直达原题和解答，不依赖向量或短词命中', async () => {
  const long = (answer: boolean) => {
    const source = paper(answer, answer ? 12 : 2);
    return { ...source, content: source.content.replaceAll('lake', 'very large and very deep lake') };
  };
  const b = await store.createBook({
    title: '复习',
    overview: '',
    learningMode: 'review',
    sources: [long(false), long(true)],
    chapters: [{ title: '方法', summary: '', keyConcepts: [], sourceRefs: ['S1', 'S2'] }],
  });
  const ids = b.chapters[0]!.sourceRefs!;
  const result = await store.groundSources(b, '针对指定题目', 18000, ids, '', {
    methods: [{ name: '解法', queries: ['第6题'], sourceIds: ids, scope: [] }],
    scopeSourceIds: [],
    excluded: [],
    restricted: true,
  });
  expect(result.promptText).toContain('PROMPT6-A');
  expect(result.promptText).toContain('SOLUTION6-B');
  expect(result.promptText).not.toContain('PROMPT16-A');
});

it('同词错号不能顶替点名原题或解答', async () => {
  const b = await store.createBook({
    title: '练习',
    overview: '',
    learningMode: 'review',
    sources: [
      { kind: 'file', title: '卷', content: '<!-- page:9 -->\n## Problem 26\nFind the price of the smartphone.' },
    ],
    chapters: [{ ...chapter, sourceRefs: ['S1'] }],
  });
  const id = b.sources![0]!.id;
  const g = await store.groundSources(b, '定价', 18000, [id], '', {
    methods: [{ name: '定价', queries: ['Problem 25', 'smartphone'], scope: [], sourceIds: [id] }],
    scopeSourceIds: [],
    excluded: [],
  });
  expect(g.promptText).not.toContain('Problem 26');
  expect(g.evidence?.[0]?.examples).toEqual([]);
});

it('点名页码时只取指定的页，比较时分别对齐各自页码，剩余页排除本章已经引用过的页', async () => {
  const { book, c } = await setup();
  const named = await store.groundSources(
    book,
    '看第二份',
    18000,
    c.sourceRefs,
    c.summary,
    undefined,
    '按 S2 第17页来',
  );
  expect(named.citations.map(c => c.tag)).toEqual(['S2:p17']);
  const pair = await store.groundSources(
    book,
    '对比',
    18000,
    c.sourceRefs,
    c.summary,
    undefined,
    '把 S3 第7页与 S2 第17页对照',
  );
  expect(pair.citations.map(c => c.tag).sort()).toEqual(['S2:p17', 'S3:p7']);
  c.nodes.n = {
    id: 'n',
    title: '例题',
    parentId: null,
    childrenIds: [],
    kind: 'lecture',
    createdAt: '',
    updatedAt: '',
    content: '原题',
    citations: named.citations,
    status: 'ready',
  };
  const more = await store.groundSources(
    book,
    '讲其他部分',
    18000,
    c.sourceRefs,
    c.summary,
    undefined,
    '根据S2剩余页码补充',
    c,
  );
  expect(more.citations.length).toBeGreaterThan(2);
  expect(more.citations.every(x => x.sourceIndex === 2 && x.pageNum !== 17)).toBe(true);
});

it('同页不同题及跨页题干按原文边界拆分，续页不丢、下一题不混入', async () => {
  const content =
    '<!-- page:1 -->\n## Problem 5\nnot5\n## Problem 6\nfirst6\n<!-- page:2 -->\nrest6\n## Problem 7\nnot7';
  const b = await store.createBook({
    title: '练习',
    overview: '',
    learningMode: 'review',
    sources: [{ kind: 'file', title: '卷', content }],
    chapters: [{ ...chapter, sourceRefs: ['S1'] }],
  });
  const g = await store.groundSources(b, '第6题', 18000, b.chapters[0]!.sourceRefs);
  expect(g.promptText).toContain('first6');
  expect(g.promptText).toContain('rest6');
  expect(g.promptText).not.toMatch(/not5|not7/);
  expect(g.citations.map(t => t.tag)).toEqual(['S1:p1', 'S1:p2']);
});

it('逐题精讲保留第七节并覆盖全部原题，续讲与节点重试均只按本节目标找同号题和答案', async () => {
  const { book, c } = await setup();
  const goals = ['第1–3题', '第22题', '第6—8题', '第4题', '第11、12题', '第13、14题', '第25、26题'];
  const plans =
    '<<<OUTLINE_JSON>>>\n' +
    JSON.stringify({ parts: goals.map((goal, i) => ({ title: '主题' + (i + 1), goal: '学习' + goal })) }) +
    '\n<<<PART_1>>>\n';
  const prompts: string[] = [];
  const aiProvider = {
    async streamText(p: any) {
      prompts.push(p.messages.map((m: any) => m.content).join('\n'));
      const text = (prompts.length === 1 ? plans : '') + '原题及解答。';
      p.onDelta(text);
      return { text, providerUsed: 'api-key', modelUsed: 'test' };
    },
  };
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error();
  server.on('request', createApp({ port: addr.port, aiProvider, bookStore: store } as unknown as CreateAppOptions));
  const origin = 'http://127.0.0.1:' + addr.port;
  const post = async (path: string) => {
    const res = await fetch(origin + '/api/books/' + book.id + '/chapters/' + c.id + path, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: '{}',
    });
    const text = await res.text();
    expect(res.ok, text).toBe(true);
    const end = text
      .split('\n\n')
      .filter(s => s.startsWith('data:'))
      .map(s => JSON.parse(s.slice(5)))
      .at(-1);
    expect(end.type, end.message).toBe('done');
    return end;
  };
  try {
    const root = await post('/generate');
    expect(root.outline.parts[6].goal).toContain('第25、26题');
    const { askedProblems } = await import('../src/ai/numbered-recall.js');
    const covered = new Set(root.outline.parts.flatMap((p: any) => askedProblems(p.title + ' ' + p.goal)));
    expect(covered.size).toBe(26);
    // Simulate the old parser that persisted only its first six groups.
    const legacy = { ...root.outline, parts: root.outline.parts.slice(0, 6) };
    store.database
      .prepare('UPDATE chapters SET outline_json=? WHERE book_id=? AND id=?')
      .run(JSON.stringify(legacy), book.id, c.id);
    await post('/parts/part_2/generate');
    const repaired = (await store.getBook(book.id))!.chapters[0]!;
    expect(repaired.outline!.parts.slice(0, 6).map(p => p.goal)).toEqual(legacy.parts.map((p: any) => p.goal));
    expect(repaired.nodes[root.node.id]!.content).toBe(root.node.content);
    expect(new Set(repaired.outline!.parts.flatMap(p => askedProblems(p.title + ' ' + p.goal))).size).toBe(26);
    const next = await post('/parts/part_3/generate');
    await post('/nodes/' + next.node.id + '/retry');
    expect(prompts[1]).toContain('PROMPT22-A');
    expect(prompts[1]).not.toContain('PROMPT26-A');
    for (const prompt of prompts.slice(2)) {
      for (const n of [6, 7, 8])
        for (const role of ['PROMPT', 'SOLUTION']) expect(prompt).toContain(role + n + '-A');
      expect(prompt).not.toContain('PROMPT26-A');
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

it('按当前小节第 6—8 题精确调取两卷同号原题和答案，页码不同且不受章名 26 题影响', async () => {
  const { book, c } = await setup();
  for (const target of ['合讲第6—8题', '第 6、7 和 8 题', 'Problems 6 to 8', 'Q6–Q8']) {
    const g = await store.groundSources(book, chapter.title + ' ' + target, 18000, c.sourceRefs, chapter.summary);
    expect(g.citations.map(t => t.tag).sort(), target).toEqual([
      'S2:p17',
      'S2:p18',
      'S2:p19',
      'S3:p7',
      'S3:p8',
      'S3:p9',
    ]);
    for (const i of [6, 7, 8])
      for (const suffix of ['A', 'B'])
        for (const role of ['SOLUTION', 'PROMPT']) {
          expect(g.promptText).toContain(role + i + '-' + suffix);
        }
    expect(g.promptText).not.toMatch(/WRONG-SOURCE|PROMPT26|SOLUTION16/);
    expect(g.promptText.length).toBeLessThanOrEqual(18000);
  }
});
