import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { ChatGPTClient } from '../src/ai/account.js';
import type { CredentialEncryption } from '../src/shared/account.js';
import { afterEach, expect, it, vi } from 'vitest';
import { streamResponse, withAccount } from './account-fixture.js';
import { accountModule } from '../src/ai/account.js';
import { streamTextWithContinuation } from '../src/ai/continuation.js';
import { AIProviderManager, ProviderRequestError, type StreamTextParams } from '../src/ai/provider.js';
import { createApp } from '../src/app.js';
import { BookStore } from '../src/storage/book-store.js';
import type { SettingsStore } from '../src/storage/settings-store.js';

const longText = '这是一段带例子的正文。\n'.repeat(1_300) + '由此可以推出';
const plan = '<<<OUTLINE_JSON>>>\n{"parts":[{"title":"第一节","goal":"推导"},{"title":"第二节","goal":"应用"}]}\n<<<PART_1>>>\n';
const prompt: StreamTextParams = {
  instructions: '根据原文作答。',
  messages: [{ role: 'developer', content: '参考 [S1]' }, { role: 'user', content: '为什么？' }],
};
const frame = (data: unknown) => 'data: ' + JSON.stringify(data) + '\n\n';
const sse = (body: string) => new Response(body, { headers: { 'content-type': 'text/event-stream' } });
const chunk = (content: string, finish_reason: string | null = null) => frame({ choices: [{ delta: { content }, finish_reason }] });

function mockProvider(fetchImpl?: typeof fetch) {
  const settingsStore = {
    getSettings: async () => ({ providerMode: fetchImpl ? 'api-key' : 'chatgpt', chatgptModel: 'fixture' }),
    resolveApiKeyCredentials: async () => ({ baseUrl: 'https://fixture.invalid', apiKey: 'fixture', model: 'fixture' }),
  } as SettingsStore;
  const chatgptClient = {
    streamResponse: options => streamResponse('fixture', options, options.signal ?? new AbortController().signal),
  } as ChatGPTClient;
  const aiProvider = new AIProviderManager({
    settingsStore, chatgptClient, fetchImpl, secretDir: '', encryption: {} as CredentialEncryption,
  });
  return { settingsStore, aiProvider };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('长节缺结束帧，原节点接上跨片段重复的末句，提纲和完成事件只有一次，重开仍一致', async () => {
  const upstream = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(sse(chunk(plan + longText)))
    .mockResolvedValueOnce(sse(chunk('由此可') + chunk('以推出') + chunk('结论。', 'stop')));
  const directory = await mkdtemp(join(import.meta.dirname, 'study-continuation-'));
  let bookStore = new BookStore(directory);
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    server.on('request', createApp({ bookStore, port, ...mockProvider(upstream) }));
    const book = await bookStore.createBook({
      title: '测试', overview: '断流续写', chapters: [{ title: '测试章', summary: '推导', keyConcepts: [] }],
    });
    const origin = 'http://127.0.0.1:' + port;
    const response = await fetch(origin + '/api/books/' + book.id + '/chapters/' + book.chapters[0]!.id + '/generate', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
    });
    const events = (await response.text()).split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)));
    expect(events.map(event => event.type)).toEqual(['started', 'outline', 'delta', 'delta', 'done']);
    expect(events.map(event => event.delta).join('')).toBe(longText + '结论。');
    expect(upstream).toHaveBeenCalledTimes(2);
    bookStore.close();
    bookStore = new BookStore(directory);
    const saved = (await bookStore.getBook(book.id))!.chapters[0]!;
    expect(Object.keys(saved.nodes)).toEqual([events[0].nodeId]);
    expect(saved.outline?.parts.map(part => part.nodeId)).toEqual([events[0].nodeId, undefined]);
    expect(saved.nodes[saved.rootNodeId!]).toMatchObject({ status: 'ready', content: longText + '结论。' });
  } finally {
    server.close();
    bookStore.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('两次长度截断兼容普通响应和流，保留原问题、资料、提纲，合并用量和新增正文', async () => {
  const first = plan + '问题分析。最后一步是';
  const upstream = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: first }, finish_reason: 'length' }], usage: { prompt_tokens: 3, completion_tokens: 2 } }))
    .mockResolvedValueOnce(sse(chunk(plan.slice(0, 6)) + chunk(plan.slice(6) + '最后一步是求和') + chunk('', 'length') +
      frame({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 6, prompt_cache_hit_tokens: 1 } })))
    .mockResolvedValueOnce(sse(chunk('。', 'stop') + frame({ choices: [], usage: { completion_tokens: 1 } })));
  const seen: string[] = [];
  const result = await streamTextWithContinuation(mockProvider(upstream).aiProvider, { ...prompt, onDelta: d => seen.push(d) });
  expect(result).toMatchObject({
    text: first + '求和。', usage: { inputTokens: 7, outputTokens: 9, cachedTokens: 1 }, modelUsed: 'fixture', providerUsed: 'api-key',
  });
  expect(seen.join('')).toBe(result.text);
  const messages = JSON.parse(String(upstream.mock.calls[2]![1]!.body)).messages;
  expect(messages).toEqual([
    { role: 'system', content: expect.stringContaining(prompt.instructions) },
    { role: 'system', content: '参考 [S1]' }, prompt.messages[1],
    { role: 'assistant', content: first + '求和' }, { role: 'user', content: expect.stringContaining('接着写') },
  ]);
});

