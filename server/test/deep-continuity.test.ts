import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  buildChapterLecturePrompt, buildChapterPartPrompt, buildFollowupPrompt,
  buildLegacyContinueMainlinePrompt, buildTrunkContinuationPrompt,
} from '../src/ai/prompts.js';
import type { StreamTextParams } from '../src/ai/provider.js';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { BookStore } from '../src/storage/book-store.js';
import type { Book, Chapter, ChapterOutline, KnowledgeNode } from '../src/types.js';

function fixture(explanationLanguage: 'zh-CN' | 'en' = 'zh-CN') {
  const outline: ChapterOutline = {
    createdAt: '',
    parts: ['Counts', 'Units', 'Scale', 'Axes', 'Slope'].map((title, i) => ({
      title, index: i + 1, id: 'p' + i, goal: 'Calculate ' + title, nodeId: i < 4 ? 'n' + i : undefined,
    })),
  };
  const priorPartNodes = outline.parts.slice(0, 3).map((part, i): KnowledgeNode => ({
    id: part.nodeId!, outlinePartId: part.id, title: part.title, kind: i ? 'trunk' : 'lecture',
    parentId: i ? 'n' + (i - 1) : null, childrenIds: i < 2 ? ['n' + (i + 1)] : [],
    status: i === 0 ? 'ready' : i === 1 ? 'error' : 'streaming',
    content: i === 0 ? 'Known result' : 'Unfinished draft ' + i, createdAt: '', updatedAt: '',
  }));
  const chapter: Chapter = {
    id: 'c', title: 'Graph', summary: '', keyConcepts: [], index: 1, rootNodeId: 'n0',
    status: 'ready', updatedAt: '', outline, nodes: Object.fromEntries(priorPartNodes.map(n => [n.id, n])),
  };
  const book: Book = {
    id: 'b', title: 'Data', overview: '', chapters: [chapter], explanationLanguage, createdAt: '', updatedAt: '',
    diagnostic: {
      summary: 'Can count.\nNeeds help with scales. ' + 'x'.repeat(300) + 'summary tail',
      answers: [], questions: [{ id: 'q', question: 'Raw question', options: ['a', 'b'], topicTag: 'graph' }],
      completedAt: '',
    },
  };
  return { book, chapter, outline, priorPartNodes, partIndex: 4 };
}

it.each(['zh-CN', 'en'] as const)('深学首讲和续讲按同一问题推进，只有完成的前文可供衔接（%s）', language => {
  const f = fixture(language);
  const { book, chapter, priorPartNodes } = f;
  const en = language === 'en';
  const part = buildChapterPartPrompt(f);
  const legacy = buildLegacyContinueMainlinePrompt({ book, chapter, existingTrail: priorPartNodes });
  const trunk = buildTrunkContinuationPrompt({ book, chapter, parentNodeId: 'n2', question: 'What changes?' });
  for (const prompt of [buildChapterLecturePrompt(book, chapter), part, legacy]) {
    expect(prompt.instructions).toContain('"foreign"');
    expect(prompt.instructions).toContain('"steps"');
    expect(prompt.instructions).toMatch(en ? /exactly one guided single-choice quiz/ : /每节只嵌入一张带 guide/);
  }
  expect(trunk.instructions).not.toContain('"foreign"');
  const practice = buildFollowupPrompt({book,chapter,parentNodeId:'n0',question:en ? 'Give a multiple-choice quiz' : '出道选择题'});
  expect(practice.instructions).toContain('"foreign"');
  for (const prompt of [buildChapterLecturePrompt(book, chapter), part, legacy, trunk]) {
    expect(prompt.instructions).toMatch(en ? /one problem.*one concrete example.*counterexample.*can now do/ : /一个问题.*一个具体例子.*反例.*现在能做什么.*下一步/);
    expect(prompt.messages[0]!.content).toContain('Can count. Needs help with scales.');
    expect(prompt.messages[0]!.content).not.toMatch(/summary tail|Raw question/);
  }
  for (const prompt of [part, legacy, trunk]) {
    const text = prompt.messages[0]!.content;
    expect(text).toContain('Known result');
    expect(text).not.toContain('Unfinished draft');
    expect(text).toMatch(en ? /not covered: Units, Scale.*one sentence/ : /前置小节：Units、Scale.*一句话/);
  }
  const roadmap = part.messages[0]!.content;
  expect(roadmap).toContain(en ? '[covered] Counts' : '（已讲） Counts');
  for (const title of ['Units', 'Scale', 'Axes']) {
    expect(roadmap).toContain((en ? '[not covered] ' : '（暂未讲） ') + title);
  }
  expect(legacy.messages[0]!.content).toContain(en ? 'Already covered (1 ' : '共 1 节');
});

