import { createHash, randomUUID } from 'node:crypto';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CreateAppOptions } from '../src/app.js';
import { targetTicket } from '../src/ai/companion.js';
import type { StreamTextParams } from '../src/ai/provider.js';
import { mountCompanion } from '../src/http/companion.js';
import { Companions } from '../src/storage/companions.js';
import { openStudyBookDatabase } from '../src/storage/sqlite-db.js';

const input = {
  ticket: targetTicket('fixture'),
  messages: [{ id: 'p0', role: 'assistant', text: '先缓存所有页面，之后就快了。' }],
};
const point = {
  kind: 'evidence', title: 'When does the first page appear?', message: 1, quote: '先缓存所有页面',
  explanation: 'Caching takes time.', criterion: 'Check whether rendering waits for all pages.',
  verify: 'Compare the time to first render.',
};
let db: ReturnType<typeof openStudyBookDatabase>, app: express.Express;
let calls: StreamTextParams[], reply: string, ui: string;
let onSend: (() => void) | undefined;
beforeEach(() => {
  db = openStudyBookDatabase(':memory:');
  app = express();
  app.use(express.json());
  calls = [];
  reply = JSON.stringify(point);
  onSend = undefined;
  ui = 'en';
  mountCompanion(app, {
    bookStore: { database: db },
    aiProvider: {
      streamText: async (params: StreamTextParams) => {
        params.checkDestination?.('fixture');
        calls.push(params);
        onSend?.();
        return { text: reply };
      },
    },
  } as unknown as CreateAppOptions);
});
afterEach(() => db.close());

// Exercise the real routes in memory. No listener, external model, or local conversation is needed.
async function call(path: string, body?: object, method = body ? 'POST' : 'GET', status = 200) {
  const req = new IncomingMessage(new Socket());
  req.method = method;
  req.url = '/api/companion' + path;
  const payload = Buffer.from(body ? JSON.stringify(body) : '');
  req.headers = {
    host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-leafbook-companion': '1', 'x-leafbook-language': ui,
    'content-type': 'application/json', 'content-length': String(payload.length),
  };
  req.push(payload);
  req.push(null);
  const res = new ServerResponse(req);
  const text = await new Promise<string>((resolve) => {
    res.end = (chunk?: unknown) => {
      resolve(String(chunk));
      return res;
    };
    app(req, res);
  });
  expect(res.statusCode, text).toBe(status);
  return JSON.parse(text);
}

it('未指定语言的旧请求继续用中文，空结果的默认项目名称跟随讲解语言', async () => {
  reply = '{"kind":"none"}';
  const legacy = await call('/analyze', input);
  expect(legacy.project.explanationLanguage).toBe('zh-CN');
  expect(legacy.project.title).toBe('伴学项目 ' + legacy.project.updatedAt.slice(0, 10));
  expect(calls[0]!.instructions).toContain('讲解默认用简体中文');
  ui = 'zh-CN';
  const current = await call('/analyze', { ...input, explanationLanguage: 'en' });
  expect(current.project.title).toBe('Project ' + current.project.updatedAt.slice(0, 10));
  expect(calls[1]!.instructions).toContain('Teach in English');
  expect((await call('/projects/' + legacy.project.id)).project).toEqual(legacy.project);
});

it('项目语言独立于界面，原话与手写问题不翻译，追问只发送当前讲解与本次问题', async () => {
  ui = 'zh-CN';
  const { project, entry } = await call('/analyze', {
    ...input, title: '项目原名', threadId: randomUUID(), explanationLanguage: 'en',
  });
  expect(project).toMatchObject({ title: '项目原名', explanationLanguage: 'en' });
  expect(entry.insight.quote).toBe(point.quote);
  expect(calls[0]!.instructions).toContain('Teach in English');
  expect(JSON.stringify(calls[0]!.messages)).not.toContain(project.title);
  expect(JSON.stringify(calls[0]!.messages)).not.toContain(project.links[0].threadId);
  const base = '/projects/' + project.id;
  const ask = base + '/entries/' + entry.id + '/ask';
  reply = 'Time the first page separately.';
  const question = '怎么测？';
  const result = await call(ask, { ticket: input.ticket, question });
  expect(result.entry.discussion).toEqual([{ question, answer: reply }]);
  expect(calls[1]!.instructions).toContain('Teach in English');
  expect(JSON.parse(calls[1]!.messages[0]!.content)).toEqual({ insight: entry.insight, question });
  ui = 'en';
  await call(base, { explanationLanguage: 'zh-CN' }, 'PATCH');
  reply = '先测第一页。';
  await call(ask, { ticket: input.ticket, question: 'What should I measure?' });
  expect(calls[2]!.instructions).toContain('讲解默认用简体中文');
  const saved = await call(base);
  expect(saved.project).toMatchObject({ explanationLanguage: 'zh-CN', title: project.title, links: project.links });
  expect(saved.entries[0].insight).toEqual(entry.insight);
  expect(saved.entries[0].discussion[0]).toEqual(result.entry.discussion[0]);
  const denied = await call(ask, { ticket: targetTicket('other'), question }, 'POST', 400);
  expect(denied.error.code).toBe('connection_changed');
  expect(calls).toHaveLength(3);
  expect((await call(base)).entries).toEqual(saved.entries);
});

