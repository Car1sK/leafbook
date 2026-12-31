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

async function twoPapers(missing = false) {
  await store.setBookLearningMode(bookId, 'review');
  for (const year of [2025, 2026]) {
    await store.addBookSource(bookId, {
      kind: 'file', title: year+'期末试卷', meta:{docFormat:'pdf',pageCount:1},
      content: '<!-- page:1 -->\n' + (missing && year===2026 ? '' :
        '## 第3题\n条件-'+year+' 已知均值为5。\n（1）求样本均值。\n（2）为什么不能等于总体均值？\n答案：密答-'+year+'。\n') +
        '## 第4题\n干扰-'+year+' 计算标准差。',
    });
  }
  await store.mutateBook(bookId,b=>{ b.chapters[0]!.sourceRefs=b.sources!.slice(1).map(s=>s.id); });
}

it('复习档按年份和卷名点题，不掺同章同号题，缺题不换卷', async () => {
  await twoPapers();
  replies.push('这里是原题 [S3:p1]','两卷对照 [S2:p1] [S3:p1]');
  await send('/turns',{question:'2026期末试卷第3题怎么做？'});
  expect(inputs[0]).toContain('条件-2026');
  expect(inputs[0]).not.toMatch(/条件-2025|干扰-/);
  await send('/turns',{question:'比较2025期末试卷第3题和2026期末试卷第4题'});
  expect(inputs[1]).toContain('条件-2025');
  expect(inputs[1]).toContain('干扰-2026');
  expect(inputs[1]).not.toMatch(/条件-2026|干扰-2025/);
});

it('只要原题且指定卷缺题时，不拿同号题补位或泄露历史答案',async()=>{
  await twoPapers(true);
  replies.push('另卷答案 暗号-OLD [S2:p1]','没有找到');
  await send('/turns',{question:'S2 第3题怎么做？'});
  await send('/turns',{question:'只要2026期末试卷第3题原题，别告诉我答案'});
  expect(inputs[1]).not.toMatch(/条件-|干扰-|密答|暗号-OLD/);
  expect(inputs[1]).toMatch(/未找到|未定位/);
});

it('同页接续到小问，即便回答省略引文也能回到原题，换卷和重试分开取材',async()=>{
  await twoPapers();
  replies.push('按均值解题','第2问 [S3:p1]','换到前一年 [S2:p1]','重做 [S3:p1]');
  await send('/turns',{question:'讲2026年期末卷第三题'});
  const t=(await send('/turns',{question:'第二问为什么不等于？'})).at(-1).node.turns[1];
  await send('/turns',{question:'那2025期末试卷第3题呢'});
  await send('/turns/'+t.id+'/retry',{regenerate:true});
  for(const i of [0,1,3]){
    expect(inputs[i]).toContain('条件-2026');
    expect(inputs[i]).not.toMatch(/条件-2025|干扰-/);
  }
  expect(inputs[2]).toContain('条件-2025');
  expect(inputs[2]).not.toMatch(/条件-2026|干扰-/);
});

it('复习档锁定后置卷名和年份，缺题不去其他卷补齐',async()=>{
  await twoPapers(true);
  for(const question of ['讲解第3题，来自2026期末试卷','只要原题，2026年的第3题','2026 期末试卷 第3题原题，别给答案']){
    replies.push('缺题');
    await send('/turns',{question});
    expect(inputs.at(-1)).not.toMatch(/条件-|干扰-|密答/);
    expect(inputs.at(-1)).toMatch(/未找到|未定位/);
  }
});
it('编号与卷名混写、显式排除卷和同卷小问',async()=>{
  await twoPapers();
  replies.push('两卷对比','均值','继续');
  await send('/turns',{question:'S3 第3题对比2025期末试卷第4题'});
  expect(inputs[0]).toMatch(/条件-2026/);
  expect(inputs[0]).toMatch(/干扰-2025/);
  expect(inputs[0]).not.toMatch(/干扰-2026|条件-2025/);
  await send('/turns',{question:'别用 S2，只看 S3 第3题第1问'});
  expect(inputs[1]).toContain('求样本均值');
  expect(inputs[1]).not.toMatch(/条件-2025|不能等于|干扰-/);
  await send('/turns',{question:'那（2）呢？'});
  expect(inputs[2]).toMatch(/为什么不能等于总体均值/);
  expect(inputs[2]).not.toMatch(/干扰-|条件-2025/);
});

