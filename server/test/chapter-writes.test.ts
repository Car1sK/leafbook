import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import fc from 'fast-check';
import { parseAdaptOutlineResponse, parseOutlineResponse } from '../src/ai/prompts.js';
import { deletionScope, deletionVersion } from '../src/outline-snapshot.js';
import { BookStore } from '../src/storage/book-store.js';

let directory: string;
let store: BookStore;
const sample = () => store.createBook({
  title: '课程', overview: '演示',
  chapters: ['A', 'B', '未提到的章'].map(title => ({ title, summary: title, keyConcepts: [] })),
});

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'study-chapter-'));
  store = new BookStore(directory);
});
afterEach(async () => {
  store.close();
  await rm(directory, { recursive: true, force: true });
});

it('准备生成只读取本章正文，其余章保留目录和已掌握概念，落库不动其他章原文',async()=>{
  const b=await sample();
  const first=b.chapters[0]!.id;
  await store.mutateBook(b.id,book=>{
    for (const [i,ch] of book.chapters.entries()) {
      const id='root'+i;
      ch.rootNodeId=id;
      ch.status='ready';
      ch.nodes[id]={id,parentId:null,childrenIds:[],kind:'lecture',title:'概念'+i,status:'ready',
        content:'正文'+i,createdAt:b.createdAt,updatedAt:b.updatedAt,
        ...(i===1?{mastery:'mastered' as const,turns:[{id:'t',question:'先前问题',content:'其他章的讨论',
          createdAt:b.createdAt,updatedAt:b.updatedAt,status:'ready' as const}]}:{})};
    }
  });
  const original=(await store.getBook(b.id))!;
  const {book}=await store.prepareGeneration(b.id,first,ch=>{ch.nodes.root0!.generationToken='job'});
  expect(book.chapters.map(c=>c.title)).toEqual(['A','B','未提到的章']);
  expect(book.chapters[0]?.nodes.root0?.content).toBe('正文0');
  const {collectMasteredConcepts}=await import('../src/ai/source-context.js');
  expect(collectMasteredConcepts(book)).toEqual(['概念1']);
  expect(JSON.stringify(book)).not.toMatch(/正文1|正文2|其他章的讨论/);
  expect((await store.getBook(b.id))!.chapters.slice(1)).toEqual(original.chapters.slice(1));
});

it('书架深学进度与正文一致，最后一节完成前不把整章计作已生成',async()=>{
  const book=await sample();
  const count=async()=> (await store.listBooks())[0]!.generatedChapterCount;
  await store.mutateBook(book.id,b=>{
    const ch=b.chapters[0]!;
    ch.rootNodeId='first';
    ch.status='ready';
    ch.outline={createdAt:b.createdAt,parts:[
      {id:'p1',index:1,title:'前提',goal:'认识',nodeId:'first'},
      {id:'p2',index:2,title:'应用',goal:'应用'},
    ]};
    ch.nodes.first={id:'first',title:'前提',content:'例子',parentId:null,childrenIds:[],
      status:'ready',kind:'lecture',createdAt:b.createdAt,updatedAt:b.updatedAt};
  });
  expect(await count()).toBe(0);
  await store.mutateBook(book.id,b=>{
    const ch=b.chapters[0]!;
    ch.outline!.parts[1]!.nodeId='second';
    ch.nodes.first!.childrenIds.push('second');
    ch.nodes.second={...ch.nodes.first!,id:'second',parentId:'first',childrenIds:[],kind:'trunk',status:'error'};
  });
  expect(await count()).toBe(0);
  await store.mutateBook(book.id,b=>{b.chapters[0]!.nodes.second!.status='ready';});
  expect(await count()).toBe(1);
});

it('重排旧章后在同一位置按输入顺序补章，保存重开后保留未列出的章节', async () => {
  const book = await sample();
  const [a, b, c] = book.chapters.map(ch => ch.id);
  const inserts = [
    { afterChapterId: null, title: '导读一' }, { afterChapterId: b, title: '例题' },
    { afterChapterId: null, title: '导读二' }, { afterChapterId: b, title: '习题' },
  ];
  const ops = parseAdaptOutlineResponse(JSON.stringify({ orderIds: [b, b, a], inserts }), book);
  const updated = await store.adaptOutlineNonDestructive(book.id, ops);
  const names = ['导读一', '导读二', 'B', '例题', '习题', 'A', '未提到的章'];
  expect(updated.chapters.map(ch => ch.title)).toEqual(names);
  expect(updated.chapters[6]?.id).toBe(c);
  store.close();
  store = new BookStore(directory);
  const saved = (await store.getBook(book.id))!;
  expect(saved.chapters.map(ch => ch.title)).toEqual(names);
  expect(saved.chapters.map(ch => ch.index)).toEqual([1, 2, 3, 4, 5, 6, 7]);
});

