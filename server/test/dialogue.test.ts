import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { BookStore, exportBookMarkdown } from '../src/storage/book-store.js';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { deletionScope, deletionVersion } from '../src/outline-snapshot.js';

let dir: string, store: BookStore, url: string, endpoint: string, bookId: string, chapterId: string;
let server: ReturnType<typeof createServer>;
let replies: string[], inputs: string[];
const send = async (path: string, body: object = {}, method = 'POST') => {
  const r = await fetch(endpoint + path, {
    method,
    headers: { origin: url, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(JSON.parse(text).error.message);
  return r.headers.get('content-type')?.includes('event-stream')
    ? text
        .split('\n\n')
        .filter(s => s.startsWith('data: '))
        .map(s => JSON.parse(s.slice(6)))
    : JSON.parse(text);
};
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sb-discussion-'));
  store = new BookStore(dir);
  const book = await store.createBook({
    title: '课程',
    overview: '',
    chapters: [{ title: '章', summary: '', keyConcepts: [] }],
    sources: [{ kind: 'text', title: '教材', content: '可核实的课程片段以及公式。' }],
  });
  bookId = book.id;
  chapterId = book.chapters[0]!.id;
  await store.mutateBook(bookId, b => {
    const c = b.chapters[0]!;
    c.rootNodeId = 'root';
    c.status = 'ready';
    const fields = { status: 'ready' as const, createdAt: b.createdAt, updatedAt: b.updatedAt };
    c.nodes.root = {
      ...fields,
      id: 'root',
      kind: 'lecture',
      title: '主讲',
      childrenIds: ['a'],
      parentId: null,
      content: '主线正文',
    };
    c.nodes.a = {
      ...fields,
      id: 'a',
      kind: 'leaf',
      title: '定义',
      childrenIds: ['child'],
      parentId: 'root',
      question: '什么是速度？',
      content: '原回答',
      mastery: 'mastered',
    };
    c.nodes.child = {
      ...fields,
      id: 'child',
      kind: 'leaf',
      title: '下级',
      childrenIds: [],
      parentId: 'a',
      question: '子问题',
      content: '下级原文',
    };
  });
  server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error();
  url = 'http://127.0.0.1:' + addr.port;
  endpoint = url + '/api/books/' + bookId + '/chapters/' + chapterId + '/nodes/a';
  replies = [];
  inputs = [];
  const aiProvider = {
    async streamText(p: any) {
      inputs.push(p.messages.map((m: any) => m.content).join('\n'));
      const text = replies.shift() ?? '测试回答';
      p.onDelta?.(text);
      if (text === '断开') throw Error('测试中断');
      return { text, providerUsed: 'api-key', modelUsed: 'fixture' };
    },
  };
  server.on('request', createApp({ port: addr.port, bookStore: store, aiProvider } as unknown as CreateAppOptions));
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});
const chapter = async () => (await store.getBook(bookId))!.chapters[0]!;
const node = async () => (await chapter()).nodes.a!;
it('上一页和下一页沿用真实引用，重试按当时的前一轮取原文，不读后来的页', async () => {
  await store.addBookSource(bookId, {
    kind: 'file', title: 'Workbook', meta: { docFormat:'pdf', pageCount: 8 },
    content: Array.from({length:8}, (_,i) => '<!-- page:'+(i+1)+' -->\nPAGE_TEXT_'+(i+1)+' verified data.').join('\n'),
  });
  await store.setBookLearningMode(bookId,'review');
  await store.mutateBook(bookId,book => { book.chapters[0]!.nodes.a!.anchor={quote:'S2 第3页',prefix:'',suffix:''}; });
  replies.push('开头 [S2:p3]','后续 [S2:p4]','再后续 [S2:p5]','读前页 [S2:p4]','另一处 [S2:p7]','再往下 [S2:p8]','再答 [S2:p5]');
  await send('/turns',{question:'只看 s2p3'});
  await send('/turns',{question:'接着讲下一页的答案'});
  await send('/turns',{question:'再往下一页'});
  await send('/turns',{question:'Explain the previous page.'});
  const turn = (await node()).turns![2]!;
  await send('/turns',{question:'只读 S2 第7页'});
  await send('/turns',{question:'只看下一页'});
  await send('/turns/'+turn.id+'/retry');
  expect(inputs.map(text => text.match(/PAGE_TEXT_\d/g))).toEqual(
    [3,4,5,4,7,8,5].map(n=>['PAGE_TEXT_'+n]),
  );
  expect((await node()).turns![2]?.citations?.map(c=>c.tag)).toEqual(['S2:p5']);
});

it('重试已有的子分支时不让父分支后来读到的页改掉翻页起点', async () => {
  await store.addBookSource(bookId,{kind:'file',title:'Workbook',content:
    Array.from({length:9},(_,i)=>'<!-- page:'+(i+1)+' -->\nTEST_PAGE_'+(i+1)+' printed text.').join('\n')});
  await store.setBookLearningMode(bookId,'review');
  replies.push('题面 [S2:p3]','解答 [S2:p4]','换一题 [S2:p7]','重新讲解答 [S2:p4]');
  await send('/turns',{question:'只看S2p3'});
  const child=(await send('/ask',{role:'leaf',question:'只看下一页'})).at(-1).node;
  await send('/turns',{question:'只看S2p7'});
  endpoint = endpoint.slice(0,-1) + child.id;
  await send('/retry',{regenerate:true});
  expect(inputs.map(text => text.match(/TEST_PAGE_\d/g))).toEqual([3,4,7,4].map(n=>['TEST_PAGE_'+n]));
});

it('收进主线后重试某轮，只沿用那一轮之前的对话，当前请求不让已完成的正文变成残稿', async () => {
  replies.push('前轮完整推理', '第二轮原稿', '重新解释');
  await send('/turns', { question:'前轮提问' });
  await send('/turns', { question:'继续解释' });
  const turn = (await node()).turns![1]!;
  await store.updateNode(bookId, chapterId, 'a', {kind:'trunk'});
  await send('/turns/' + turn.id + '/retry');
  expect(inputs[2]).toContain('前轮完整推理');
  expect(inputs[2]).not.toMatch(/残稿片段|第二轮原稿/);
});

it('原地问两轮，重试只带前文，切换单一答案版本，备份重开保留历史，删除不动下级', async () => {
  replies.push('第一轮答案 [S1]', '第二轮答案', '另一种第一轮', '替换原回答');
  const events = await send('/turns', { question: '第一次追问' });
  expect(events.at(-1)).toMatchObject({ type: 'done', nodeId: 'a' });
  await send('/turns', { question: '第二次追问' });
  const first = (await node()).turns![0]!;
  expect(inputs[1]).toContain('第一轮答案');
  expect(inputs[1]).toContain('第一次追问');
  expect(inputs[1]).toContain('原回答');
  expect(Object.keys((await chapter()).nodes)).toHaveLength(3);
  expect(first.citations?.[0]?.tag).toBe('S1');
  await send('/turns/' + first.id + '/retry');
  expect(inputs[2]).not.toContain('第二轮答案');
  expect(inputs[2]).not.toContain('第一轮答案');
  expect((await node()).turns![0]).toMatchObject({ version: 2, versionCount: 2, content: '另一种第一轮' });
  await send('/retry');
  expect((await node()).versionCount).toBe(2);
  await send('/version', { turnId: first.id, version: 1, from: 2 }, 'PATCH');
  await send('/version', { version: 1, from: 2 }, 'PATCH');
  const restored = await node();
  expect(restored).toMatchObject({ content: '原回答', childrenIds: ['child'], mastery: 'mastered', title: '定义' });
  expect(restored.turns![0]!.content).toContain('第一轮答案');
  expect(restored.turns![1]!.content).toContain('第二轮答案');
  expect((await chapter()).nodes.child!.content).toBe('下级原文');
  const markdown = exportBookMarkdown((await store.getBook(bookId))!);
  expect(markdown).toContain('第二次追问');
  expect(markdown).toContain('4 条追问');
  expect(markdown).not.toContain('另一种第一轮');
  const backup = (await store.exportBackup(bookId))!;
  const copy = await store.restoreBackup(backup);
  const copyNode = await store.selectAnswerVersion(copy.id, chapterId, 'a', { version: 2, from: 1 });
  expect(copyNode.content).toBe('替换原回答');
  const changed = await store.selectAnswerVersion(copy.id, chapterId, 'a', { version: 2, from: 1, turnId: first.id });
  expect(changed.turns![0]!.content).toBe('另一种第一轮');
  await send('/turns/' + first.id, { updatedAt: restored.turns![0]!.updatedAt }, 'DELETE');
  expect((await node()).turns!.map(t => t.content)).toEqual(['第二轮答案']);
  const c = await chapter();
  await store.deleteNodeSubtree(bookId, chapterId, 'a', {
    confirmed: true,
    version: await deletionVersion(deletionScope(c, 'a').snapshot),
  });
  expect((await store.exportBackup(bookId))?.answerVersions ?? []).toEqual([]);
});

it('重写失败保留上版，旧页面的删除与切换会被拒绝，搜索跟随当前答案', async () => {
  replies.push('初稿 abcmarker', '断开', '终稿 xyzmarker', '第三稿');
  await send('/turns', { question: '指标' });
  const first = (await node()).turns![0]!;
  expect((await store.searchNodes('abcmarker'))[0]?.snippet).toContain('abcmarker');
  const retry = '/turns/' + first.id + '/retry';
  const failed = await send(retry);
  expect(failed.at(-1)).toMatchObject({ type: 'error' });
  expect((await node()).turns![0]).toMatchObject({ content: '初稿 abcmarker', status: 'ready' });
  expect((await store.exportBackup(bookId))?.answerVersions).toBeUndefined();
  await send(retry);
  expect(await store.searchNodes('abcmarker')).toHaveLength(0);
  expect((await store.searchNodes('xyzmarker', { bookId }))[0]?.snippet).toContain('xyzmarker');
  await expect(send('/turns/' + first.id, { updatedAt: first.updatedAt }, 'DELETE')).rejects.toThrow('已变化');
  await expect(send('/version', { turnId: first.id, from: 1, version: 2 }, 'PATCH')).rejects.toThrow('已变化');
  await send('/version', { turnId: first.id, from: 2, version: 1 }, 'PATCH');
  await send(retry);
  expect((await node()).turns![0]).toMatchObject({ version: 3, versionCount: 3, content: '第三稿' });
  const backup = (await store.exportBackup(bookId))!;
  expect(backup.answerVersions).toHaveLength(2);
  await expect(store.restoreBackup({ ...backup, answerVersions: backup.answerVersions!.slice(1) })).rejects.toThrow(
    '历史记录不完整',
  );
  const empty = structuredClone(backup);
  empty.chapters[0]!.nodes.a!.turns![0]!.content = '';
  await expect(store.restoreBackup(empty)).rejects.toThrow('历史记录不完整');
  expect((await node()).childrenIds).toEqual(['child']);
});

it('中断重启仅恢复正在写入的追问，重试早期空白轮时不能写到最后一轮', async () => {
  const now = new Date().toISOString();
  await store.prepareGeneration(bookId, chapterId, c => {
    const owner = c.nodes.a!;
    owner.generationToken = 'working';
    owner.turns = [
      { id: 'early', question: '第一轮', status: 'streaming', content: '', createdAt: now, updatedAt: now },
      { id: 'later', question: '第二轮', status: 'ready', content: '后来的答案', createdAt: now, updatedAt: now },
    ];
  });
  expect(await store.checkpointStreamingNode(bookId, chapterId, 'a', 'stale', '迟到', 'early')).toBe(false);
  expect(await store.checkpointStreamingNode(bookId, chapterId, 'a', 'working', '写错位置', 'later')).toBe(false);
  expect(await store.checkpointStreamingNode(bookId, chapterId, 'a', 'working', '已写一半', 'early')).toBe(true);
  await expect(store.deleteDiscussionTurn(bookId, chapterId, 'a', 'early', now)).rejects.toThrow('生成结束');
  await expect(store.updateNode(bookId, chapterId, 'a', { kind:'trunk' })).rejects.toThrow('正在生成');
  await expect(store.updateNode(bookId, chapterId, 'a', { parentId:'root' })).rejects.toThrow('正在生成');
  store.close();
  store = new BookStore(dir);
  expect(await node()).toMatchObject({
    content: '原回答',
    status: 'ready',
    turns: [
      { id: 'early', content: '已写一半', status: 'error' },
      { id: 'later', content: '后来的答案', status: 'ready' },
    ],
  });
  expect((await node()).generationToken).toBeUndefined();
  expect((await store.searchNodes('一半')).map(h => h.nodeId)).toEqual(['a']);
  expect((await store.searchNodes('后来')).map(h => h.nodeId)).toEqual(['a']);
});

it('旧中断的分支与节点内回答都能从原句接续，不重复末句或动到子节点，完成稿不能误接', async () => {
  await store.mutateBook(bookId, b => {
    const n = b.chapters[0]!.nodes.a!;
    n.status = 'error';
    n.content = '上一次从定义出发，由此可以';
    n.turns = [
      {
        id: 'broken',
        question: '举例',
        content: '在这个例子里',
        status: 'error',
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
      },
    ];
  });
  replies.push('由此可以得到结论。', '例子里有两项。');
  const events = await send('/retry', { resume: true });
  expect(events[0].node.content).toBe('上一次从定义出发，由此可以');
  expect(inputs[0]).toContain('上一次从定义出发，由此可以');
  expect((await node()).content).toBe('上一次从定义出发，由此可以得到结论。');
  await expect(send('/retry', { resume: true })).rejects.toThrow('只有');
  const turn = await send('/turns/broken/retry', { resume: true });
  expect(turn.at(-1).node.turns[0]).toMatchObject({
    status: 'ready',
    content: '在这个例子里有两项。',
    versionCount: 2,
  });
  expect((await node()).childrenIds).toEqual(['child']);
  await send('/version', { version: 1, from: 2 }, 'PATCH');
  expect(await node()).toMatchObject({ content: '上一次从定义出发，由此可以', status: 'error' });
  replies.push('由此可以');
  const duplicate = await send('/retry', { resume: true });
  expect(duplicate.at(-1)).toMatchObject({ type: 'error' });
  expect((await node()).versionCount).toBe(2);
});