it('已关联但没有正文、正在重写和未生成的小节均不算已讲，补讲时不把后续节算作前提', () => {
  const f = fixture();
  f.chapter.nodes.n0!.content = '   ';
  Object.assign(f.chapter.nodes.n1!, { status: 'ready', generationToken: 'writing' });
  delete f.outline.parts[2]!.nodeId;
  const text = buildChapterPartPrompt({ ...f, partIndex: 3 }).messages[0]!.content;
  expect(text).not.toMatch(/（已讲）|前序已讲内容摘要|Unfinished draft/);
  expect(text).toContain('前置小节：Counts、Units、Scale。');
  expect(text).toContain('（后续待讲） Slope');
});

it('旧章续讲排除残稿后，保留后续已完成小节的原序号和内容', () => {
  const { book, chapter, priorPartNodes } = fixture();
  delete chapter.outline;
  for (const node of priorPartNodes) delete node.outlinePartId;
  Object.assign(chapter.nodes.n2!, { status: 'ready', content: 'Third result' });
  const prompt = buildLegacyContinueMainlinePrompt({ book, chapter, existingTrail: priorPartNodes });
  const text = prompt.messages[0]!.content;
  expect(text).toContain('共 2 节');
  expect(text).toContain('已讲第 3 节 · Scale】\nThird result');
  expect(text).toContain('前置小节：Units。');
  expect(text).not.toContain('Unfinished draft');
});

it('只在普通深学分支带入本书摸底，发散分支、接着问和下级分支均不带入', () => {
  const { book, chapter } = fixture();
  const ask = { book, chapter, parentNodeId: 'n0', question: 'Which axis?' };
  const divergent: KnowledgeNode = {
    ...chapter.nodes.n0!, id: 'd', kind: 'leaf', parentId: 'n0', childrenIds: [], branchStyle: 'divergent',
  };
  chapter.nodes.d = divergent;
  expect(buildFollowupPrompt(ask).messages[0]!.content).toContain('Can count.');
  for (const prompt of [
    buildFollowupPrompt({ ...ask, branchStyle: 'divergent' }),
    buildFollowupPrompt({ ...ask, parentNodeId: 'd', beforeTurnId: 'next' }),
    buildFollowupPrompt({ ...ask, parentNodeId: 'd', branchStyle: 'child' }),
    buildTrunkContinuationPrompt({ ...ask, parentNodeId: 'd' }),
  ]) expect(prompt.messages[0]!.content).not.toContain('Can count.');
});

it('在中断处追问时保留划词或直接指向的片段，不把更早的残稿当作前文', () => {
  const { book, chapter } = fixture();
  const ask = { book, chapter, parentNodeId: 'n2', question: '这一步怎么算？' };
  const anchored = buildFollowupPrompt({ ...ask, anchor: { quote: 'selected', prefix: '', suffix: '' } });
  expect(anchored.messages[0]!.content).toContain('selected');
  expect(anchored.messages[0]!.content).not.toContain('Unfinished draft');
  const text = buildFollowupPrompt(ask).messages[0]!.content;
  expect(text).toContain('残稿片段：Unfinished draft 2');
  expect(text).not.toContain('Unfinished draft 1');
});

it.each(['fast', 'review'] as const)('%s 续讲和追问不新增深学要求或摸底', learningMode => {
  const f = fixture();
  const book = { ...f.book, learningMode };
  const ask = { book, chapter: f.chapter, parentNodeId: 'n0', question: 'Which axis?' };
  for (const prompt of [
    buildChapterPartPrompt({ ...f, book }), buildFollowupPrompt(ask), buildTrunkContinuationPrompt(ask),
    buildLegacyContinueMainlinePrompt({ ...ask, existingTrail: f.priorPartNodes }),
  ]) {
    expect(prompt.instructions).not.toContain('一个具体例子贯穿');
    expect(prompt.messages[0]!.content).not.toContain('Can count.');
  }
});