it('两组卷题的小问分别匹配，题中年份不作为卷别，再问整题取回全部小问',async()=>{
  await twoPapers();
  replies.push('比较两年份','第二问','原题','解释第二道');
  await send('/turns',{question:'比较 S2 第3题第1问和 S3 第3题第2问'});
  expect(inputs[0]!.match(/不能等于总体均值/g)).toHaveLength(1);
  await send('/turns',{question:'S3 第3题第1问为什么用2024年样本均值？'});
  expect(inputs[1]).toContain('条件-2026');
  await send('/turns',{question:'只要第3题的原题'});
  expect(inputs[2]).toContain('不能等于总体均值');
  expect(inputs[2]).not.toMatch(/密答|干扰-/);
});

it('单卷资料也不能替代缺年的试卷，扫描件数字序号可单独检索', async()=>{
  await store.setBookLearningMode(bookId,'review');
  await store.addBookSource(bookId,{kind:'file',title:'2025期末试卷',meta:{docFormat:'pdf',pageCount:1,scanPages:[1]},
    content:'<!-- page:1 -->\n16. Solve a sum. OTHER16\n17. Find the salinity. RIGHT17\n18、下一题 OTHER18'});
  replies.push('缺少','原题');
  await send('/turns',{question:'2026年期末卷第3题'});
  expect(inputs[0]).not.toMatch(/RIGHT17|OTHER/);
  expect(inputs[0]).toMatch(/未找到|未定位/);
  await send('/turns',{question:'2025年期末卷第17题'});
  expect(inputs[1]).toContain('RIGHT17');
  expect(inputs[1]).not.toContain('OTHER');
});

it('指定页只是为重号题消歧时，追问能读同一题的下一页，明确只看本页则不扩展', async()=>{
  await store.setBookLearningMode(bookId,'review');
  await store.addBookSource(bookId,{kind:'file',title:'跨页习题',meta:{docFormat:'pdf',pageCount:3},
    content:'<!-- page:1 -->\n## 第3题 共同条件。\n（1）第一问。\n<!-- page:2 -->\n（2）接续条件。\n<!-- page:3 -->\n## 第3题 邻题干扰。'});
  replies.push('已找到','按前题','只看首页','仍在首页');
  for(const question of ['S2 第1页第3题','第二问呢？','只看 S2 第1页第3题','第二问呢？']) await send('/turns',{question});
  expect(inputs[1]).toContain('接续条件');
  expect(inputs[1]).not.toContain('邻题干扰');
  expect(inputs[3]).not.toMatch(/接续条件|邻题干扰/);
});
it('查答案仅配对唯一的同名解答卷，之后可接着问原题',async()=>{
  await twoPapers();
  await store.addBookSource(bookId,{kind:'file',title:'2026期末试卷参考答案',content:'第3题 分卷解答依据。'});
  replies.push('解法','只给原题');
  await send('/turns',{question:'讲解2026年期末卷第3题的答案'});
  expect(inputs[0]).toContain('分卷解答依据');
  await send('/turns',{question:'只要原题'});
  expect(inputs[1]).toContain('条件-2026');
  expect(inputs[1]).not.toMatch(/密答|分卷解答依据/);
});

