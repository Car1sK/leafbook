import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as codexReader from '../src/ai/codex-reader.js';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { companionSearch, passageFor } from '../src/ai/companion-sources.js';
import { DatabaseSync } from 'node:sqlite';
import { BookStore } from '../src/storage/book-store.js';
import type { StreamTextParams } from '../src/ai/provider.js';

let store: BookStore, dir: string, server: ReturnType<typeof createServer>, host: string;
let calls: StreamTextParams[], destination: string, reply: string;
let onSend: (() => Promise<void>) | undefined;
let searches: Array<Record<string, unknown>>;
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
      settingsStore: { getSearchConfig: async () => ({ provider: 'off', configured: {} }) },
      discoverSourcesImpl: async (input: Record<string, unknown>) => {
        searches.push(input);
        if (input.title === 'Set Cover')
          return {
            candidates: [
              {
                url: 'https://en.wikipedia.org/wiki/Vertex_cover',
                title: 'Vertex cover',
                content: 'A vertex is an endpoint.',
              },
              {
                url: 'https://en.wikipedia.org/wiki/Set_cover_problem',
                title: 'Set cover problem',
                content: 'intro '.repeat(400) + 'Set cover problem concerns covering every element of a set.',
              },
            ],
          };
        const content = 'Documented behavior. An observer reports changes in intersection with the viewport.';
        return {
          candidates: [
            {
              url: 'https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API',
              title: 'Observer',
              content,
            },
            { url: 'http://127.0.0.1:4000/untrusted', title: 'bad', content },
          ],
        };
      },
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
  searches = [];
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
  expect(preview.messages.map((m: any) => m.text)).toEqual([
    ...messages.map((m) => m.text),
    '不要发送这段。',
  ]);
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
    text:
      'user: API_KEY=' + token + '\nassistant: 文件在 C:\\Users\\someone\\note.txt，联系 owner@example.com。',
  };
  const result = await get('/preview', input);
  expect(JSON.stringify(result)).not.toMatch(/someone|owner@example|sk-aaaa/);
  expect(result.redactions).toBe(3);
  expect(
    (await request('/analyze', { ticket, messages: [{ ...messages[0], text: input.text }] })).status,
  ).toBe(400);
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
    (await request('/preview', { source: 'codex', threadId, projectId: project.id, after: 'unselected' }))
      .status,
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
const discovery = {
  title: '先给读者第一页',
  method: '按需加载',
  application: '无需等所有页才能打开',
  message: 1,
  quote: '只看第一张',
  reply: { message: 2, quote: '先缓存所有页面' },
  explanation: '你要缩短首次等待，缓存全书主要改善重复访问。',
  example: '先画第一页，翻页时预取下一页。',
  limit: '需要全书离线时另做预取。',
  instruction: '请优先显示第一页，其余页面在后台按需读取。',
};
const expansion = {
  title: '只画读者看得见的几页',
  method: 'Intersection Observer',
  application: '课件滚动预取',
  message: 1,
  quote: '导入很慢',
  memory: 1,
  reference: 'viewport',
  explanation: '沿用你做过的长画廊预取，让浏览器报告快进视口的内容。',
  example: '如果只会往下翻，为什么要同时画 800 页？只绘制可见页和即将出现的相邻页。',
  limit: '需要浏览器接口，缩略图不能替代原件。',
  instruction: '请用 Intersection Observer 预取邻页，滚出视口时释放旧画布，保留原页码。',
};