withAccount.each(['max_output_tokens', undefined, '断流', '连接报错'])('ChatGPT 保留同一问题并续写 %s', async reason => {
  const wire = frame({ type: 'response.output_text.delta', delta: longText });
  const first = reason === '连接报错'
    ? new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode(wire)); },
        pull(controller) { controller.error(new TypeError('terminated')); },
      }), { headers: { 'content-type': 'text/event-stream' } })
    : sse(wire + (reason === '断流' ? '' : frame({ type: 'response.incomplete', response: { incomplete_details: { reason } } })));
  const upstream = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(sse(frame({ type: 'response.output_text.delta', delta: '结论。' }) + frame({ type: 'response.completed' })));
  vi.stubGlobal('fetch', upstream);
  const result = await streamTextWithContinuation(mockProvider().aiProvider, prompt);
  expect(result.text).toBe(longText + '结论。');
  expect(JSON.parse(String(upstream.mock.calls[1]![1]!.body)).input.slice(0, -1))
    .toEqual([...prompt.messages, { role: 'assistant', content: longText }]);
});

it.each([
  ['stream_interrupted', '短片段'],
  ['stream_interrupted', plan + ' '.repeat(9_000)],
  ['output_truncated', ''],
  ['response_incomplete', ' '],
  ['invalid_stream', longText],
  ['network_error', longText],
  ['sign_in_required', longText],
  ['cancelled', longText],
  ['timeout', longText],
  ['rate_limit_exceeded', longText],
])('%s 不属于可续写情形时保留原错误，不重发', async (code, text) => {
  const error = new ProviderRequestError(code, '故障', true);
  const streamText = vi.fn(async ({ onDelta }: StreamTextParams) => {
    onDelta?.(text);
    throw error;
  });
  await expect(streamTextWithContinuation({ streamText }, prompt)).rejects.toBe(error);
  expect(streamText).toHaveBeenCalledTimes(1);
});

withAccount('ChatGPT 主动过滤不触发续写', async () => {
  const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(sse(
    frame({ type: 'response.output_text.delta', delta: longText }) +
    frame({ type: 'response.incomplete', response: { incomplete_details: { reason: 'content_filter' } } }),
  ));
  vi.stubGlobal('fetch', upstream);
  await expect(streamTextWithContinuation(mockProvider().aiProvider, prompt)).rejects.toMatchObject({ code: 'content_filtered' });
  expect(upstream).toHaveBeenCalledTimes(1);
});

it('续写再次短断流不借前文长度重发，已送出部分不丢失', async () => {
  const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(sse(chunk(longText))).mockResolvedValueOnce(sse(chunk('结论')));
  const seen: string[] = [];
  await expect(streamTextWithContinuation(mockProvider(upstream).aiProvider, { ...prompt, onDelta: d => seen.push(d) }))
    .rejects.toMatchObject({ code: 'stream_interrupted', retryable: true });
  expect(seen.join('')).toBe(longText + '结论');
  expect(upstream).toHaveBeenCalledTimes(2);
});

