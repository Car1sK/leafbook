import { expect, it, vi } from 'vitest';
import type { Book, KnowledgeNode } from '../../web/src/types.js';
import { appendFrame, applyNodeEdit, preserveStreams, ReaderStreams, type StreamChannel } from '../../web/src/lib/reader-streams.js';

it('晚到的书本快照仍连接新旁支、补讲小节与新章主干，保持其他章节原样', () => {
  const root = {id:'root', parentId:null, childrenIds:['end']};
  const end = {id:'end', parentId:'root', childrenIds:[]};
  const incoming = {chapters:[
    {id:'ch', nodes:{root,end}, outline:{parts:[{id:'two'}]}},
    {id:'new', nodes:{}}, {id:'other',nodes:{}},
  ]} as unknown as Book;
  const current = {chapters:[
    {id:'ch', nodes:{
      leaf:{id:'leaf',parentId:'root',childrenIds:[],content:'新旁支'},
      middle:{id:'middle',parentId:'root',childrenIds:['end'],outlinePartId:'two'},
    }},
    {id:'new',nodes:{first:{id:'first',parentId:null,childrenIds:[]}},outline:{parts:[{id:'one',nodeId:'first'}]}},
  ]} as unknown as Book;
  const result = preserveStreams(incoming, current, new Set(['leaf','middle','first']));
  expect(result.chapters[0]!.nodes.root!.childrenIds).toEqual(['middle','leaf']);
  expect(result.chapters[0]!.nodes.end!.parentId).toBe('middle');
  expect(result.chapters[0]!.outline!.parts[0]!.nodeId).toBe('middle');
  expect(result.chapters[1]).toMatchObject({rootNodeId:'first',status:'generating',outline:current.chapters[1]!.outline});
  expect(result.chapters[2]).toBe(incoming.chapters[2]);
  const withRoot = {chapters:[{id:'new',rootNodeId:'first',nodes:{first:current.chapters[1]!.nodes.first}}]} as unknown as Book;
  expect(preserveStreams(withRoot,current,new Set(['first'])).chapters[0]!.outline).toBe(current.chapters[1]!.outline);
  expect(root.childrenIds).toEqual(['end']);
  expect(end.parentId).toBe('root');
});

it('流式正文和追问按帧一起追加，未接收文字的章节不扫描也不复制节点', () => {
  const untouched = {id:'other', get nodes() { throw Error('不得遍历无关章节'); }};
  const original = { chapters:[
    untouched, {id:'first',nodes:{a:{content:'甲'}, b:{turns:[{id:'t',content:'问题'}]}}},
    {id:'second',nodes:{c:{content:'丙'}}},
  ] } as unknown as Book;
  const next = appendFrame(original, new Map([
    ['a',{chapterId:'first',text:'一'}], ['b',{chapterId:'first',turnId:'t',text:'二'}],
    ['c',{chapterId:'second',text:'三'}], ['deleted',{chapterId:'second',text:'旧'}],
  ]));
  expect(next.chapters[0]).toBe(untouched);
  expect(next.chapters[1]?.nodes).toEqual({a:{content:'甲一'}, b:{turns:[{id:'t',content:'问题二'}]}});
  expect(next.chapters[2]?.nodes).toEqual({c:{content:'丙三'}});
  expect(original.chapters[1]?.nodes.a?.content).toBe('甲');
  expect(appendFrame(next, new Map([['deleted',{chapterId:'first',text:'旧'}]]))).toBe(next);
});

function controlled() {
  let channel: StreamChannel;
  let finish!: () => void;
  const request = (c: StreamChannel) => {
    channel = c;
    return new Promise<void>(resolve => { finish = resolve; });
  };
  return { request, get signal() { return channel.signal; }, resolve: () => finish(),
    send: (delta: string) => channel.onEvent({ type: 'delta', nodeId: 'n', delta }) };
}

it('回到书架时连尚未收到首包的请求也一并取消，晚到的回复不触发旧书回读', async () => {
  const streams = new ReaderStreams();
  const event = vi.fn(), late = controlled();
  const active = streams.run(late.request, event);
  streams.dispose();
  expect(late.signal.aborted).toBe(true);
  late.send('忽略');
  late.resolve();
  expect(await active).toBe('discarded');
  expect(event).not.toHaveBeenCalled();
});

it('旧请求结束不能撤掉新稿的生成状态，用户停止最新一轮后允许回读原稿', async () => {
  const streams = new ReaderStreams();
  const a = controlled(), b = controlled(), event = vi.fn();
  const old = streams.run(a.request, event, 'n');
  const latest = streams.run(b.request, event, 'n');
  expect(a.signal.aborted).toBe(true);
  a.send('迟到');
  a.resolve();
  expect(await old).toBe('discarded');
  expect([...streams.live]).toEqual(['n']);
  b.send('新文');
  streams.stop('n');
  expect(b.signal.aborted).toBe(true);
  b.resolve();
  expect(await latest).toBe('cancelled');
  expect(event.mock.calls).toEqual([[{type:'delta', nodeId:'n',delta:'新文'}]]);
  expect([...streams.live]).toEqual([]);
});

it('改名或掌握状态的回执只合并对应字段，不能让已删除的段落复活或覆盖持续生成的正文', () => {
  const draft = {id:'part', updatedAt:'2026-02-02', content:'新稿', status:'streaming', title:'原题'} as KnowledgeNode;
  const original = {updatedAt:draft.updatedAt, chapters:[{
    id:'ch', updatedAt:draft.updatedAt, nodes:{ part:draft },
  }]} as unknown as Book;
  const response = { ...draft, content:'旧稿', title:'新标题', mastery:'mastered', updatedAt:'2026-02-01', status:'ready' } as KnowledgeNode;
  const renamed = applyNodeEdit(original, 'ch', response, 'title');
  expect(renamed.chapters[0]!.nodes.part).toEqual({ ...draft, title:'新标题' });
  const mastered = applyNodeEdit(renamed, 'ch', { ...response, title:'过期' }, 'mastery');
  expect(mastered.chapters[0]!.nodes.part).toEqual({ ...draft, title:'新标题', mastery:'mastered' });
  expect(mastered.updatedAt).toBe(draft.updatedAt);
  expect(applyNodeEdit(mastered, 'ch', { ...response, id:'gone' }, 'title')).toBe(mastered);
});
