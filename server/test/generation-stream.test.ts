import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../web/src/lib/api.js';

afterEach(() => vi.unstubAllGlobals());

function receive(body: string, type = 'text/event-stream', events: string[] = []) {
  vi.stubGlobal('fetch', async () => new Response(body, { headers: { 'content-type': type } }));
  return api.streamRetryNode('book', 'chapter', 'node', {
    onEvent: event => events.push(event.type),
  }).then(() => events);
}

it.each(['', 'data: {"type":"done"', 'data: {"type":"done","node":{"status":"ready","content":" "}}'])(
  '读取生成流时没有终态就通知调用方重新读取书本 %s', async body => {
    await expect(receive(body)).rejects.toMatchObject({ retryable: true });
  },
);

it('断流时先通知页面清掉未绘制的片段，再由调用方刷新书本', async () => {
  const events: string[] = [];
  await expect(receive('data: {"type":"delta","nodeId":"node","delta":"半段"}\n\n', 'text/event-stream', events))
    .rejects.toMatchObject({ code: 'stream_interrupted', retryable: true });
  expect(events).toEqual(['delta', 'interrupted']);
});

it('已完成的普通响应也必须提供实际正文和章节', async () => {
  await expect(receive('{}', 'application/json')).rejects.toMatchObject({ retryable: true });
});

it('流中的错误终态正常交给页面处理，末尾没有空行也能收到', async () => {
  const error = { type: 'error', code: 'empty_response', message: '没有正文', retryable: true, nodeId: 'node' };
  await expect(receive(': keep-alive\r\n\r\ndata: ' + JSON.stringify(error))).resolves.toEqual(['error']);
});
