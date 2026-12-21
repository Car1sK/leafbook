import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { BookStore } from '../src/storage/book-store.js';
import type { StreamTextParams } from '../src/ai/provider.js';

let store: BookStore, dir: string, server: ReturnType<typeof createServer>, host: string;
let calls: StreamTextParams[], destination: string, reply: string;
let onSend: (() => Promise<void>) | undefined;
const card = {
  kind: 'evidence',
  title: '启动慢在哪里',
  message: 2,
  quote: '先缓存所有页面',
  explanation: '缓存会占用内存，首次打开前如果必须处理所有页面，第一张要等所有页面完成。',
  criterion: '先看第一张和打开全部页面是不是同一个需求。',
  verify: '比较小文件和大文件的首屏时间。',
};
const messages = [
  { id: 'q1', role: 'user', text: '点击后只看第一张，导入很慢。' },
  { id: 'a1', role: 'assistant', text: '我建议先缓存所有页面，之后就快了。' },
];
function start() {
  store = new BookStore(dir);
  server.removeAllListeners('request');
  server.on(
    'request',
    createApp({
      bookStore: store,
      port: (server.address() as AddressInfo).port,
      aiProvider: {
        describeDestination: async () => ({ id: destination, label: '示例模型' }),
        streamText: async (p: StreamTextParams) => {
          p.checkDestination?.(destination);
          calls.push(p);
          await onSend?.();
          return { text: reply, providerUsed: 'api-key', modelUsed: 'example' };
        },
      },
    } as unknown as CreateAppOptions),
  );
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'leaf-companion-'));
  server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  host = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  onSend = undefined;
  calls = [];
  destination = 'private-connection';
  reply = JSON.stringify(card);
  start();
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});
async function request(path: string, body?: unknown, origin = host, method = body ? 'POST' : 'GET') {
  return fetch(host + '/api/companion' + path, {
    method,
    headers: { origin, 'x-leafbook-companion': '1', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function get(path: string, body?: unknown) {
  const response = await request(path, body);
  const value = await response.json();
  expect(response.ok, JSON.stringify(value.error)).toBe(true);
  return value;
}
it('导入与预览只在本机进行，分析仅发选中段落，原句可以回看，重开不重发', async () => {
  const input = {
    source: 'text',
    text: '用户：点击后只看第一张，导入很慢。\n助手：我建议先缓存所有页面，之后就快了。\n用户：不要发送这段。',
  };
  const preview = await get('/preview', input);
  expect(preview.messages.map((m: any) => m.text)).toEqual([...messages.map((m) => m.text), '不要发送这段。']);
  expect(calls).toHaveLength(0);
  const { ticket } = await get('/destination');
  const initial = { title: '课件导入', messages: preview.messages.slice(0, 2), ticket };
  const { project, entry } = await get('/analyze', initial);
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls[0]!.messages)).not.toContain('不要发送这段');
  expect(entry.insight).toMatchObject({ quote: card.quote, role: 'assistant', title: card.title });
  expect(project.title).toBe('课件导入');
  store.close();
  start();
  const saved = await get('/projects/' + project.id);
  expect(saved.entries[0]).toEqual(entry);
  expect(JSON.stringify(saved)).not.toContain('导入很慢');
  expect((await get('/analyze', { ...initial, projectId: project.id })).entry.id).toBe(entry.id);
  expect(calls).toHaveLength(1);
  expect(await store.listBooks()).toHaveLength(0);
});

it('跨站或直接把密钥塞进分析请求都会被拦截，预览遮盖且不回显本机用户名', async () => {
  const { ticket } = await get('/destination');
  const token = 'sk-' + 'a'.repeat(34);
  const input = {
    source: 'text',
    text: 'user: API_KEY=' + token + '\nassistant: 文件在 C:\\Users\\someone\\note.txt，联系 owner@example.com。',
  };
  const result = await get('/preview', input);
  expect(JSON.stringify(result)).not.toMatch(/someone|owner@example|sk-aaaa/);
  expect(result.redactions).toBe(3);
  expect((await request('/analyze', { ticket, messages: [{ ...messages[0], text: input.text }] })).status).toBe(400);
  expect((await request('/preview', input, 'https://example.org')).status).toBe(403);
  expect((await fetch(host + '/api/companion/projects')).status).toBe(403);
  expect((await request('/preview', { source: 'codex', threadId: '../other' })).status).toBe(400);
  expect(calls).toHaveLength(0);
});

it('模型连接变更或引用错位不记录，允许安静返回，没有输出时不创建知识卡', async () => {
  let { ticket } = await get('/destination');
  destination = 'switched';
  expect((await request('/analyze', { ticket, messages })).status).toBe(400);
  expect(calls).toHaveLength(0);
  ticket = (await get('/destination')).ticket;
  reply = JSON.stringify({ ...card, message: 1 });
  expect((await request('/analyze', { ticket, messages })).status).toBe(400);
  expect((await get('/projects')).projects).toEqual([]);
  reply = '{"kind":"none"}';
  const { project, entry } = await get('/analyze', { ticket, messages });
  expect(entry.insight).toBeNull();
  expect((await get('/projects/' + project.id)).entries).toHaveLength(0);
  expect(calls).toHaveLength(2);
});

it('追问只带当前知识点，状态、项目关联和移除独立于书籍', async () => {
  const threadId = '12345678-1234-4567-8100-012345678912';
  const { ticket } = await get('/destination');
  const { entry, project } = await get('/analyze', { ticket, messages, threadId });
  expect(project.links).toEqual([{ threadId, lastMessage: 'a1' }]);
  expect(JSON.stringify(calls[0])).not.toContain(threadId);
  const base = '/projects/' + project.id;
  const url = base + '/entries/' + entry.id;
  reply = '例如先测 1 页的加载时间。';
  const asked = await get(url + '/ask', { ticket, question: '举个例子' });
  expect(asked.entry.discussion[0].answer).toBe(reply);
  expect(JSON.stringify(calls[1])).not.toContain(messages[0]!.text);
  expect((await request(url, { state: 'learned' }, host, 'PATCH')).ok).toBe(true);
  expect((await get(base)).entries[0].state).toBe('learned');
  expect((await request(base + '/links/' + threadId, {}, host, 'DELETE')).ok).toBe(true);
  expect((await get(base)).project.links).toEqual([]);
  expect((await request(base, {}, host, 'DELETE')).ok).toBe(true);
  expect((await get('/projects')).projects).toEqual([]);
  expect((await request(base)).status).toBe(400);
});

it('上次预览的末条未勾选也不再算新增，跨页解除后迟到的分析不能恢复跟随', async () => {
  const threadId = '12345678-1234-4567-8100-012345678912';
  const { ticket } = await get('/destination');
  const { project } = await get('/analyze', { ticket, messages, threadId, through: 'unselected' });
  expect(project.links[0].lastMessage).toBe('unselected');
  expect(JSON.stringify(calls[0])).not.toContain('unselected');
  const base = '/projects/' + project.id;
  const pending = Promise.withResolvers<void>(),
    arrived = Promise.withResolvers<void>();
  onSend = async () => {
    arrived.resolve();
    await pending.promise;
  };
  const late = get('/analyze', {
    ticket,
    messages,
    threadId,
    focus: '继续判断',
    projectId: project.id,
    after: 'unselected',
    through: 'next',
  });
  await arrived.promise;
  try {
    expect((await request(base + '/links/' + threadId, {}, host, 'DELETE')).ok).toBe(true);
  } finally {
    pending.resolve();
  }
  expect((await late).project.links).toEqual([]);
  expect((await get(base)).project.links).toEqual([]);
  expect(
    (await request('/preview', { source: 'codex', threadId, projectId: project.id, after: 'unselected' })).status,
  ).toBe(400);
});

it('常见令牌赋值和带签名的链接在本机预览与发送时均会拦截', async () => {
  const secret = 'example-only-placeholder';
  const text = [
    'token 是分词后的单位。',
    'GITHUB_TOKEN=' + secret,
    'TOKEN = "' + secret + '"',
    'refresh_token=' + secret,
    'https://example.invalid/a?signature=' + secret + '&token=' + secret,
  ].join('\n');
  const { ticket } = await get('/destination');
  const local = await get('/preview', { source: 'text', text });
  expect(local.messages[0].text).toContain('token 是分词后的单位。');
  expect(local.messages[0].text).not.toContain(secret);
  const forged = [{ ...messages[0], text }];
  expect((await request('/analyze', { ticket, messages: forged })).status).toBe(400);
  expect(calls).toHaveLength(0);
});
it('第三方错误不会把用户对话或服务信息拼回前端', async () => {
  const { ticket } = await get('/destination');
  onSend = async () => {
    throw Error('模型连接失败。private-service-fixture');
  };
  const r = await request('/analyze', { ticket, messages });
  expect(r.ok).toBe(false);
  expect(await r.text()).not.toContain('private-service-fixture');
});
