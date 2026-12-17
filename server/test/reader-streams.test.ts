import { expect, it, vi } from 'vitest';
import type { Book, KnowledgeNode } from '../../web/src/types.js';
import { applyNodeEdit, ReaderStreams, type StreamChannel } from '../../web/src/lib/reader-streams.js';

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