it('新生成、重生成和节点重试都按本节目标取材，只沿完整前文取最近五条未掌握的普通旁支疑问', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leafbook-deep-'));
  const store = new BookStore(dir);
  const server = createServer();
  try {
    const f = fixture();
    const book = await store.createBook({
      title: f.book.title, overview: '', learningMode: 'deep', diagnostic: f.book.diagnostic, chapters: [f.chapter],
    });
    const chapter = book.chapters[0]!;
    await store.mutateBook(book.id, current => {
      const ch = current.chapters[0]!;
      Object.assign(ch, { nodes: f.chapter.nodes, rootNodeId: 'n0', outline: f.outline, status: 'ready' });
      const leaf = (id: string, parentId: string, question: string) => {
        ch.nodes[parentId]!.childrenIds.push(id);
        const node: KnowledgeNode = {
          id, parentId, question, kind: 'leaf', childrenIds: [], title: id, status: 'ready',
          content: 'Branch reply', createdAt: current.createdAt, updatedAt: current.updatedAt,
        };
        ch.nodes[id] = node;
        return node;
      };
      for (let i = 0; i < 6; i++) leaf('q' + i, 'n0', 'Signal-' + i);
      leaf('duplicate', 'n0', 'Signal-5');
      leaf('known', 'n0', 'Mastered question').mastery = 'mastered';
      leaf('side', 'n0', 'Divergent question').branchStyle = 'divergent';
      leaf('nested', 'side', 'Divergent child');
      leaf('draft', 'n1', 'Question on draft');
    });
    const queries = vi.spyOn(store, 'groundSources');
    const prompts: string[] = [];
    const aiProvider = {
      async streamText(input: StreamTextParams) {
        prompts.push(input.messages.map(m => m.content).join('\n'));
        const text = 'Section body';
        input.onDelta?.(text);
        return { text, providerUsed: 'api-key', modelUsed: 'test' };
      },
    };
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    server.on('request', createApp({ port: address.port, bookStore: store, aiProvider } as unknown as CreateAppOptions));
    const origin = 'http://127.0.0.1:' + address.port;
    const post = async (path: string, regenerate = false) => {
      const res = await fetch(`${origin}/api/books/${book.id}/chapters/${chapter.id}/${path}`, {
        method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ regenerate }),
      });
      const text = await res.text();
      expect(res.ok, text).toBe(true);
      const events = text.split('\n\n').filter(s => s.startsWith('data: '));
      const done = JSON.parse(events.at(-1)!.slice(6));
      expect(done.type, done.message).toBe('done');
      return done.nodeId;
    };
    const id = await post('parts/p4/generate');
    await post('parts/p4/generate', true);
    await post('nodes/' + id + '/retry');
    expect(prompts).toHaveLength(3);
    expect(queries.mock.calls.map(call => call[1])).toEqual(Array(3).fill('Graph Slope Calculate Slope'));
    for (const text of prompts) {
      expect(text).toContain('前置小节：Units、Scale、Axes。');
      expect(text).toContain('Known result');
      expect(text.match(/Signal-\d/g)).toEqual(['Signal-1', 'Signal-2', 'Signal-3', 'Signal-4', 'Signal-5']);
      expect(text).not.toMatch(/Unfinished draft|Section body|Branch reply|Divergent|Mastered question|Question on draft/);
    }
    await post('generate', true);
    await post('nodes/n0/retry');
    expect(queries.mock.calls.slice(3).map(call => call[1])).toEqual(Array(2).fill('Graph Counts Calculate Counts'));
    await post('parts/p1/generate', true);
    await post('nodes/' + id + '/retry');
    expect(prompts.at(-1)).toContain('（已讲） Units');
    expect(prompts.at(-1)).toContain('前置小节：Scale、Axes。');
    expect(prompts.at(-1)).toContain('Question on draft');
    expect(prompts).toHaveLength(7);
  } finally {
    server.closeAllConnections();
    server.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