it('续写返回整段重放也不能误报成功', async () => {
  const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(sse(chunk(longText))).mockResolvedValueOnce(sse(chunk(longText, 'stop')));
  const seen: string[] = [];
  await expect(streamTextWithContinuation(mockProvider(upstream).aiProvider, { ...prompt, onDelta: d => seen.push(d) }))
    .rejects.toMatchObject({ code: 'stream_interrupted' });
  expect(seen.join('')).toBe(longText);
  expect(upstream).toHaveBeenCalledTimes(2);
});

it('最多自动续写两次，到达上限时保留每段内容并报告可重试错误', async () => {
  const parts = ['第一段', '第二段', '第三段'];
  const upstream = vi.fn<typeof fetch>(async () => sse(chunk(parts.shift()!, 'length')));
  const seen: string[] = [];
  await expect(streamTextWithContinuation(mockProvider(upstream).aiProvider, { ...prompt, onDelta: d => seen.push(d) }))
    .rejects.toMatchObject({ code: 'output_truncated', retryable: true });
  expect(upstream).toHaveBeenCalledTimes(3);
  expect(seen.join('')).toBe('第一段第二段第三段');
});

it('有长正文时取消也不会再发，取消后的迟到片段无效', async () => {
  const controller = new AbortController();
  const streamText = vi.fn(async ({ onDelta }: StreamTextParams) => {
    onDelta?.(longText);
    controller.abort();
    onDelta?.('迟到');
    throw new ProviderRequestError('stream_interrupted', '中断', true);
  });
  const seen: string[] = [];
  await expect(streamTextWithContinuation({ streamText }, { ...prompt, signal: controller.signal, onDelta: d => seen.push(d) }))
    .rejects.toMatchObject({ code: 'cancelled', retryable: false });
  expect(streamText).toHaveBeenCalledTimes(1);
  expect(seen).toEqual([longText]);
});

it.each(accountModule ? ['chatgpt', 'api-key'] : ['api-key'])('%s 连续出字超过三分钟可完成，空等三分钟则超时', async mode => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const upstream = vi.fn<typeof fetch>(async () => sse(mode === 'chatgpt'
    ? frame({ type: 'response.output_text.delta', delta: '上' }) +
      frame({ type: 'response.output_text.delta', delta: '下' }) + frame({ type: 'response.completed' })
    : chunk('上') + chunk('下', 'stop')));
  vi.stubGlobal('fetch', upstream);
  const { aiProvider } = mockProvider(mode === 'chatgpt' ? undefined : upstream);
  const run = (delay: number) => streamTextWithContinuation(aiProvider, {
    ...prompt, onDelta: () => { vi.advanceTimersByTime(delay); },
  });
  await expect(run(100_000)).resolves.toMatchObject({ text: '上下' });
  await expect(run(180_000)).rejects.toMatchObject({ code: 'timeout' });
  expect(upstream).toHaveBeenCalledTimes(2);
});

it('传递正文时调用方抛错，不误认为是长响应断流', async () => {
  const upstream = vi.fn<typeof fetch>(async () => sse(chunk(longText)));
  const failure = new Error('无法处理片段');
  await expect(streamTextWithContinuation(mockProvider(upstream).aiProvider, {
    ...prompt, onDelta: () => { throw failure; },
  })).rejects.toBe(failure);
  expect(upstream).toHaveBeenCalledTimes(1);
});

withAccount('登录通道保留服务实际返回的输入输出量，讲解和额外核验能分别计量', async () => {
 const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(sse(
   frame({ type: 'response.output_text.delta', delta: '核对完毕' }) +
   frame({ type: 'response.completed', response: { output: [], usage: { input_tokens: 120, output_tokens: 19, input_tokens_details: { cached_tokens: 40 } } } })));
 vi.stubGlobal('fetch', upstream);
 const result = await mockProvider().aiProvider.streamText(prompt);
 expect(result.usage).toEqual({ inputTokens: 120, outputTokens: 19, cachedTokens: 40 });
});