it('旧中文指纹继续命中，同一片段切换语言只多请求一次，切回不重发', async () => {
  const projectId = randomUUID(), id = randomUUID(), now = new Date().toISOString();
  const base = '/projects/' + projectId;
  const hash = createHash('sha256').update(JSON.stringify(['', ['assistant', input.messages[0]!.text]])).digest('hex');
  db.prepare('INSERT INTO companion_projects(id,title,updated_at) VALUES (?,?,?)').run(projectId, '旧项目', now);
  db.prepare('INSERT INTO companion_entries(id,project_id,created_at,fingerprint) VALUES (?,?,?,?)')
    .run(id, projectId, now, hash);
  const data = { ...input, projectId };
  expect((await call('/projects')).projects[0].explanationLanguage).toBe('zh-CN');
  expect((await call('/analyze', data)).entry.id).toBe(id);
  expect(calls).toHaveLength(0);
  await call(base, { explanationLanguage: 'en' }, 'PATCH');
  expect(new Companions(db).find(projectId).explanationLanguage).toBe('en');
  const english = await call('/analyze', data);
  expect(english.reused).toBe(false);
  expect(calls[0]!.instructions).toContain('Teach in English');
  expect((await call('/analyze', data)).entry.id).toBe(english.entry.id);
  await call(base, { explanationLanguage: 'zh-CN' }, 'PATCH');
  expect((await call('/analyze', data)).entry.id).toBe(id);
  expect(calls).toHaveLength(1);
});

it('换语言不绕过连接、遮盖、逐字引用和输入检查，连接变化返回稳定错误码', async () => {
  const data = { ...input, explanationLanguage: 'en' };
  const denied = (body: object) => call('/analyze', body, 'POST', 400);
  const wrong = await denied({ ...data, ticket: targetTicket('other') });
  expect(wrong.error.code).toBe('connection_changed');
  expect(wrong.error.message).toMatch(/connection changed/i);
  await denied({ ...input, explanationLanguage: 'fr' });
  const text = 'user: password=fixture-value';
  const preview = await call('/preview', { source: 'text', text });
  expect(preview.redactions).toBe(1);
  expect(JSON.stringify(preview)).not.toContain('fixture-value');
  await denied({ ...data, messages: [{ ...input.messages[0], text }] });
  expect(calls).toHaveLength(0);
  reply = JSON.stringify({ ...point, quote: preview.messages[0].text });
  await denied({ ...data, messages: preview.messages });
  reply = JSON.stringify({ ...point, quote: 'Cache all the pages first' });
  expect((await denied(data)).error.message).toContain('Nothing was saved');
  onSend = () => { throw Object.assign(new Error('private-service-fixture'), { code: 'connection_changed' }); };
  const switched = await denied(data);
  expect(switched.error).toEqual(wrong.error);
  expect((await call('/projects')).projects).toEqual([]);
});

it('项目语言变化后拒绝过期的发起和返回，保留原记录和关联进度', async () => {
  const threadId = randomUUID();
  const { project, entry } = await call('/analyze', { ...input, threadId, explanationLanguage: 'en' });
  const base = '/projects/' + project.id;
  await call(base, { explanationLanguage: 'de' }, 'PATCH', 400);
  await call('/analyze', { ...input, projectId: project.id, explanationLanguage: 'zh-CN' }, 'POST', 400);
  expect(calls).toHaveLength(1);
  const store = new Companions(db);
  onSend = () => { store.setLanguage(project.id, 'zh-CN'); };
  await call('/analyze', {
    ...input, projectId: project.id, threadId, after: 'p0', through: 'p1', focus: 'Timing',
  }, 'POST', 400);
  onSend = () => { store.setLanguage(project.id, 'en'); };
  reply = '迟到的回答';
  await call(base + '/entries/' + entry.id + '/ask', { ticket: input.ticket, question: 'Why?' }, 'POST', 400);
  expect(calls).toHaveLength(3);
  expect(await call(base)).toEqual({ project, entries: [entry] });
});