it('一次分析把需求与 AI 的回复分开定位，拓展只用选中记忆，重开保持两条记录和独立追问', async () => {
  const { ticket } = await get('/destination');
  const memory = ['我用过长画廊预取，偏好能直接操作的例子'];
  const payload = { ticket, messages, memory };
  reply = JSON.stringify({ discovery, expansion });
  const { project, entry, related } = await get('/analyze', payload);
  expect(calls).toHaveLength(1);
  expect(JSON.parse(calls[0]!.messages[0]!.content).memory).toEqual(memory);
  expect(entry.insight).toMatchObject({
    kind: 'discovery',
    role: 'user',
    quote: '只看第一张',
    assistantQuote: '先缓存所有页面',
    instruction: discovery.instruction,
  });
  expect(related.insight).toMatchObject({
    kind: 'expansion',
    method: expansion.method,
    source: { url: 'https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API' },
  });
  expect(entry.pair).toBe(related.id);
  expect(related.pair).toBe(entry.id);
  store.close();
  start();
  const base = '/projects/' + project.id;
  const saved = await get(base);
  expect(saved.entries.map((e: any) => e.id)).toEqual([entry.id, related.id]);
  expect(JSON.stringify(saved)).not.toContain(memory[0]);
  const again = await get('/analyze', { ...payload, projectId: project.id });
  expect(again.entry).toEqual(entry);
  expect(again.related).toEqual(related);
  expect(again.reused).toBe(true);
  expect(calls).toHaveLength(1);
  reply = '邻页进入预取区域时才读取。';
  await get(base + '/entries/' + related.id + '/ask', { ticket, question: '怎么接入？' });
  const updated = await get(base);
  expect(updated.entries[0].discussion).toHaveLength(0);
  expect(updated.entries[1].discussion[0].answer).toBe(reply);
  expect(calls[1]!.messages[0]!.content).not.toContain(discovery.instruction);
  expect(calls[1]!.messages[0]!.content).not.toContain(memory[0]);
  expect(await store.listBooks()).toHaveLength(0);
});
it('已解决的工作可以只有拓展，错误引文不会吞掉另一项，不能把助手的文字冒充读者', async () => {
  const { ticket } = await get('/destination');
  const only = { ...expansion, memory: null };
  reply = JSON.stringify({ discovery: null, expansion: only });
  const first = await get('/analyze', { ticket, messages });
  expect(first.entry.insight.kind).toBe('expansion');
  expect(first.related).toBeUndefined();
  reply = JSON.stringify({
    discovery: { ...discovery, reply: { message: 1, quote: '只看第一张' } },
    expansion: only,
  });
  const partial = await get('/analyze', { ticket, messages });
  expect(partial.entry.insight.kind).toBe('expansion');
  expect(partial.skipped).toBe('invalid');
  reply = JSON.stringify({ discovery, expansion: { ...expansion, reference: 'https://fake.invalid/claim' } });
  const safe = await get('/analyze', { ticket, messages });
  expect(safe.entry.insight.kind).toBe('discovery');
  expect(JSON.stringify(safe)).not.toContain('fake.invalid');
  expect(safe.related).toBeUndefined();
  reply = JSON.stringify({ discovery, expansion: { ...only, instruction: 'https://fake.invalid/claim' } });
  expect((await get('/analyze', { ticket, messages })).related).toBeUndefined();
});
it('选中记忆、深浅与排除清单有明确范围；只换方向不重复分享，也不复用其他项目原文', async () => {
  const { ticket } = await get('/destination');
  reply = JSON.stringify({ discovery, expansion: { ...expansion, memory: null } });
  const first = await get('/analyze', { ticket, messages });
  const id = first.project.id;
  const input = {
    projectId: id,
    ticket,
    messages,
    expandOnly: true,
    depth: 'direct',
    avoid: [{ method: expansion.method, application: expansion.application }],
  };
  const repeated = await get('/analyze', input);
  expect(repeated.skipped).toBe('duplicate');
  expect(JSON.parse(calls[1]!.messages[0]!.content).avoid).toEqual(input.avoid);
  expect(calls[1]!.instructions).toContain('直接讲');
  expect((await get('/projects/' + id)).entries).toHaveLength(2);
  reply = JSON.stringify({
    expansion: { ...expansion, memory: null, application: '延迟加载画廊里的高清图片' },
    discovery: null,
  });
  const fresh = await get('/analyze', input);
  expect(fresh.entry.insight.application).toContain('高清图片');
  expect((await get('/projects/' + id)).entries).toHaveLength(3);
  const wrong = await request('/analyze', { ...input, memory: ['token=' + 'hiddenvalue'] });
  expect(wrong.status).toBe(400);
  expect(calls).toHaveLength(3);
});
it('记忆预览不调用模型、不接收路径，只有勾选的编辑后内容进入拓展', async () => {
  const local = await get('/memory', {
    source: 'text',
    text: '- 我做手绘工具，习惯先导入分层原件\n- 我的工作只保存本地\n- owner@example.com',
  });
  expect(calls).toHaveLength(0);
  expect(local.items[0]).toContain('手绘工具');
  expect(JSON.stringify(local)).not.toContain('owner@example');
  expect((await request('/memory', { source: 'codex', path: 'private' })).status).toBe(400);
  expect((await request('/memory', { source: 'text', text: 'private' }, 'https://example.org')).status).toBe(
    403,
  );
  const { ticket } = await get('/destination');
  reply = JSON.stringify({ discovery: null, expansion });
  const r = await get('/analyze', { messages, ticket, memory: [local.items[0]] });
  expect(r.entry.insight.memoryIndex).toBe(1);
  const sent = JSON.stringify(calls[0]!.messages);
  expect(sent).toContain('手绘工具');
  expect(sent).not.toContain('我的工作只保存本地');
  for (const memory of [
    ['C:\\private\\draft.md'],
    ['https://private.invalid/'],
    ['x'.repeat(481)],
    Array(7).fill('not allowed'),
  ]) {
    expect((await request('/analyze', { messages, ticket, memory })).status).toBe(400);
  }
  expect(calls).toHaveLength(1);
});
it('查公开资料只带确认的检索词，选择原文后绑定来源，冒充的链接和引文不会入库', async () => {
  const { ticket } = await get('/destination');
  expect((await request('/references', { query: 'private', messages })).status).toBe(400);
  expect((await request('/references', { query: 'https://private.invalid/draft' })).status).toBe(400);
  expect(searches).toEqual([]);
  const { sources } = await get('/references', { query: 'Intersection Observer' });
  expect(sources).toHaveLength(1);
  expect(searches[0]!.title).toBe('Intersection Observer');
  expect(searches[0]!.aiProvider).toBeUndefined();
  expect(calls).toHaveLength(0);
  const selected = {
    ...expansion,
    reference: 'selected',
    memory: null,
    cite: 'An observer reports changes in intersection with the viewport.',
  };
  reply = JSON.stringify({ expansion: selected });
  const r = await get('/analyze', { ticket, messages, referenceId: sources[0].id });
  expect(r.entry.insight.source).toMatchObject({ url: sources[0].url, excerpt: selected.cite });
  expect(JSON.stringify(calls[0]!.messages)).not.toContain('https://');
  expect((await request('/analyze', { ticket, messages, referenceId: sources[0].id + 'x' })).status).toBe(
    400,
  );
  reply = JSON.stringify({ expansion: { ...selected, cite: 'This is not in the actual document.' } });
  expect((await request('/analyze', { ticket, messages, referenceId: sources[0].id })).status).toBe(400);
});
it('没有聊天和提问也能用选中的记忆拓展，不将记忆原句写入讲解记录或冒充对话', async () => {
  const { ticket } = await get('/destination');
  const memory = ['我做过长画廊，先加载缩略图再排版，喜欢拿具体项目比较'];
  const task = { ticket, messages: [], memory, expandOnly: true, explanationLanguage: 'en', depth: 'simple' };
  reply = JSON.stringify({ discovery: null, expansion: { ...expansion, message: null, quote: null } });
  const r = await get('/analyze', task);
  expect(r.entry.insight).toMatchObject({ kind: 'expansion', role: 'text', quote: '', memoryIndex: 1 });
  expect(JSON.stringify(await get('/projects/' + r.project.id))).not.toContain(memory[0]);
  expect(calls[0]!.instructions).toMatch(/start with a familiar example/i);
  expect(calls[0]!.instructions).toContain('Teach in English');
  expect(JSON.parse(calls[0]!.messages[0]!.content).messages).toEqual([]);
  for (const payload of [
    { ...task, memory: [] },
    { ...task, expandOnly: false },
    { ...task, threadId: 'abff2356-6331-4fe4-b000-fabcded83d45' },
  ]) {
    expect((await request('/analyze', payload)).status).toBe(400);
  }
  expect(calls).toHaveLength(1);
  for (const bad of [
    { memory: 3 },
    { memory: null },
    { title: memory[0] },
    { quote: memory[0], message: 1 },
  ]) {
    reply = JSON.stringify({ expansion: { ...expansion, message: null, quote: null, ...bad } });
    expect((await request('/analyze', task)).status).toBe(400);
  }
});
it('方法与本地资料不符时不加误导性链接，答复必须发生在所引需求之后', async () => {
  const { ticket } = await get('/destination');
  reply = JSON.stringify({ discovery, expansion: { ...expansion, memory: null, method: 'SQL' } });
  const result = await get('/analyze', { ticket, messages });
  expect(result.related?.insight?.source).toBeUndefined();
  expect(result.entry.insight.title).toEqual(discovery.title);
  reply = JSON.stringify({
    discovery: { ...discovery, message: 2, reply: { ...discovery.reply, message: 1 } },
  });
  expect((await request('/analyze', { ticket, messages: [...messages].reverse() })).status).toBe(400);
});
it('同轮一项损坏或中断时只恢复另一项已经完整、可核对的结果，不拼接多份答复', async () => {
  const { ticket } = await get('/destination');
  const good = JSON.stringify(discovery),
    other = JSON.stringify({ ...expansion, memory: null });
  for (const tail of ['{"quote":"导入很慢"},"reply":null}', other.slice(0, 40)]) {
    reply = '{"discovery":' + good + ',"expansion":' + tail;
    const r = await get('/analyze', { ticket, messages });
    expect(r.skipped).toBe('invalid');
    expect(r.entry.insight.title).toBe(discovery.title);
    expect(r.related).toBeUndefined();
  }
  reply = '{"discovery":{"quote":},"expansion":' + other + '}';
  const only = await get('/analyze', { ticket, messages });
  expect(only.entry.insight.kind).toBe('expansion');
  expect(only.skipped).toBe('invalid');
  reply = '{"discovery":' + good + '}\n{"expansion":' + other + '}';
  expect((await request('/analyze', { ticket, messages })).status).toBe(400);
});
it('可以用选中的公开原文核对已保存的方法，不重写结果，不重发记忆、对话或工作指令', async () => {
  const { ticket } = await get('/destination');
  reply = JSON.stringify({ expansion: { ...expansion, memory: null, reference: null } });
  const first = await get('/analyze', { ticket, messages });
  const { sources } = await get('/references', { query: 'Intersection Observer' });
  const source = sources[0];
  const path = '/projects/' + first.project.id + '/entries/' + first.entry.id + '/ask';
  const payload = { ticket, referenceId: source.id, question: '这份资料支持什么？' };
  reply = JSON.stringify({
    answer: '资料说明能观察元素进入视口。预取多少页要另定。',
    cite: 'An observer reports changes in intersection with the viewport.',
  });
  const response = await get(path, payload);
  expect(response.entry.insight).toEqual(first.entry.insight);
  expect(response.entry.discussion[0].source).toEqual({
    title: source.title,
    url: source.url,
    excerpt: JSON.parse(reply).cite,
  });
  const sent = calls[1]!.messages[0]!.content;
  expect(sent).not.toContain(messages[0]!.text);
  expect(sent).not.toContain(expansion.instruction);
  expect(sent).not.toContain(source.url);
  expect(sent).toContain(source.excerpt);
  reply = JSON.stringify({ answer: '错误', cite: 'not a quotation from the source' });
  expect((await request(path, payload)).status).toBe(400);
  expect((await get('/projects/' + first.project.id)).entries[0].discussion).toHaveLength(1);
  reply = JSON.stringify({ answer: '这段没有讨论具体页数。', cite: null });
  const checked = await get(path, payload);
  expect(checked.entry.discussion[1].source).toBeUndefined();
});
it('公开查找优先使用匹配的方法出处，选段会找到藏在网页后半部的关键词', async () => {
  const signal = new AbortController().signal;
  const known = 'https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API';
  const extra = 'https://example.org/review';
  const q = 'Intersection Observer';
  const confirmed: string[] = [];
  const search = companionSearch(async (query) => {
    confirmed.push(query);
    return [extra];
  });
  expect(await search(q, signal)).toEqual([known, extra]);
  expect(confirmed).toEqual([q]);
  expect(await companionSearch()('unknown query', signal)).toEqual([]);
  expect(await companionSearch()('sinking', signal)).toEqual([]);
  const page = 'navigation '.repeat(180) + 'The ' + q + ' API reports visibility. ' + 'More. '.repeat(243);
  const fragment = passageFor(page, q);
  expect(fragment).toContain(q);
  expect(fragment.length).toBeLessThanOrEqual(1300);
  expect(page.includes(fragment)).toBe(true);
});
it('旧库升级保留原讲解、追问和状态，新结果可以单独成对保存', async () => {
  const { ticket } = await get('/destination');
  const first = await get('/analyze', { ticket, messages });
  const base = '/projects/' + first.project.id;
  const one = base + '/entries/' + first.entry.id;
  reply = '看首屏。';
  await get(one + '/ask', { ticket, question: '先看什么？' });
  await request(one, { state: 'learned' }, host, 'PATCH');
  const before = await get(base);
  const path = store.database.location()!;
  store.close();
  const db = new DatabaseSync(path);
  db.exec(
    "ALTER TABLE companion_entries DROP COLUMN pair_id; UPDATE schema_meta SET value='12' WHERE key='schema_version'",
  );
  db.close();
  start();
  expect(await get(base)).toEqual(before);
  reply = JSON.stringify({ discovery, expansion: { ...expansion, memory: null } });
  const fresh = await get('/analyze', {
    ticket,
    messages,
    projectId: first.project.id,
    focus: '同时确认可用时间',
  });
  const updated = await get(base);
  expect(updated.entries).toHaveLength(3);
  expect(updated.entries[0].pair).toBe(fresh.related.id);
  expect(updated.entries[2]).toEqual(before.entries[0]);
});
it('空拓展不建空项目，不推进关联对话，原样重试可拿到新结果', async () => {
  const { ticket } = await get('/destination');
  const threadId = 'a84d0462-55d1-456c-aee4-f87c1368f87c';
  const req = { ticket, messages, threadId, expandOnly: true };
  reply = JSON.stringify({ discovery: null, expansion: null });
  expect((await request('/analyze', req)).status).toBe(400);
  expect((await get('/projects')).projects).toEqual([]);
  reply = JSON.stringify({ discovery });
  const { project } = await get('/analyze', { ...req, expandOnly: false });
  const next = { ...req, projectId: project.id, after: 'a1', through: 'a2' };
  reply = JSON.stringify({ discovery: null, expansion: null });
  const empty = await get('/analyze', next);
  expect(empty.entry).toBeNull();
  expect(empty.project.links).toEqual(project.links);
  reply = JSON.stringify({ expansion: { ...expansion, memory: null } });
  const result = await get('/analyze', next);
  expect(result.reused).toBe(false);
  expect(result.project.links[0].lastMessage).toBe('a2');
  const another = { ...next, after: 'a2', through: 'a3', focus: '新的目标' };
  const skipped = await get('/analyze', another);
  expect(skipped.skipped).toBe('duplicate');
  expect(skipped.entry).toBeNull();
  expect(skipped.project.links[0].lastMessage).toBe('a2');
  reply = JSON.stringify({ expansion: { ...expansion, memory: null, application: '不同的用途' } });
  expect((await get('/analyze', another)).project.links[0].lastMessage).toBe('a3');
});
it('记忆中的中文并列词不按路径处理，带标题的预览可以原样发送，记忆可独立支撑拓展', async () => {
  const { ticket } = await get('/destination');
  const notes = await get('/memory', {
    source: 'text',
    text: '## Token\n- 优先沿用本地登录。\n## Project ID\n- 自动处理导入/导出，前端/后端分开。',
  });
  expect(notes.items.join(' ')).toContain('导入/导出，前端/后端分开');
  reply = JSON.stringify({ discovery, expansion: { ...expansion, memory: 2, message: null, quote: null } });
  const r = await get('/analyze', { ticket, messages, memory: notes.items });
  expect(r.related.insight.quote).toBe('');
  expect(r.related.insight.memoryIndex).toBe(2);
  expect(JSON.stringify(r)).not.toContain(notes.items[1]);
});
it('在发现中主动附上已分享清单后按新输入分析', async () => {
  const { ticket } = await get('/destination');
  reply = JSON.stringify({ discovery });
  const r = await get('/analyze', { ticket, messages });
  const second = await get('/analyze', {
    ticket,
    messages,
    projectId: r.project.id,
    avoid: [{ method: expansion.method, application: expansion.application }],
  });
  expect(second.reused).toBe(false);
  expect(calls).toHaveLength(2);
});
it('资料入口按完整方法名排在共同用词前，在长文后段提取匹配的依据', async () => {
  const { sources } = await get('/references', { query: 'Set Cover' });
  expect(sources[0]).toMatchObject({
    title: 'Set cover problem',
    excerpt: expect.stringContaining('covering every element'),
  });
  const { ticket } = await get('/destination');
  reply = JSON.stringify({
    expansion: {
      ...expansion,
      method: 'Set Cover',
      reference: 'selected',
      memory: null,
      cite: 'Set cover problem concerns covering every element of a set.',
    },
  });
  await get('/analyze', { ticket, messages, referenceId: sources[0].id, expandOnly: true });
  expect(JSON.parse(calls[0]!.messages[0]!.content).references).toBeUndefined();
});