it('过期或不存在的插入位置不降级为末尾，也不提交部分改动', async () => {
  const book = await sample();
  const invalid = { afterChapterId: 'missing', title: '失效', summary: '内容' };
  expect(() => parseAdaptOutlineResponse(JSON.stringify({ inserts: [invalid] }), book)).toThrow(/位置|章节/);
  await expect(store.adaptOutlineNonDestructive(book.id, {
    overview: '不应生效', inserts: [{ afterChapterId: null, title: '前置', summary: '前置' }, invalid],
  })).rejects.toThrow(/位置|章节/);
  expect((await store.getBook(book.id))?.chapters).toEqual(book.chapters);
  expect((await store.getBook(book.id))?.overview).toBe('演示');
});

it('单段重生成不重写无关节点，调纲不重建搜索，移除节点时同步清理索引', async () => {
  const book = await sample();
  const cid = book.chapters[0]!.id;
  const now = book.updatedAt;
  await store.mutateBook(book.id, b => {
    for (const c of b.chapters) {
      c.status = 'ready';
      c.rootNodeId = 'root';
      c.nodes.root = { id: 'root', kind: 'lecture', title: c.title, content: 'sharedword', status: 'ready',
        parentId: null, childrenIds: [], createdAt: now, updatedAt: now };
    }
    const c = b.chapters[0]!;
    c.nodes.root!.childrenIds = ['child'];
    c.nodes.child = { id: 'child', kind: 'leaf', title: '词条', content: 'originalword', status: 'ready',
      parentId: 'root', childrenIds: [], createdAt: now, updatedAt: now };
  });
  const db = store.database;
  db.exec(`CREATE TEMP TABLE changes_log (verb TEXT, nid TEXT);
    CREATE TEMP TRIGGER nd AFTER DELETE ON nodes BEGIN INSERT INTO changes_log VALUES ('d',old.id); END;
    CREATE TEMP TRIGGER ni AFTER INSERT ON nodes BEGIN INSERT INTO changes_log VALUES ('i',new.id); END;
    CREATE TEMP TRIGGER nu AFTER UPDATE ON nodes BEGIN INSERT INTO changes_log VALUES ('u',new.id); END;`);
  const log = () => db.prepare('SELECT verb, nid FROM changes_log ORDER BY rowid').all();
  const begin = () => store.prepareGeneration(book.id, cid, chapter => {
    const target = chapter.nodes.child!;
    target.status = 'streaming';
    target.generationToken = 'new-job';
    target.content = '';
  });
  await begin();
  expect(log()).toEqual([{ verb: 'u', nid: 'child' }]);
  expect(await store.checkpointStreamingNode(book.id, cid, 'child', 'old-job', 'wrong')).toBe(false);
  await store.finishGeneration(book.id, cid, 'child', 'old-job', () => { throw new Error('旧回执不得执行'); });
  await store.checkpointStreamingNode(book.id, cid, 'child', 'new-job', 'updatedword');
  await store.finishGeneration(book.id, cid, 'child', 'new-job', (_, target) => {
    target.status = 'ready';
    target.content = 'updatedword';
  });
  await store.adaptOutlineNonDestructive(book.id, { orderIds: [book.chapters[1]!.id, cid] });
  expect(log()).toEqual(Array(3).fill({ verb: 'u', nid: 'child' }));
  expect((await store.searchNodes('sharedword')).length).toBe(3);
  expect((await store.searchNodes('originalword')).length).toBe(0);
  expect((await store.searchNodes('updatedword')).length).toBe(1);
  const chapter = (await store.getBook(book.id))!.chapters.find(ch => ch.id === cid)!;
  await store.deleteNodeSubtree(book.id, cid, 'child', {
    confirmed: true, version: await deletionVersion(deletionScope(chapter, 'child').snapshot),
  });
  expect(await store.searchNodes('updatedword')).toEqual([]);
  expect(log().filter(r => r.verb === 'd')).toEqual([{ verb: 'd', nid: 'child' }]);
});