it('追问老师对本题条件的讲法，查到原课件后还能回到同一题', async()=>{
  await twoPapers();
  for (const [i,body] of ['练习记录，没有课堂内容。','定义：样本均值是变量和除以样本数。LECTURE-HIT'].entries())
    await store.addBookSource(bookId,{kind:'file',title:'课堂讲义 '+(i+1),content:'<!-- page:6 -->\n'+body,meta:{docFormat:'pdf',pageCount:6}});
  replies.push('均值','据课件 [S5:p6]','回来');
  await send('/turns',{question:'讲 S3 第3题'});
  await send('/turns',{question:'老师在课堂上怎么解释这个条件的？'});
  expect(inputs[1]).toContain('LECTURE-HIT');
  expect(inputs[1]).toContain('S5:p6');
  expect(inputs[1]).not.toMatch(/练习记录|密答-|干扰-/);
  await send('/turns',{question:'第二问为什么不等于？'});
  expect(inputs[2]).toContain('条件-2026');
  expect(inputs[2]).not.toMatch(/条件-2025|干扰-/);
});

it('追问最后一种方法时也会连到独立答案卷，并只取对应的解法',async()=>{
  await store.setBookLearningMode(bookId,'review');
  for (const [title,text] of [['2025年期末试卷','第8题 原题条件。\n(a) 第一问。\n(b) 算出质量。'],
    ['2025年期末试卷参考答案','第8题\n(b) Method 1. FIRST_APPROACH\nMethod 2. LAST_APPROACH']]) {
    await store.addBookSource(bookId,{kind:'file',title:title!,content:text!});
  }
  replies.push('已讲','最后一种');
  await send('/turns',{question:'讲2025年期末试卷第8题第二问的答案'});
  expect(inputs[0]).toContain('FIRST_APPROACH');
  await send('/turns',{question:'用最后一种方法'});
  expect(inputs[1]).toContain('算出质量');
  expect(inputs[1]).toContain('LAST_APPROACH');
  expect(inputs[1]).not.toContain('FIRST_APPROACH');
});

it('从第一问跳去查讲义里的第二问，接着问这一步仍是第二问',async()=>{
  await store.setBookLearningMode(bookId,'review');
  await store.addBookSource(bookId,{kind:'file',title:'模拟试卷',content:'第8题 共同条件。\n(a) 计算平均收入。\n(b) 求边际成本。'});
  await store.addBookSource(bookId,{kind:'file',title:'课堂讲义',content:'<!-- page:2 -->\n边际成本指多生产一件货物的成本变化。',meta:{docFormat:'pdf',pageCount:2}});
  replies.push('收入','讲义','详细推导');
  await send('/turns',{question:'讲 S2 第8题第一问'});
  await send('/turns',{question:'老师在讲义中怎么解释第二问这个边际成本的？'});
  expect(inputs[1]).toContain('多生产一件货物');
  await send('/turns',{question:'这一步怎么算？'});
  expect(inputs[2]).toContain('求边际成本');
  expect(inputs[2]).not.toContain('计算平均收入');
});

it('问讲义中的两字术语时优先读提纲已核实的外文原词，跳过同册结束页',async()=>{
  const docs=[{kind:'file' as const,title:'测验',content:'第1题 求分布。'},
    {kind:'file' as const,title:'Lecture 1',content:'<!-- page:2 -->\n## Expected value\nA weighted average of the outcomes.\n<!-- page:3 -->\nAny Questions?',meta:{docFormat:'pdf' as const,pageCount:3}}];
  const b=await store.createBook({title:'统计',learningMode:'review',overview:'',sources:docs,
    chapters:[{title:'分布',summary:'理解定义',keyConcepts:[],sourceRefs:['S1','S2'],review:{
      scopeSourceIds:[],excluded:[],methods:[{name:'计算期望值',scope:[],queries:['Expected value'],sourceIds:['S1','S2']}]}}]});
  const c=b.chapters[0]!;
  const q='老师在讲义中怎么讲这个期望的？';
  const g=await store.groundSources(b,q,6000,c.sourceRefs,c.summary,c.outline?.review,q,c,async()=>{throw Error('无需翻译')},
    undefined,undefined,undefined,[{sourceId:b.sources![0]!.id,number:1}]);
  expect(g.promptText).toContain('weighted average');
  expect(g.promptText).not.toContain('Any Questions');
  expect(g.citations.map(t=>t.tag)).toEqual(['S2:p2']);
});