it('换方向只使用该项目当前条目的原话与用途，保留同轮关系、讨论和读取位置', async () => {
  const { ticket } = await get('/destination');
  const memory = ['之前有一套画廊应用，是这次才选中的记忆。'];
  const threadId = 'd58cfbc2-2df0-435f-b665-e3ba61f9ee16';
  reply = JSON.stringify({ discovery, expansion });
  const { entry, project, related } = await get('/analyze', { ticket, messages, threadId, memory });
  const base = '/projects/' + project.id;
  const endpoint = base + '/entries/' + related.id + '/explore';
  const other = await get('/analyze', { ticket, messages, memory });
  const body = { ticket, explanationLanguage: 'zh-CN' };
  expect(
    (await request('/projects/' + other.project.id + '/entries/' + related.id + '/explore', body)).status,
  ).toBe(400);
  expect((await request(endpoint, { ...body, memory })).status).toBe(400);
  expect((await request(endpoint, { ...body, explanationLanguage: 'en' })).status).toBe(400);
  expect((await request(endpoint, body, 'https://example.org')).status).toBe(403);
  expect(calls).toHaveLength(2);
  reply = JSON.stringify({ expansion: { ...expansion, memory: null } });
  const repeated = await get(endpoint, body);
  expect(repeated.skipped).toBe('duplicate');
  expect(repeated.entry).toBeNull();
  const proposal = {
    ...expansion,
    memory: null,
    method: '阶段计时',
    reference: null,
    title: '只看首屏各阶段耗时',
    application: '拆分解压和渲染耗时',
  };
  reply = JSON.stringify({ expansion: proposal });
  const next = await get(endpoint, body);
  expect(next.entry.insight).toMatchObject({ kind: 'expansion', basedOn: entry.id, title: proposal.title });
  const sent = calls.at(-1)!.messages[0]!.content;
  expect(sent).not.toContain(memory[0]);
  expect(sent).not.toContain(threadId);
  expect(sent).not.toContain(expansion.instruction);
  expect(sent).not.toContain(discovery.quote);
  expect(JSON.parse(sent).messages).toEqual([{ role: 'user', message: 1, text: expansion.quote }]);
  expect((await get(base)).project.links).toEqual(project.links);
  reply = JSON.stringify({
    expansion: {
      ...expansion,
      memory: null,
      method: '视口观察 · Intersection Observer',
      application: '优化长列表图片的内存占用',
    },
  });
  const turn2 = await get(base + '/entries/' + next.entry.id + '/explore', body);
  const freshPrompt = JSON.parse(calls.at(-1)!.messages[0]!.content);
  expect(freshPrompt.references.some((ref: { key: string }) => ref.key === 'viewport')).toBe(false);
  expect(JSON.stringify(freshPrompt)).not.toContain(expansion.application);
  expect(turn2.skipped).toBe('duplicate');
  expect((await get(base)).entries).toEqual([next.entry, entry, related]);
});
it('从发现直接拓展会送出双方原话，但不回传整段对话或旧记忆', async () => {
  const { ticket } = await get('/destination');
  reply = JSON.stringify({ discovery });
  const { entry, project } = await get('/analyze', { ticket, messages });
  const path = '/projects/' + project.id + '/entries/' + entry.id + '/explore';
  reply = JSON.stringify({ expansion: { ...expansion, memory: null, quote: discovery.quote } });
  const result = await get(path, { ticket });
  expect(result.entry.insight.basedOn).toBe(entry.id);
  const sent = JSON.parse(calls[1]!.messages[0]!.content);
  expect(sent.messages.map((m: any) => m.text)).toEqual([discovery.quote, discovery.reply.quote]);
  expect(sent.memory).toBeUndefined();
  expect(sent.focus).toContain(discovery.application);
});