it('正文与追问的检查点只保存能核对的引用，重启后正文、出处和搜索结果一致', async () => {
  const book = await sample();
  const now = book.updatedAt;
  const [main, follow] = book.chapters;
  const source = await store.addBookSource(book.id, {kind:'file',title:'案例',content:'<!-- page:2 -->\n原文'});
  const cite = {tag:'S1:p2', sourceIndex:1, sourceId:source.source.id, sourceKind:'file' as const, sourceTitle:'案例', pageNum:2, snippet:'原文'};
  for (const chapter of [main!, follow!]) {
    const discussion = chapter.id === follow!.id;
    await store.prepareGeneration(book.id, chapter.id, current => {
      current.rootNodeId = 'n';
      current.nodes.n = {id:'n',title:'阅读',parentId:null,kind:'lecture',childrenIds:[],createdAt:now,updatedAt:now,
        content:discussion ? '原稿' : '',status:discussion ? 'ready' : 'streaming',generationToken:'job',
        turns:discussion ? [{id:'turn',question:'为什么',content:'',status:'streaming',createdAt:now,updatedAt:now}] : undefined};
    });
    const turn = discussion ? 'turn' : undefined;
    expect(await store.checkpointStreamingNode(book.id,chapter.id,'n','job','片段 [S1:p2] [S1:p900]',turn,[cite])).toBe(true);
    expect(await store.checkpointStreamingNode(book.id,chapter.id,'n','stale','过时',turn,[])).toBe(false);
  }
  store.close();
  store = new BookStore(directory);
  const restored = (await store.getBook(book.id))!.chapters;
  for (const answer of [restored[0]!.nodes.n!,restored[1]!.nodes.n!.turns![0]!]) {
    expect(answer.content.trim()).toBe('片段 [S1:p2]');
    expect(answer.citations).toEqual([cite]);
  }
  expect(restored[1]!.nodes.n!.content).toBe('原稿');
  expect(await store.searchNodes('片段')).toHaveLength(2);
});

it('重启修正中断正文的全文检索，兼顾已由旧版恢复的内容，不重复命中、不动重写原稿', async () => {
  const book = await sample();
  const [live, previous, original] = book.chapters.map(c => c.id);
  await store.mutateBook(book.id, b => {
    for (const chapter of b.chapters) {
      chapter.rootNodeId = 'main';
      const rewriting = chapter.id === original;
      chapter.nodes.main = { id:'main', parentId:null, childrenIds:[], kind:'lecture', title:chapter.title,
        content:rewriting ? 'originalmarker' : 'stalemarker', status:rewriting ? 'ready' : 'streaming',
        generationToken:'job', createdAt:book.updatedAt, updatedAt:book.updatedAt };
    }
  });
  await store.checkpointStreamingNode(book.id, live!, 'main', 'job', 'savedmarker');
  await store.checkpointStreamingNode(book.id, previous!, 'main', 'job', 'legacymarker');
  // Simulate a previous release that already marked this checkpoint as interrupted.
  store.database.prepare("UPDATE nodes SET status='error', generation_token=NULL WHERE chapter_id=?").run(previous!);
  store.database.exec("DELETE FROM schema_meta WHERE key='checkpoint_search_v1'");
  for (let i = 0; i < 2; i++) {
    store.close();
    store = new BookStore(directory);
    for (const [term,id] of [['savedmarker',live],['legacymarker',previous],['originalmarker',original]]) {
      expect((await store.searchNodes(term!)).map(hit => hit.chapterId)).toEqual([id]);
    }
    expect(await store.searchNodes('stalemarker')).toEqual([]);
    expect((await store.getBook(book.id))!.chapters[2]!.nodes.main).toMatchObject({status:'ready',content:'originalmarker'});
  }
});

it('重试之后任意顺序抵达的旧进度都不会盖掉新稿，保存重开仍成立', async () => {
  const updates = ['old-1', 'new-1', 'old-2', 'new-2', 'old-3'] as const;
  const cases: { book: Awaited<ReturnType<typeof sample>>; expected: string; order: string[] }[] = [];
  await fc.assert(fc.asyncProperty(
    fc.shuffledSubarray([...updates], { minLength: updates.length }),
    async order => {
      const book = await sample();
      const chapter = book.chapters[0]!;
      for (const generationToken of ['old', 'new']) {
        await store.prepareGeneration(book.id, chapter.id, current => {
          current.rootNodeId = 'main';
          current.nodes.main = { id: 'main', parentId: null, childrenIds: [], title: chapter.title, content: '',
            kind: 'lecture', status: 'streaming', generationToken, createdAt: book.updatedAt, updatedAt: book.updatedAt };
        });
      }
      let expected = '';
      for (const message of order) {
        const token = message.split('-')[0]!;
        const accepted = await store.checkpointStreamingNode(book.id, chapter.id, 'main', token, message);
        expect(accepted).toBe(token === 'new');
        if (token === 'new') expected = message;
      }
      expect((await store.getBook(book.id))!.chapters[0]!.nodes.main?.content).toBe(expected);
      cases.push({ book, expected, order });
    },
  ), { seed: 1213, numRuns: 24 });

  // Reopen the complete library once. Recovering every earlier book after each
  // permutation makes this persistence test spend most of its time on startup.
  store.close();
  store = new BookStore(directory);
  expect(cases).toHaveLength(24);
  for (const { book, expected, order } of cases) {
    const saved = (await store.getBook(book.id))!;
    expect(saved.chapters[0]!.nodes.main?.content, order.join(', ')).toBe(expected);
    expect(saved.chapters[1]).toEqual(book.chapters[1]);
  }
}, 30_000);