it('最近会话只能由本机显式请求，列表不缓存也不读取消息或请求模型', async () => {
  const threads = [
    { threadId: '2db544e8-84bf-43b4-8ccd-da53b9002859', title: '课件整理', updatedAt: 1700000000 },
  ];
  const list = vi.spyOn(codexReader, 'listRecentCodexThreads').mockResolvedValue(threads);
  const read = vi.spyOn(codexReader, 'readCodexConversation').mockRejectedValue(Error('unexpected read'));
  try {
    await get('/projects');
    expect((await request('/recent', {}, 'https://example.org')).status).toBe(403);
    expect((await request('/recent', { path: 'other' })).status).toBe(400);
    expect(list).not.toHaveBeenCalled();
    const r = await request('/recent', {});
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(await r.json()).toEqual({ threads });
    expect(list).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  } finally {
    list.mockRestore();
    read.mockRestore();
  }
});
it('从仅有记忆的拓展换方向不带出旧记忆，新的追问不回传内部记录号', async () => {
  const { ticket } = await get('/destination');
  const memory = ['这是一条只供本轮使用的记忆，我想从同一项目寻找跨领域方法。'];
  reply = JSON.stringify({ expansion: { ...expansion, message: null, quote: null } });
  const first = await get('/analyze', { ticket, memory, messages: [], expandOnly: true });
  const base = '/projects/' + first.project.id + '/entries/';
  reply = JSON.stringify({
    expansion: {
      ...expansion,
      memory: null,
      method: '提前下载',
      application: '提前准备下一节资料',
      quote: expansion.application,
      reference: null,
    },
  });
  const next = await get(base + first.entry.id + '/explore', { ticket });
  expect(next.entry.insight.basedOn).toEqual(first.entry.id);
  expect(JSON.stringify(calls[1]!.messages)).not.toContain(memory[0]);
  expect(JSON.parse(calls[1]!.messages[0]!.content).messages).toEqual([
    { message: 1, role: 'text', text: expansion.application },
  ]);
  reply = '离线准备。';
  await get(base + next.entry.id + '/ask', { ticket, question: '能举个例子吗？' });
  expect(calls[2]!.messages[0]!.content).not.toContain(first.entry.id);
});