it('并发两章生成时，一章失败或重试不覆盖另一章，旧回执与已删节点不能复活', async () => {
  const book = await sample();
  const [a, b] = book.chapters;
  await Promise.all([a!, b!].map(ch => store.prepareGeneration(book.id, ch.id, current => {
    current.rootNodeId = 'main';
    current.nodes.main = { id: 'main', parentId: null, childrenIds: [], title: ch.title, content: '',
      kind: 'lecture', status: 'streaming', generationToken: ch.id, createdAt: book.updatedAt, updatedAt: book.updatedAt };
  })));
  await store.checkpointStreamingNode(book.id, a!.id, 'main', a!.id, '半段');
  await store.finishGeneration(book.id, b!.id, 'main', b!.id, (ch, node) => {
    node.content = 'secondresult';
    node.status = 'ready';
    ch.status = 'ready';
  });
  await store.finishGeneration(book.id, a!.id, 'main', a!.id, (ch, node) => {
    node.status = 'error';
    ch.status = 'error';
  });
  const saved = (await store.getBook(book.id))!;
  expect(saved.chapters[0]!.nodes.main).toMatchObject({ status: 'error', content: '半段' });
  expect(saved.chapters[1]!.nodes.main).toMatchObject({ status: 'ready', content: 'secondresult' });
  expect(saved.chapters[0]!.nodes.main?.generationToken).toBeUndefined();
  expect(await store.checkpointStreamingNode(book.id, a!.id, 'main', a!.id, 'late')).toBe(false);
  await store.finishGeneration(book.id, b!.id, 'removed', b!.id, () => { throw new Error('不应重建'); });
});

it('初次规划第 17 章和调纲第 5 章均不截掉，超过 30 章则整次拒绝', async () => {
  const chapters = Array.from({length:31}, (_, i) => ({title:'课件'+(i+1), summary:'根据材料编排', keyConcepts:[]}));
  const first = parseOutlineResponse(JSON.stringify({chapters:chapters.slice(0,17)}));
  expect(first.chapters.at(-1)?.title).toBe('课件17');
  const book = await sample();
  const ops = parseAdaptOutlineResponse(JSON.stringify({inserts:chapters.slice(0,5)}), book);
  expect(ops.inserts.at(-1)?.title).toBe('课件5');
  expect((await store.adaptOutlineNonDestructive(book.id, ops)).chapters).toHaveLength(8);
  await expect(store.createBook({title:'超量', overview:'', chapters})).rejects.toThrow(/最多.*30/);
  expect(await store.listBooks()).toHaveLength(1);
});

it('自动补入资料保留先前绑定，已有定向正文只增补资料关联', async () => {
  const book = await store.createBook({title:'复习', overview:'', learningMode:'review',
    sources: ['讲义','样卷','附录'].map(title => ({title, kind:'text', content:'复习资料' + title})),
    chapters: [{title:'第一课',summary:'原简介',keyConcepts:[],sourceRefs:['S1']}]});
  const ch = book.chapters[0]!;
  const ids = book.sources!.map(s=>s.id);
  await store.adaptOutlineNonDestructive(book.id, { updates:[{id:ch.id,sourceRefs:[ids[1]!]}] });
  expect((await store.getBook(book.id))!.chapters[0]!.sourceRefs).toEqual(ids.slice(0,2));
  await store.mutateBook(book.id, current => {
    current.focusDirective = '忠于讲义';
    const first = current.chapters[0]!;
    first.rootNodeId = 'original';
    first.nodes.original = { id:'original', title:'第一课', kind:'lecture', status:'ready', parentId:null, childrenIds:[],
      content:'笔记', createdAt:book.createdAt, updatedAt:book.updatedAt };
  });
  const updated = await store.adaptOutlineNonDestructive(book.id, {
    updates:[{id:ch.id,title:'改题',summary:'替换',sourceRefs:[ids[2]!, ids[1]!]}],
  });
  expect(updated.chapters[0]).toMatchObject({title:'第一课',summary:'原简介',sourceRefs:ids,nodes:{original:{content:'笔记'}}});
});

it('调纲拒绝写到已失效的章节，连带的概览和新章均不生效', async () => {
  const book = await sample();
  await expect(store.adaptOutlineNonDestructive(book.id, {
    overview: '误写', updates: [{id:'gone',title:'重命名'}], inserts:[{title:'不能新增',summary:''}],
  })).rejects.toThrow(/章节|目录/);
  expect((await store.getBook(book.id))!.overview).toBe('演示');
  expect((await store.getBook(book.id))!.chapters).toHaveLength(3);
});
