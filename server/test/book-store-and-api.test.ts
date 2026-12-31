import { questionFixture, quizMarkdown } from './quiz-fixture.js';
import { smallPdf } from './pdf-fixture.js';
import { pptxFixtureFiles, zipFiles } from './pptx-fixture.js';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatGPTClient } from '../src/ai/account.js';
import type { CredentialEncryption } from '../src/shared/account.js';
import { AIProviderManager } from '../src/ai/provider.js';
import {
  buildAdaptOutlinePrompt,
  buildChapterLecturePrompt,
  buildChapterPartPrompt,
  buildChapterPlanPrompt,
  buildLegacyContinueMainlinePrompt,
  buildOutlinePrompt,
  buildFollowupPrompt,
  buildTrunkContinuationPrompt,
  condenseMarkdownContext,
  deriveNodeTitle,
  parseFeynmanResponse,
} from '../src/ai/prompts.js';
import {
  buildGroundedSourceContext,
  expandBilingualQuery,
  groundChapterSources,
  extractAndVerifyCitations,
  extractTextFromHtml,
  selectRelevantSourceContext,
} from '../src/ai/source-context.js';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { deletionScope, deletionVersion, outlineSnapshot } from '../src/outline-snapshot.js';
import {
  normalizeProxyUrl,
  parseRegQueryProxyOutput,
  parseScutilProxyOutput,
  parseWindowsProxyServer,
  ProxyManager,
} from '../src/http/proxy.js';
import { sourceContentHash } from '../src/ai/local-files.js';
import { BookStore, exportBookJson, exportBookMarkdown, MAX_CHAPTERS_PER_BOOK } from '../src/storage/book-store.js';
import { SettingsStore } from '../src/storage/settings-store.js';
import type { Book, StreamSseEvent } from '../src/types.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

/** Deterministic in-memory encryption provider for fast isolated HTTP/SSE tests. */
function makeTestEncryption(): CredentialEncryption {
  return {
    id: 'test-xor-v1',
    isAvailable: () => true,
    encrypt: (plaintext) => {
      const bytes = Buffer.from(plaintext, 'utf8');
      for (let i = 0; i < bytes.length; i++) bytes[i] = bytes[i]! ^ 0x5a;
      return new Uint8Array(bytes);
    },
    decrypt: (ciphertext) => {
      const bytes = Buffer.from(ciphertext);
      for (let i = 0; i < bytes.length; i++) bytes[i] = bytes[i]! ^ 0x5a;
      return bytes.toString('utf8');
    },
  };
}

function makeDisconnectedChatGPTClient(): ChatGPTClient {
  return {
    signIn: async () => ({ status: 'disconnected', sharing: false }),
    cancelSignIn: () => undefined,
    getSession: async () => ({ status: 'disconnected', sharing: false }),
    listProfiles: async () => [],
    selectProfile: async () => ({ status: 'disconnected', sharing: false }),
    listModels: async () => {
      throw new Error('Should not be called while disconnected');
    },
    disconnect: async () => undefined,
    streamResponse: async () => {
      throw new Error('Not connected');
    },
  };
}

function createSseResponse(chunks: string[], opts?: { delayMs?: number; dropBeforeDone?: boolean }): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        if (opts?.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk }, finish_reason: null }] })}\n\n`),
        );
      }
      if (!opts?.dropBeforeDone) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function parseSseText(raw: string): StreamSseEvent[] {
  return raw
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block.startsWith('data:'))
    .map((block) => JSON.parse(block.slice(5).trim()) as StreamSseEvent);
}

async function startTestServer(fetchImpl: typeof fetch, discoverSourcesImpl?: CreateAppOptions['discoverSourcesImpl']) {
  const dataDir = await makeTempDir('study-book-data-');
  const secretDir = await makeTempDir('study-book-secret-');
  const encryption = makeTestEncryption();
  const settingsStore = new SettingsStore(secretDir, encryption);
  const bookStore = new BookStore(dataDir);

  await settingsStore.saveApiKeyConfig({
    baseUrl: 'https://mock-llm.local/v1',
    model: 'mock-gpt',
    apiKey: 'sk-mock-key-123456',
  });
  await settingsStore.updateSettings({ providerMode: 'api-key' });

  const aiProvider = new AIProviderManager({
    secretDir,
    encryption,
    settingsStore,
    chatgptClient: makeDisconnectedChatGPTClient(),
    fetchImpl,
  });

  // Bind ephemeral port first to get the actual port, then recreate app with exact port allowlist
  const tempServer = createApp({ bookStore, settingsStore, aiProvider, port: 0 }).listen(0, '127.0.0.1');
  await new Promise<void>((r) => tempServer.once('listening', r));
  const port = (tempServer.address() as AddressInfo).port;
  await new Promise<void>((r) => tempServer.close(() => r()));

  const app = createApp({ bookStore, settingsStore, aiProvider, port, discoverSourcesImpl });
  const server = app.listen(port, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', r));
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    port,
    dataDir,
    bookStore,
    settingsStore,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      bookStore.close();
    },
  };
}

describe('Study Book Server API & concurrency invariants', () => {
  it('复习数字、导出和画像独立完成旧库初始化，不再为此重复加载全书架', async () => {
    const env = await startTestServer(async () => { throw Error('offline'); });
    try {
      const legacy = join(env.dataDir, 'books');
      await mkdir(legacy, { recursive: true });
      const now = new Date().toISOString();
      const book = {id:'book_imported',title:'原书',overview:'内容',chapters:[],createdAt:now,updatedAt:now};
      await writeFile(join(legacy, book.id + '.json'), JSON.stringify(book));
      const list = vi.spyOn(env.bookStore, 'listBooks');
      const cards = vi.spyOn(env.bookStore.reviewEngine, 'getDueSummary');
      const counts = await fetch(env.baseUrl + '/api/review/due?countsOnly=1');
      expect(await counts.json()).toEqual({dueToday:0,totalDue:0,completedToday:0,deferredCount:0,totalCards:0,dailyCap:10});
      expect(cards).not.toHaveBeenCalled();
      expect(env.bookStore.database.prepare('SELECT title FROM books WHERE id=?').get(book.id)).toMatchObject({title:'原书'});
      for (const url of ['/api/review/due', '/api/review/export-anki.tsv', '/api/profile/learner']) {
        const result = await fetch(env.baseUrl + url);
        expect(result.status).toBe(200);
        await result.text();
      }
      expect(list).not.toHaveBeenCalled();
    } finally {
      await env.close();
    }
  });
  it('生成只读本书，旁支可单次点选短概念，不携带书名、划词、问答和错题，也不能沿用过期选择', async () => {
    const sent: string[] = [];
    const env = await startTestServer(async (_url, init) => {
      sent.push(String(init?.body));
      return createSseResponse(['本次回答。']);
    });
    try {
      const create = (title: string, keyConcepts: string[]) => env.bookStore.createBook({
        title, overview: '', learningMode: 'fast', chapters: [{ title: '第一章', summary: '', keyConcepts }],
      });
      const source = await create('PRIVATE_SHELF', ['TopicChoice', 'NotSelected', 'https://example.org/private', '名字'.repeat(24)]);
      const other = await create('本书', []);
      const quiz = questionFixture('PRIVATE_QUESTION', ['PRIVATE_WRONG','PRIVATE_CORRECT'], 1, 'PRIVATE_NOTE');
      await env.bookStore.mutateBook(source.id, b => {
        const ch = b.chapters[0]!;
        ch.status = 'ready';
        ch.rootNodeId = 'n_private';
        ch.nodes.n_private = {
          id: 'n_private', parentId: null, childrenIds: [], kind: 'lecture', title: 'PRIVATE_TITLE',
          content: 'PRIVATE_BODY' + quizMarkdown(quiz), anchor: {quote:'PRIVATE_QUOTE', prefix:'', suffix:''},
          status:'ready', mastery:'mastered', createdAt:b.createdAt, updatedAt:b.updatedAt,
        };
      });
      await env.bookStore.saveQuizAttempt({
        bookId: source.id, chapterId: source.chapters[0]!.id, nodeId: 'n_private', ...quiz, selectedIndex: 0,
      });
      const engine = env.bookStore.reviewEngine;
      expect(engine.getCrossBookProfile(source.id).activeMisconceptions.length).toBe(1);
      expect(engine.getCrossBookProfile(other.id)).toEqual({masteredConcepts:[],activeMisconceptions:[]});
      const url = env.baseUrl + '/api/books/' + other.id;
      const path = url + '/chapters/' + other.chapters[0]!.id;
      const post = async (p: string, data: object) => (await fetch(p, {method:'POST',headers:{'content-type':'application/json', origin:env.baseUrl}, body:JSON.stringify(data)})).text();
      await post(path + '/generate', {});
      const root = (await env.bookStore.getBook(other.id))!.chapters[0]!.rootNodeId;
      expect(root).toBeTruthy();
      const preview = async () => (await fetch(url + '/concepts')).json();
      const available = await preview();
      expect(available.to).toContain('mock-llm.local');
      expect(available.books).toEqual([{id:source.id,title:'PRIVATE_SHELF',concepts:['TopicChoice','NotSelected']}]);
      const ask = (ticket?: string, concepts = ['TopicChoice']) => post(path + '/nodes/' + root + '/ask', {
        role:'leaf', question:'这是什么？',
        ...(ticket ? {concepts:{ticket,sourceId:source.id,labels:concepts}} : {}),
      });
      await ask(available.ticket);
      await ask();
      expect(sent).toHaveLength(3);
      expect(sent[0]).not.toContain('TopicChoice');
      expect(sent[1]).toContain('TopicChoice');
      expect(sent[2]).not.toContain('TopicChoice');
      expect(sent.join('')).not.toMatch(/PRIVATE_|NotSelected/);
      expect(JSON.stringify(await env.bookStore.exportBackup(other.id))).not.toMatch(/TopicChoice|PRIVATE_/);
      await ask(available.ticket, ['PRIVATE_QUOTE']);
      expect(sent).toHaveLength(3);
      await env.settingsStore.saveApiKeyConfig({baseUrl:'https://mock-llm.local/v1', model:'mock-gpt',apiKey:'second-test-only'});
      await ask(available.ticket);
      expect(sent).toHaveLength(3);
      const fresh = await preview();
      await env.bookStore.setBookLearningMode(source.id, 'review');
      await ask(fresh.ticket);
      expect((await preview()).books).toEqual([]);
      await env.bookStore.setBookLearningMode(source.id, 'fast');
      await ask(fresh.ticket);
      await env.bookStore.setBookLearningMode(other.id, 'review');
      await ask((await preview()).ticket);
      expect(sent).toHaveLength(3);
    } finally { await env.close(); }
  });

  it('手动重出小测后切换连接，不把新题和原文交给另一个模型盲解', async () => {
    const calls: string[] = [];
    const env = await startTestServer(async address => {
      calls.push(new URL(String(address)).hostname);
      if (calls.length === 1) {
        await env.settingsStore.saveApiKeyConfig({baseUrl:'https://other.local/v1',model:'mock-gpt',apiKey:'other-test-only'});
      }
      return createSseResponse([JSON.stringify({
        question:'哪一个是偶数？', options:['1', '2'], answerLetter:'B', answerText:'2', explanation:'2 可以被 2 整除。',
      })]);
    });
    try {
      const book = (await env.bookStore.openExample('requested'))!;
      await env.bookStore.setBookLearningMode(book.id,'deep');
      const chapter = book.chapters[0]!;
      const node = chapter.nodes[chapter.rootNodeId!]!;
      const res = await fetch(env.baseUrl + '/api/books/' + book.id + '/chapters/' + chapter.id + '/nodes/' + node.id + '/quiz', {
        method:'POST', headers:{'content-type':'application/json', origin:env.baseUrl},
        body: JSON.stringify({from:node.version ?? 1,questionHash:node.quality!.quizzes![0]!.id,action:'replace'}),
      });
      const result = await res.text();
      expect(calls).toEqual(['mock-llm.local']);
      expect(res.status).toBe(409);
      expect(result).toContain('连接已变化');
      expect((await env.bookStore.getBook(book.id))!.chapters[0]!.nodes[node.id]!.content).toBe(node.content);
    } finally { await env.close(); }
  });

  it('自动续写不得把原请求交给生成中途切换的新服务', async () => {
    const calls: string[] = [];
    const env = await startTestServer(async address => {
      calls.push(new URL(String(address)).hostname);
      if (calls.length === 1) {
        await env.settingsStore.saveApiKeyConfig({baseUrl:'https://other.local/v1',model:'mock-gpt',apiKey:'other-test-only'});
        return createSseResponse(['需要保留的正文'.repeat(800)], {dropBeforeDone:true});
      }
      return createSseResponse(['不应收到这次请求']);
    });
    try {
      const book = await env.bookStore.createBook({title:'切换',overview:'',learningMode:'fast',chapters:[{title:'原章',summary:'',keyConcepts:[]}]});
      const res = await fetch(env.baseUrl + '/api/books/' + book.id + '/chapters/' + book.chapters[0]!.id + '/generate', {
        method:'POST', headers:{'content-type':'application/json', origin:env.baseUrl}, body:'{}',
      });
      const events = parseSseText(await res.text());
      expect(calls).toEqual(['mock-llm.local']);
      expect(events.at(-1)).toMatchObject({type:'error'});
      expect(JSON.stringify(events.at(-1))).toContain('连接已变化');
    } finally { await env.close(); }
  });

  it('复习批量上传不合并全文，任一份都能溯源，失败后原批次可重用', async () => {
    let planPrompt = '';
    let first = true;
    const env = await startTestServer(async (_address, init) => {
      planPrompt = String(init?.body);
      if (first) {
        first = false;
        return new Response('unavailable', { status: 503 });
      }
      return createSseResponse([JSON.stringify({
        chapters: [{title:'专题',sourceRefs:['S2']}],
        referenceAnchors: [{kind:'course',name:'不要还原',role:'参考',confidence:'high'}],
      })]);
    });
    const headers = { origin: env.baseUrl };
    const post = (path: string, value: unknown) => fetch(env.baseUrl + path, {method:'POST',
      headers: {...headers, 'content-type':'application/json'}, body: JSON.stringify(value)});
    try {
      const upload = (name: string, draftId?: string) => fetch(env.baseUrl + '/api/source-drafts/text', {
        method: 'POST', body: name + ' full original '.repeat(50), headers: {
          ...headers, 'content-type':'application/octet-stream', 'x-file-name': encodeURIComponent(name + '.txt'),
          ...(draftId ? { 'x-source-draft': draftId } : {}),
        },
      });
      const a = await (await upload('开篇')).json();
      const b = await (await upload('期末推导', a.draftId)).json();
      const slides = zipFiles(pptxFixtureFiles());
      const c = await (await fetch(env.baseUrl + '/api/source-drafts/pptx', {
        method: 'POST', body: new Uint8Array(slides),
        headers: { ...headers, 'content-type': 'application/octet-stream', 'x-source-draft': a.draftId },
      })).json();
      expect(b.source).not.toHaveProperty('content');
      expect(b.draftId).toBe(a.draftId);
      const draft = { id: a.draftId, sourceIds: [a.source.id, b.source.id, c.source.id] };
      const data = { learningMode: 'review', title: '备考', sourceDraft: draft, referenceAnchors: [] };
      const stale = await post('/api/books/generate-outline', { ...data, sourceDraft:{...draft, sourceIds:[a.source.id]} });
      expect(stale.status).toBe(409);
      expect((await stale.json()).error.code).toBe('draft_changed');
      expect(planPrompt).toBe('');
      expect((await post('/api/books/generate-outline', data)).ok).toBe(false);
      expect(await env.bookStore.listBooks()).toHaveLength(0);
      const response = await post('/api/books/generate-outline', data);
      expect(response.status).toBe(201);
      const {book} = await response.json();
      expect(planPrompt).toContain('期末推导');
      expect(planPrompt).toContain('先验证单位');
      expect(planPrompt).not.toMatch(/originalPptxBytes|pptx-originals|original\.pptx/);
      expect(planPrompt).not.toContain(slides.toString('base64'));
      expect(book.sources[2].originalPptxBytes).toBe(slides.length);
      expect(book.referenceAnchors).toEqual([]);
      expect(book.chapters[0].sourceRefs).toEqual([b.source.id]);
      expect(book.sources[0]).not.toHaveProperty('content');
      const path = env.baseUrl + '/api/books/' + book.id;
      expect((await (await fetch(path)).json()).book.sources[1]).not.toHaveProperty('content');
      const detail = await fetch(path + '/sources/' + b.source.id);
      expect((await detail.json()).source.content).toContain('期末推导');
      const used = await upload('多余', a.draftId);
      expect(used.status).toBe(410);
      expect((await used.json()).error.code).toBe('draft_expired');
      expect((await post('/api/books', { ...data, chapters:[{title:'单元',summary:'复习'}] })).ok).toBe(false);
      expect((await post('/api/books', {title:'课程',sources:[{kind:'local-file',title:'文件',content:'fragment',origin:'test.ts'}],
        chapters:[{title:'预览',summary:'内容'}]})).status).toBe(400);
    } finally { await env.close(); }
  });

  it('DeepSeek 搜索单独保存密钥，切换后可沿用，清除后不影响模型或其他搜索服务', async () => {
    const env = await startTestServer(async () => { throw new Error('保存设置不应调用模型'); });
    const endpoint = env.baseUrl + '/api/settings/search';
    const save = (provider: string, apiKey?: string) => fetch(endpoint, {
      method: 'PUT', headers: { origin: env.baseUrl, 'content-type': 'application/json' },
      body: JSON.stringify({ provider, apiKey }),
    });
    try {
      const model = await env.settingsStore.getApiKeyPublicConfig();
      expect((await save('deepseek')).status).toBe(400);
      const saved = { provider: 'deepseek', configured: { deepseek: true, tavily: false, bocha: false } };
      expect(await (await save('deepseek', 'fixture-search')).json()).toEqual(saved);
      expect(await (await fetch(endpoint)).json()).toEqual(saved);
      await save('bocha', 'fixture-other');
      expect(await (await save('deepseek')).json()).toEqual({
        provider: 'deepseek', configured: { deepseek: true, tavily: false, bocha: true },
      });
      expect(await env.settingsStore.resolveSearchKey('deepseek')).toBe('fixture-search');
      const cleared = await fetch(endpoint + '/deepseek', { method: 'DELETE', headers: { origin: env.baseUrl } });
      expect(await cleared.json()).toEqual({ provider: 'off', configured: { deepseek: false, tavily: false, bocha: true } });
      expect((await save('deepseek')).status).toBe(400);
      expect(await env.settingsStore.getApiKeyPublicConfig()).toEqual(model);
    } finally { await env.close(); }
  });

  it('补充搜索独立开关，章节补抓去重、最多两份并保留已有资料和正文', async () => {
    const queries: string[] = [];
    const env = await startTestServer(async () => { throw new Error('unexpected model request'); },
      async ({ title, primaryOnly, supplementalSearch }) => {
        queries.push(title);
        expect(primaryOnly).toBe(true);
        expect(supplementalSearch).toBeUndefined();
        const content = 'reviewable source material '.repeat(20);
        const candidates = ['generic', 'one', 'one#duplicate', 'two', 'three'].map(id => ({
          id, title: id === 'generic' ? '基础课' : '文档 ' + id, url: 'https://docs.python.org/' + id, domain: 'docs.python.org',
          provenance: 'auto-primary' as const, authorityLabel: '官方文档', excerpt: content.slice(0, 40),
          content, charCount: content.length, recommended: false,
        }));
        return { candidates, referenceAnchors: [] };
      });
    const request = (path: string, method: string, data?: unknown) => fetch(env.baseUrl + path, {
      method, headers: { origin: env.baseUrl, 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    try {
      const settings = '/api/settings/search';
      expect((await request(settings, 'PUT', { provider: 'chatgpt' })).status).toBe(400);
      const saved = await request(settings, 'PUT', { provider: 'bocha', apiKey: 'fixture-only' });
      expect(await saved.json()).toEqual({ provider: 'bocha', configured: { deepseek: false, tavily: false, bocha: true } });
      expect((await request(settings + '/bocha', 'DELETE')).status).toBe(200);
      const book = await env.bookStore.createBook({ title: '基础课', overview: '不应进入搜索', learningMode: 'review',
        sources: [{ id: 'myfile', kind: 'text', title: '笔记', content: 'original private course material' }],
        chapters: [{ title: '文档', summary: '本地摘要', keyConcepts: [], sourceRefs: ['myfile'] },
          { title: '其他', summary: '单独章节', keyConcepts: [] }] });
      const ch = book.chapters[0]!;
      const url = '/api/books/' + book.id + '/chapters/' + ch.id + '/supplement';
      expect((await request('/api/books/' + book.id, 'GET')).status).toBe(200);
      expect(queries).toEqual([]);
      const added = await request(url, 'POST', {});
      expect(added.status).toBe(200);
      const changes = await added.json() as { sources: {id: string; title: string}[]; sourceRefs: string[] };
      expect(changes.sources).toHaveLength(2);
      expect(changes.sources.map(s => s.title)).toEqual(['文档 one', '文档 two']);
      expect(changes.sourceRefs).toEqual(['myfile', ...changes.sources.map(s => s.id)]);
      const reread = (await env.bookStore.getBook(book.id))!;
      expect(reread.chapters[0]!.sourceRefs).toEqual(changes.sourceRefs);
      expect(reread.chapters[1]).toEqual(book.chapters[1]);
      expect(reread.sources?.[0]?.content).toBe('original private course material');
      expect(queries).toEqual(['文档 · 基础课']);
      expect((await env.bookStore.searchSourceChunks(book.id, 'reviewable')).length).toBeGreaterThan(0);
    } finally { await env.close(); }
  });

  it('guards all /api routes against foreign Host, Origin, and cross-site fetches, and keeps GET /api/settings non-blocking', async () => {
    const env = await startTestServer(async () => createSseResponse(['ok']));
    try {
      // GET /api/settings returns immediately even though ChatGPT is disconnected
      const settingsRes = await fetch(`${env.baseUrl}/api/settings`);
      expect(settingsRes.status).toBe(200);
      const settingsJson = (await settingsRes.json()) as {
        providerMode: string;
        chatgpt: { session: { status: string } };
        apiKey: { configured: boolean; keyHint: string };
      };
      expect(settingsJson.providerMode).toBe('api-key');
      expect(settingsJson.chatgpt.session.status).toBe('disconnected');
      expect(settingsJson.apiKey.configured).toBe(true);
      expect(settingsJson.apiKey.keyHint).toBe('sk-m…3456');

      // Foreign Origin on POST must be blocked
      const foreignOriginRes = await fetch(`${env.baseUrl}/api/books`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example.com',
        },
        body: JSON.stringify({ title: 'x', chapters: [{ title: 'c1' }] }),
      });
      expect(foreignOriginRes.status).toBe(403);

      // Cross-site fetch metadata on GET must also be blocked (protects private books/export)
      const crossSiteGet = await fetch(`${env.baseUrl}/api/books`, {
        headers: { 'sec-fetch-site': 'cross-site' },
      });
      expect(crossSiteGet.status).toBe(403);
    } finally {
      await env.close();
    }
  });

  it('handles concurrent follow-up asks without overwriting each other and exports clean Markdown', async () => {
    let callCount = 0;
    const requestedUrls: string[] = [];
    const env = await startTestServer(async (input) => {
      requestedUrls.push(String(input));
      callCount += 1;
      if (callCount === 1) {
        return createSseResponse(['本章讲解 ', '[[香农熵]] 的直觉，以及代码 `[[keep_me]]`。']);
      }
      const id = callCount;
      return createSseResponse([`分支回复 #${id}：`, '清晰解答并补充 [[信息量]]。'], { delayMs: 25 });
    });

    try {
      // 1. Create a book with background & goal propagated
      const createRes = await fetch(`${env.baseUrl}/api/books`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({
          title: '信息论入门',
          background: '熟悉高中数学与基础概率',
          goal: '直观理解熵与交叉熵',
          overview: '从概率直觉走进香农信息论',
          chapters: [
            { title: '香农熵与信息量', summary: '理解不确定性的量化', keyConcepts: ['香农熵', '自信息'] },
            { title: '相对熵与交叉熵', summary: '度量分布差异', keyConcepts: ['KL 散度'] },
          ],
        }),
      });
      expect(createRes.status).toBe(201);
      const { book } = (await createRes.json()) as { book: Book };
      expect(book.background).toBe('熟悉高中数学与基础概率');
      const chapterId = book.chapters[0]!.id;

      // 2. Generate chapter lecture via SSE
      const lecRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chapterId}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({}),
      });
      expect(lecRes.status).toBe(200);
      const lecEvents = parseSseText(await lecRes.text());
      const doneEvent = lecEvents.find((e) => e.type === 'done');
      expect(doneEvent?.type).toBe('done');
      const rootNodeId = doneEvent!.nodeId;

      // 3. Fire TWO concurrent follow-up asks against the same root node
      const [resA, resB] = await Promise.all([
        fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chapterId}/nodes/${rootNodeId}/ask`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({
            question: '为什么熵公式里要用对数？',
            anchor: { quote: '香农熵', prefix: '本章讲解 ', suffix: ' 的直觉', termClick: true },
          }),
        }),
        fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chapterId}/nodes/${rootNodeId}/ask`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({
            question: '请举一个抛硬币的具体例子',
            anchor: { quote: '直觉', prefix: '香农熵的', suffix: '' },
          }),
        }),
      ]);
      expect(resA.status).toBe(200);
      expect(resB.status).toBe(200);
      const [eventsA, eventsB] = await Promise.all([resA.text().then(parseSseText), resB.text().then(parseSseText)]);
      expect(eventsA.some((e) => e.type === 'done')).toBe(true);
      expect(eventsB.some((e) => e.type === 'done')).toBe(true);

      // 4. Reload from disk and verify BOTH branches survived intact
      const reloaded = await env.bookStore.getBook(book.id);
      const root = reloaded!.chapters[0]!.nodes[rootNodeId]!;
      expect(root.childrenIds).toHaveLength(2);
      expect(Object.keys(reloaded!.chapters[0]!.nodes)).toHaveLength(3);

      // Verify bookshelf counts accurately reflect generated chapters (1/2) and total nodes (3)
      const listRes = await fetch(`${env.baseUrl}/api/books`);
      const { books } = (await listRes.json()) as { books: Array<{ generatedChapterCount: number; chapterCount: number; totalNodes: number }> };
      expect(books[0]!.generatedChapterCount).toBe(1);
      expect(books[0]!.chapterCount).toBe(2);
      expect(books[0]!.totalNodes).toBe(3);

      // Verify Markdown export strips [[term]] outside code while preserving inline code
      const md = exportBookMarkdown(reloaded!);
      expect(md).toContain('香农熵 的直觉');
      expect(md).not.toContain('[[香农熵]]');
      expect(md).toContain('`[[keep_me]]`');

      // Verify every outbound LLM call went strictly to the bound mock-llm.local endpoint
      expect(requestedUrls.every((u) => u === 'https://mock-llm.local/v1/chat/completions')).toBe(true);
    } finally {
      await env.close();
    }
  });

  it('preserves partial text on dropped stream, recovers streaming nodes after restart, supports in-place retry, and blocks stale writes after delete', async () => {
    let mode: 'drop' | 'ok' | 'slow' = 'drop';
    let releaseSlow!: () => void;

    const env = await startTestServer(async (_input, init) => {
      if (mode === 'drop') {
        return createSseResponse(['前半段已经生成的解释'], { dropBeforeDone: true });
      }
      if (mode === 'slow') {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '慢速首段' }, finish_reason: null }] })}\n\n`),
            );
            await new Promise<void>((resolve) => {
              releaseSlow = resolve;
              init?.signal?.addEventListener('abort', () => resolve(), { once: true });
            });
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return createSseResponse(['重试后完整生成的讲解。']);
    });

    try {
      const book = await env.bookStore.createBook({
        title: '操作系统精要',
        overview: '并发与虚拟内存',
        chapters: [{ title: '虚拟内存', summary: '页表与缺页异常', keyConcepts: ['页表'] }],
      });
      const chapterId = book.chapters[0]!.id;

      // 1. Dropped stream must fail, preserve partial text, and mark chapter & root node as error
      const dropRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chapterId}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({}),
      });
      const dropEvents = parseSseText(await dropRes.text());
      const errEvent = dropEvents.find((e) => e.type === 'error');
      expect(errEvent?.type).toBe('error');
      const rootNodeId = errEvent!.nodeId!;

      const afterDrop = await env.bookStore.getBook(book.id);
      expect(afterDrop!.chapters[0]!.status).toBe('error');
      expect(afterDrop!.chapters[0]!.nodes[rootNodeId]!.status).toBe('error');
      expect(afterDrop!.chapters[0]!.nodes[rootNodeId]!.content).toBe('前半段已经生成的解释');

      // 2. Retry IN PLACE succeeds on the exact same nodeId
      mode = 'ok';
      const retryRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chapterId}/nodes/${rootNodeId}/retry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({}),
      });
      const retryEvents = parseSseText(await retryRes.text());
      expect(retryEvents.some((e) => e.type === 'done' && e.nodeId === rootNodeId)).toBe(true);
      const afterRetry = await env.bookStore.getBook(book.id);
      expect(afterRetry!.chapters[0]!.status).toBe('ready');
      expect(afterRetry!.chapters[0]!.nodes[rootNodeId]!.content).toBe('重试后完整生成的讲解。');

      // 3. Delete a branch WHILE it is streaming -> node stays deleted (no resurrection!)
      mode = 'slow';
      const askPromise = fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chapterId}/nodes/${rootNodeId}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ question: '多级页表怎么省内存？' }),
      });

      // Wait briefly until the new node appears on disk in streaming state
      let slowNodeId: string | undefined;
      for (let i = 0; i < 30; i++) {
        const snapshot = await env.bookStore.getBook(book.id);
        const childId = snapshot!.chapters[0]!.nodes[rootNodeId]!.childrenIds[0];
        if (childId) {
          slowNodeId = childId;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(slowNodeId).toBeTruthy();

      const pending = (await env.bookStore.getBook(book.id))!.chapters[0]!;
      const delRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chapterId}/nodes/${slowNodeId}`, {
        method: 'DELETE',
        headers: { origin: env.baseUrl, 'content-type': 'application/json' },
        body: JSON.stringify({ confirmed: true, version: await deletionVersion(deletionScope(pending, slowNodeId).snapshot) }),
      });
      expect(delRes.status).toBe(200);
      releaseSlow?.();
      await askPromise.then((r) => r.text()).catch(() => undefined);

      const afterDelete = await env.bookStore.getBook(book.id);
      expect(afterDelete!.chapters[0]!.nodes[slowNodeId!]).toBeUndefined();
      expect(afterDelete!.chapters[0]!.nodes[rootNodeId]!.childrenIds).toEqual([]);

      // 4. Simulate unclean crash leaving a streaming node in SQLite; fresh BookStore must recover it to 'error' preserving text
      const rawDb = new DatabaseSync(env.bookStore.dbPath);
      try {
        rawDb.prepare(`UPDATE chapters SET status = 'generating' WHERE book_id = ? AND id = ?`).run(book.id, chapterId);
        rawDb
          .prepare(`UPDATE nodes SET status = 'streaming', content = '崩溃前写入的一半正文', generation_token = 'tok_crash' WHERE book_id = ? AND chapter_id = ? AND id = ?`)
          .run(book.id, chapterId, rootNodeId);
      } finally {
        rawDb.close();
      }

      const freshStore = new BookStore(env.dataDir);
      try {
        const recovered = await freshStore.getBook(book.id);
        expect(recovered!.chapters[0]!.status).toBe('error');
        expect(recovered!.chapters[0]!.nodes[rootNodeId]!.status).toBe('error');
        expect(recovered!.chapters[0]!.nodes[rootNodeId]!.content).toBe('崩溃前写入的一半正文');
      } finally {
        freshStore.close();
      }
    } finally {
      await env.close();
    }
  });

  it('从发现、生成目录到章节完成事件和重新读取使用同一份参照、资料及核实后的正文', async () => {
    const anchor = { name: 'Open Course', kind: 'course', role: '概念顺序', confidence: 'high' } as const;
    const suggested = { ...anchor, name: '模型建议' };
    const content = '<!-- page:2 -->\n课程讲义里的真实摘录。';
    const candidate = { id: 'auto_test', title: '课程讲义', url: 'https://ocw.mit.edu/course', domain: 'ocw.mit.edu',
      provenance: 'auto-primary' as const, authorityLabel: '名校公开课', excerpt: content, charCount: content.length, content, recommended: true };
    let calls = 0;
    let discovered = false;
    const prompts: string[] = [];
    const env = await startTestServer(async (_input, init) => {
      prompts.push(String(init?.body));
      calls++;
      return createSseResponse([calls === 2 || calls === 4 ? '真实 [S1:p2]，虚构 [S9:p42]。代码 `arr[S1]`。'
        : JSON.stringify({ referenceAnchors: [suggested], overview: '课程简介', chapters: [{ title: '基础' }] })]);
    }, async ({ title, preferredReference, signal, aiProvider }) => {
      discovered = title === '专题' && preferredReference === anchor.name && !!aiProvider && signal instanceof AbortSignal && !signal.aborted;
      return { referenceAnchors: [anchor], candidates: [candidate] };
    });
    const post = (path: string, data: unknown) => fetch(env.baseUrl + path, { method: 'POST',
      headers: { 'content-type': 'application/json', origin: env.baseUrl }, body: JSON.stringify(data) });
    try {
      const request = { title: '专题', preferredReference: anchor.name, learningMode: 'fast' };
      expect((await post('/api/books/discover-sources', { title: ' ' })).status).toBe(400);
      const discovery = await post('/api/books/discover-sources', request);
      expect(discovery.status).toBe(200);
      const selection = await discovery.json() as { referenceAnchors: typeof anchor[]; candidates: typeof candidate[] };
      expect(discovered).toBe(true);
      expect(selection.candidates).toEqual([candidate]);
      const sources = selection.candidates.map((source) => ({ title: source.title, kind: 'url', origin: source.url, content: source.content,
        provenance: source.provenance, meta: { authorityLabel: source.authorityLabel } }));
      const creation = { ...request, referenceAnchors: selection.referenceAnchors, sources };
      const manual = await post('/api/books', { ...creation, chapters: [{ title: '手动章节' }] });
      expect(manual.status).toBe(201);
      async function verifySources(book: Book) {
        expect(book.sources).toHaveLength(1);
        expect(book.sources![0]).not.toHaveProperty('content');
        const detail = await fetch(env.baseUrl + '/api/books/' + book.id + '/sources/' + book.sources![0]!.id);
        expect((await detail.json()).source).toMatchObject(sources[0]!);
      }
      const manualBook = (await manual.json()).book;
      expect(manualBook.referenceAnchors).toEqual([anchor]);
      await verifySources(manualBook);
      for (const mounted of [true, false]) {
        const res = await post('/api/books/generate-outline', mounted ? creation : request);
        expect(res.status).toBe(201);
        const { book } = await res.json() as { book: Book };
        expect(book.referenceAnchors).toEqual([mounted ? anchor : suggested]);
        if (mounted) await verifySources(book);
        const chapter = book.chapters[0]!;
        const gen = await post(`/api/books/${book.id}/chapters/${chapter.id}/generate`, {});
        const done = parseSseText(await gen.text()).find((event) => event.type === 'done');
        expect(done?.node.content).toBe(mounted ? '真实 [S1:p2]，虚构。代码 `arr[S1]`。' : '真实，虚构。代码 `arr[S1]`。');
        expect(done?.node.citations?.map((c) => c.tag)).toEqual(mounted ? ['S1:p2'] : []);
        const read = await fetch(env.baseUrl + '/api/books/' + book.id);
        const saved = (await read.json()).book as Book;
        expect(saved.chapters[0]!.nodes[done!.nodeId]).toEqual(done!.node);
      }
      expect(prompts[0]).toContain('名校公开课');
      expect(prompts[0]).toContain('读者希望优先参照');
      expect(prompts[1]).toContain('课程编排');
    } finally {
      await env.close();
    }
  });

  it('复习建书不固定章数，改为明确要求展开推导时仍可分段讲授、绑定资料和快捷加章', async () => {
    const calls: string[] = [];
    const parts = Array.from({ length: 6 }, (_, i) => ({ title: '小节' + i, goal: '理解公式' }));
    const env = await startTestServer(async (_url, init) => {
      const bodyStr = String(init?.body);
      calls.push(bodyStr);
      if (calls.length === 1) {
        return createSseResponse([JSON.stringify({ chapters: [{ title: '动力学', sourceRefs: ['S2', 'S2', 'S99', 0] }] })]);
      }
      if (bodyStr.includes('读者希望继续延伸的方向与需求')) {
        return createSseResponse([
          JSON.stringify({
            title: '斜压不稳定与考前计算题',
            summary: '围绕读者指定的斜压不稳定方向推导判据并配课件原例题。',
            keyConcepts: ['斜压不稳定', '热成风', '位涡'],
            sourceRefs: ['S2'],
          }),
        ]);
      }
      return createSseResponse(['<<<OUTLINE_JSON>>>\n' + JSON.stringify({ parts }) + '\n<<<PART_1>>>\n推导结论 [S2:p1]。']);
    });
    const jsonRequest = (path: string, data: unknown, method = 'POST') => fetch(env.baseUrl + path, {
      method, headers: { 'content-type': 'application/json', origin: env.baseUrl }, body: JSON.stringify(data),
    });
    try {
      const headers = { origin: env.baseUrl, 'content-type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'x-file-name': encodeURIComponent('课堂讲义.pptx') };
      const bytes = new Uint8Array(zipFiles(pptxFixtureFiles()));
      const extraction = await fetch(env.baseUrl + '/api/sources/extract-pptx-raw', { method: 'POST', headers, body: bytes });
      expect(extraction.status).toBe(200);
      const source = await extraction.json();
      expect(source).toMatchObject({ title: '课堂讲义', charCount: source.content.length, meta: { docFormat: 'pptx', hasExercises: true, slideCount: 2 } });
      const text = '动力学定律、例题推导和边界条件。'.repeat(36);
      const bound = '<!-- page:1 -->\n' + Array(29).fill(text).join('\n\n');
      const creation = await jsonRequest('/api/books/generate-outline', { title: '期末复习', learningMode: 'review',
        focusDirective: '仅讲有量纲的公式', sources: [
          { title: '无关资料', kind: 'text', content: '动力学 未绑定资料的特有正文' },
          { ...source, title: '动力学课件', kind: 'file', content: bound },
        ] });
      expect(creation.status).toBe(201);
      const book = (await creation.json()).book as Book;
      const chapter = book.chapters[0]!;
      const id = book.sources![1]!.id;
      expect(chapter.sourceRefs).toEqual([id]);
      const { skeletonSummary, ...visibleMeta } = source.meta;
      expect(book.sources![1]!.meta).toEqual({...visibleMeta,contentHash:sourceContentHash(bound)});
      expect(book.sources![1]).not.toHaveProperty('content');
      expect((await env.bookStore.getBookSource(book.id, id))?.meta?.skeletonSummary).toBe(skeletonSummary);
      expect(calls[0]).not.toContain('3 到 12 章');
      expect(calls[0]).toContain('同一解法');
      expect(chapter.outline?.review?.methods).toHaveLength(1);
      expect(calls[0]).toContain('仅讲有量纲的公式');
      expect(calls[0]).toContain('样卷');
      const path = '/api/books/' + book.id;
      const hits = await env.bookStore.searchSourceChunks(book.id, '动力学', 20, [id]);
      expect(new Set(hits.map(h => h.sourceId))).toEqual(new Set([id]));
      const patch = await jsonRequest(path + '/focus-directive', { focusDirective: '沿课件展开推导' }, 'PATCH');
      expect(patch.status).toBe(200);
      expect((await patch.json()).book.focusDirective).toBe('沿课件展开推导');
      expect((await jsonRequest(path + '/focus-directive', { focusDirective: '长'.repeat(601) }, 'PATCH')).status).toBe(400);
      const lecture = await jsonRequest(path + '/chapters/' + chapter.id + '/generate', {});
      const events = parseSseText(await lecture.text());
      expect(events.find(e => e.type === 'outline')?.outline.parts).toHaveLength(6);
      const done = events.find(e => e.type === 'done');
      expect(done?.node.citations?.[0]?.sourceId).toBe(id);
      expect(calls[1]).toContain('背景补充（非材料内容）');
      expect(calls[1]).toContain('沿课件展开推导');
      expect(calls[1]).toContain('完整解题步骤');
      expect(calls[1]).not.toContain('未绑定资料的特有正文');
      expect(calls[1]!.split(text).length - 1).toBe(29);
      // A retry before a syllabus was captured must use the same segmented protocol.
      await env.bookStore.mutateBook(book.id, current => {
        delete current.chapters[0]!.outline;
        delete current.chapters[0]!.nodes[done!.nodeId]!.outlinePartId;
      });
      const retry = await jsonRequest(path + '/chapters/' + chapter.id + '/nodes/' + done!.nodeId + '/retry', {});
      const retried = parseSseText(await retry.text());
      expect(retried.find(e => e.type === 'outline')?.outline.parts).toHaveLength(6);
      const retryDone = retried.find(e => e.type === 'done');
      const created = await jsonRequest(path + '/chapters', { direction: '继续往斜压不稳定方向讲，并配期末计算题' });
      expect(created.status).toBe(201);
      const appended = await created.json();
      expect(appended.chapter).toMatchObject({
        index: 2,
        title: '斜压不稳定与考前计算题',
        status: 'pending',
        sourceRefs: [id],
        nodes: {},
      });
      expect(calls.at(-1)).toContain('继续往斜压不稳定方向讲，并配期末计算题');
      expect(calls.at(-1)).toContain('沿课件展开推导');
      expect(appended.book.chapters[0].nodes[done!.nodeId]).toEqual(retryDone!.node);
      const uploaded = await fetch(env.baseUrl + path + '/sources/upload-pptx', { method: 'POST', headers, body: bytes });
      expect(uploaded.status).toBe(201);
      const delta = await uploaded.json();
      expect(delta).not.toHaveProperty('book');
      expect(delta.source).not.toHaveProperty('content');
      const single = await fetch(env.baseUrl + path + '/sources/' + delta.source.id);
      expect((await single.json()).source).toMatchObject({ content: source.content, meta: source.meta });
      expect((await env.bookStore.listBooks())[0]).toMatchObject({ focusDirective: '沿课件展开推导', learningMode: 'review' });
      const saved = await env.bookStore.getBook(book.id);
      expect(saved?.chapters[0]?.sourceRefs).toEqual([id]);
    } finally { await env.close(); }
  });

  it('JSON 备份恢复保留原资料编号、元数据和定向，材料不足时按全书编号补充', async () => {
    const dir = await makeTempDir('study-book-review-');
    const store = new BookStore(dir);
    let restored: BookStore | undefined;
    try {
      const book = await store.createBook({
        title: '复习', overview: '', focusDirective: '保留推导', learningMode: 'review',
        sources: [{ title: '补充', kind: 'text', content: '其他材料的推导。' },
          { id: 'src_lecture', title: '习题', kind: 'text', content: '<!-- page:3 -->\n例题 1\n<!-- ref-section:start -->\nrefonlytoken\n<!-- ref-section:end -->' }],
        chapters: [{ title: '公式', summary: '', keyConcepts: [], sourceRefs: ['S2', 'src_lecture', 'bad'] }],
      });
      expect(book.chapters[0]!.sourceRefs).toEqual(['src_lecture']);
      expect(book.sources![1]!.meta?.hasExercises).toBe(true);
      expect(await store.searchSourceChunks(book.id, 'refonlytoken')).toEqual([]);
      const context = await groundChapterSources(book.sources!, '推导', 18000, ['src_lecture'],
        (query, ids) => store.searchSourceChunks(book.id, query, 20, ids));
      expect(context.citations.map(c => [c.sourceIndex, c.sourceId])).toEqual([[2, 'src_lecture'], [1, book.sources![0]!.id]]);
      expect(context.promptText).not.toContain('refonlytoken');
      const backupDir = await makeTempDir('study-book-review-restore-');
      await mkdir(join(backupDir, 'books'));
      await writeFile(join(backupDir, 'books', book.id + '.json'), exportBookJson(book));
      restored = new BookStore(backupDir);
      expect(await restored.getBook(book.id)).toEqual(book);
      const chapter = book.chapters[0]!;
      const common = { book, chapter, question: '如何推导？', parentNodeId: 'example' };
      const outline = { createdAt: book.createdAt, parts: [{ id: 'p', index: 1, title: '推导', goal: '推导公式' }] };
      const plannerPrompts = [
        buildOutlinePrompt(book), buildAdaptOutlinePrompt({ book }), buildChapterPlanPrompt(book, chapter),
      ];
      for (const prompt of plannerPrompts) {
        for (const word of ['保留推导', '最高优先级人为定向约束']) {
          expect(prompt.instructions).toContain(word);
        }
        expect(prompt.instructions).not.toContain('```quiz');
      }
      const prosePrompts = [
        buildChapterLecturePrompt(book, chapter), buildLegacyContinueMainlinePrompt({ ...common, existingTrail: [] }),
        buildChapterPartPrompt({ ...common, outline, partIndex: 0, priorPartNodes: [] }),
        buildTrunkContinuationPrompt(common),
      ];
      for (const prompt of [buildFollowupPrompt(common),buildFollowupPrompt({...common,branchStyle:'divergent'})]) {
        expect(prompt.instructions).toContain('最高优先级人为定向约束');
        expect(prompt.instructions).toContain('保留推导');
        expect(prompt.instructions).toContain('只解决这次追问');
        expect(prompt.instructions).not.toContain('互动卡使用 JSON');
      }
      for (const prompt of prosePrompts) {
        for (const word of ['保留推导', '最高优先级人为定向约束', '样卷', '完整解题步骤', '> **背景补充（非材料内容）**', '量纲', '横向对比']) {
          expect(prompt.instructions).toContain(word);
        }
      }
      expect(buildAdaptOutlinePrompt({ book }).messages[0]!.content).toContain('[S2] 习题');
      for (const learningMode of ['deep', 'fast'] as const) {
        expect(buildOutlinePrompt({ ...book, learningMode }).instructions).toContain('保留推导');
      }
      // Regression: appendChapter enforces MAX_CHAPTERS_PER_BOOK (30) matching outline editor cap
      for (let i = book.chapters.length; i < 30; i += 1) {
        await store.appendChapter(book.id, { title: `补充章 ${i + 1}`, summary: '', keyConcepts: [] });
      }
      await expect(store.appendChapter(book.id, { title: '超限章', summary: '', keyConcepts: [] })).rejects.toThrow('最多支持 30 个章节');
      // Regression: adaptOutlineNonDestructive rejects raw positional S# (must be resolved to stable IDs before save)
      const adaptedBook = await store.adaptOutlineNonDestructive(book.id, {
        updates: [{ id: book.chapters[0]!.id, sourceRefs: ['S1', 'src_lecture'] }],
      });
      expect(adaptedBook.chapters[0]!.sourceRefs).toEqual(['src_lecture']);
    } finally { restored?.close(); store.close(); }
  });

  it('关闭发现请求会取消正在进行的后台检索', async () => {
    const started = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const env = await startTestServer(async () => createSseResponse([]), async ({ signal }) => {
      signal!.addEventListener('abort', () => cancelled.resolve(), { once: true });
      started.resolve();
      await cancelled.promise;
      return { candidates: [], referenceAnchors: [] };
    });
    const controller = new AbortController();
    try {
      const request = fetch(env.baseUrl + '/api/books/discover-sources', { method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl }, signal: controller.signal,
        body: JSON.stringify({ title: '测试' }),
      });
      await started.promise;
      controller.abort();
      await expect(request).rejects.toMatchObject({ name: 'AbortError' });
      await cancelled.promise;
    } finally {
      controller.abort();
      await env.close();
    }
  });

  it('迁移旧库后默认归为用户资料，重开数据库保留参照与来源，独立执行两种配额', async () => {
    const dir = await makeTempDir('study-book-provenance-');
    const input = { title: '课程', overview: '', chapters: [{ title: '基础', summary: '', keyConcepts: [] }] };
    const source = { title: '相同标题', content: 'Grounding exercises', kind: 'text' as const };
    const anchor = { name: '公开课程', kind: 'course', role: '学习路线', confidence: 'high' } as const;
    let store = new BookStore(dir);
    try {
      const legacy = await store.createBook({ ...input, sources: [source] });
      store.close();
      const db = new DatabaseSync(join(dir, 'study-book.db'));
      try {
        db.exec("ALTER TABLE books DROP COLUMN focus_directive; ALTER TABLE chapters DROP COLUMN source_refs_json; ALTER TABLE sources DROP COLUMN provenance; ALTER TABLE books DROP COLUMN reference_anchors_json; UPDATE schema_meta SET value='3' WHERE key='schema_version'");
      } finally { db.close(); }
      store = new BookStore(dir);
      expect((await store.getBook(legacy.id))?.sources?.[0]?.provenance).toBe('user');
      const migrated = new DatabaseSync(store.dbPath);
      try {
        expect(migrated.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value).toBe('13');
      } finally { migrated.close(); }

      const automatic = { ...source, provenance: 'auto-primary' as const, meta: { authorityLabel: '官方文档' } };
      const secondary = { ...source, provenance: 'auto-secondary' as const, meta: { authorityLabel: '百科参考' } };
      const book = await store.createBook({ ...input, referenceAnchors: [anchor], sources: [secondary, automatic, source] });
      const hits = await store.searchSourceChunks(book.id, 'grounding');
      expect(hits.map((h) => h.provenance)).toEqual(['user', 'auto-primary', 'auto-secondary']);
      expect(hits[1]?.authorityLabel).toBe('官方文档');
      expect(hits[0]!.score).toBeLessThan(hits[1]!.score);
      expect(hits[1]!.score).toBeLessThan(hits[2]!.score);

      await expect(store.createBook({ ...input, sources: Array(7).fill(automatic) })).rejects.toThrow('5');
      const limited = await store.createBook({ ...input, sources: [...Array(300).fill(source), ...Array(5).fill(automatic)] });
      await expect(store.addBookSource(limited.id, automatic)).rejects.toThrow('5');
      await expect(store.addBookSource(limited.id, source)).rejects.toThrow('300');
      await expect(store.createBook({ ...input, sources: Array(301).fill(source) })).rejects.toThrow('300');
      expect(limited.sources?.map((s) => s.provenance)).toEqual([...Array(300).fill('user'), ...Array(5).fill('auto-primary')]);
      store.close();
      store = new BookStore(dir);
      expect((await store.getBook(limited.id))?.sources).toHaveLength(305);
      const saved = await store.getBook(book.id);
      expect(saved?.referenceAnchors).toEqual([anchor]);
      expect(saved?.sources).toEqual(book.sources);
      const markdown = exportBookMarkdown(saved!);
      expect(markdown).toContain('## 参照体系');
      expect(markdown).toContain('未挂载对应原件时不虚构页码与逐字引文');
      expect(markdown).toContain('[自动核实·官方文档]');
    } finally {
      store.close();
    }
  });

  it('does not prematurely abort delayed POST /api/books/generate-outline after request body completes', async () => {
    const outlineJson = JSON.stringify({
      overview: '系统掌握 GDScript 语法与 Godot 节点协作。',
      chapters: [
        { title: '变量、类型与信号', summary: '理解 GDScript 类型系统与信号机制', keyConcepts: ['静态类型', '信号'] },
        { title: '节点生命周期与场景树', summary: '掌握 _ready 与 _process', keyConcepts: ['场景树'] },
      ],
    });
    const env = await startTestServer(async (_input, init) => {
      // Simulate real network latency after request body EOF (Node 24 req close regression)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 150);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      });
      return createSseResponse([outlineJson]);
    });

    try {
      const res = await fetch(`${env.baseUrl}/api/books/generate-outline`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ title: 'GDScript 学习' }),
      });
      expect(res.status).toBe(201);
      const json = (await res.json()) as { book: Book };
      expect(json.book.title).toBe('GDScript 学习');
      expect(json.book.chapters).toHaveLength(2);
    } finally {
      await env.close();
    }
  });

  it('derives crisp short mind-map titles for preset follow-up questions', () => {
    const anchor = { quote: '循环遍历', prefix: '', suffix: '', termClick: true };
    expect(deriveNodeTitle('请用生活里的直觉通俗解释一下这个概念', anchor)).toBe('循环遍历 · 通俗直觉');
    expect(deriveNodeTitle('请举一个具体的例子帮助我理解', anchor)).toBe('循环遍历 · 具体实例');
    expect(deriveNodeTitle('请深挖这背后的底层原因和推导逻辑', anchor)).toBe('循环遍历 · 底层原理');
  });

  it('persists explicit trunk continuations and leaf concept branches distinctly', async () => {
    const env = await startTestServer(async () => createSseResponse(['测试回答内容。']));
    try {
      const book = await env.bookStore.createBook({
        title: '树结构测试',
        overview: '验证主干与叶角色',
        chapters: [{ title: '第一章', summary: '简介', keyConcepts: [] }],
      });
      const chapterId = book.chapters[0]!.id;
      const genRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chapterId}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({}),
      });
      const rootId = parseSseText(await genRes.text()).find((e) => e.type === 'done')!.nodeId;

      // Trunk continuation
      const trunkRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chapterId}/nodes/${rootId}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ question: '请接着讲下一段实战例子', role: 'trunk' }),
      });
      const trunkId = parseSseText(await trunkRes.text()).find((e) => e.type === 'done')!.nodeId;

      // Leaf concept drill-down attached to trunk 2
      const leafRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chapterId}/nodes/${trunkId}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({
          question: '请解释一下这个术语',
          role: 'leaf',
          anchor: { quote: '测试', prefix: '', suffix: '回答', termClick: true },
        }),
      });
      const leafId = parseSseText(await leafRes.text()).find((e) => e.type === 'done')!.nodeId;

      const latest = await env.bookStore.getBook(book.id);
      expect(latest!.chapters[0]!.nodes[trunkId]!.kind).toBe('trunk');
      expect(latest!.chapters[0]!.nodes[leafId]!.kind).toBe('leaf');
      const md = exportBookMarkdown(latest!);
      expect(md).toContain('02 · 请接着讲下一段实战例子');
      expect(md).toContain('子对话深挖：');
    } finally {
      await env.close();
    }
  });

  it('manages book reference sources, blocks loopback/private SSRF URLs, and injects relevant excerpts into prompts', async () => {
    const capturedPrompts: string[] = [];
    const env = await startTestServer(async (_input, init) => {
      capturedPrompts.push(String(init?.body ?? ''));
      return createSseResponse(['按照 Godot 4.3 规范，用 `signal.emit()` 发出信号。']);
    });

    try {
      const book = await env.bookStore.createBook({
        title: 'Godot 4.3 实战',
        overview: '验证参考资料挂载与注入',
        chapters: [{ title: '信号系统', summary: '使用 emit 和 connect', keyConcepts: ['signal', 'Callable'] }],
      });

      // 1. Add text source
      const addRes = await fetch(`${env.baseUrl}/api/books/${book.id}/sources`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({
          kind: 'text',
          title: 'Godot 4.3 信号官方文档',
          content: 'Godot 4 彻底改用 my_signal.emit(val) 和 my_signal.connect(callable)，废弃了旧版 emit_signal 写法。',
        }),
      });
      expect(addRes.status).toBe(201);
      const added = (await addRes.json()) as { book: Book; source: { id: string; title: string } };
      expect(added).not.toHaveProperty('book');
      expect(added.source).not.toHaveProperty('content');
      expect((await env.bookStore.getBook(book.id))?.sources).toHaveLength(1);

      // 2. Reject loopback & private network URLs (SSRF guard)
      for (const badUrl of ['http://127.0.0.1:4310/api/settings', 'http://localhost:8080/secret', 'http://192.168.1.1/admin']) {
        const blockedRes = await fetch(`${env.baseUrl}/api/books/${book.id}/sources`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({ kind: 'url', url: badUrl }),
        });
        expect(blockedRes.status).toBe(400);
      }

      // 3. Generate chapter lecture and confirm attached source was injected into LLM request payload
      const chId = book.chapters[0]!.id;
      const genRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({}),
      });
      expect(genRes.status).toBe(200);
      await genRes.text();
      expect(capturedPrompts[0]).toContain('Godot 4.3 信号官方文档');
      expect(capturedPrompts[0]).toContain('my_signal.emit(val)');

      // 4. Delete source cleanly
      const delRes = await fetch(`${env.baseUrl}/api/books/${book.id}/sources/${added.source.id}`, {
        method: 'DELETE',
        headers: { origin: env.baseUrl },
      });
      expect(delRes.status).toBe(200);
      const afterDel = await env.bookStore.getBook(book.id);
      expect(afterDel!.sources).toHaveLength(0);
    } finally {
      await env.close();
    }
  });

  it('supports leaf mastery toggle, Feynman self-check pass/fail loop, mastered-concept propagation, and Markdown export', async () => {
    let callIdx = 0;
    const capturedBodies: string[] = [];
    const env = await startTestServer(async (_input, init) => {
      capturedBodies.push(String(init?.body ?? ''));
      callIdx += 1;
      if (callIdx === 1) return createSseResponse(['主讲：介绍 [[信号]] 与 [[Callable]]。']);
      if (callIdx === 2) return createSseResponse(['信号像咖啡店叫号器，发出事件不依赖接收者。']);
      if (callIdx === 3) {
        return createSseResponse([JSON.stringify({ passed: false, feedback: '你只说了信号是通信方式，漏掉了发布者无需认识接收者的解耦机制。' })]);
      }
      if (callIdx === 4) {
        return createSseResponse([JSON.stringify({ passed: true, feedback: '抓得非常准，发布订阅解耦和回调触发的核心机制都讲清楚了。' })]);
      }
      return createSseResponse(['继续深入讲解 Callable.bind 的参数顺序。']);
    });

    try {
      const book = await env.bookStore.createBook({
        title: '费曼闭环验证',
        overview: '测试概念掌握度与复述检验',
        sources: [{ title: '官方速查', kind: 'text', content: 'Signal 使用 emit() 广播，connect() 订阅。' }],
        chapters: [{ title: '解耦通信', summary: '信号与回调', keyConcepts: ['信号'] }],
      });
      const chId = book.chapters[0]!.id;

      // 1. Lecture + 1 Leaf
      const genText = await (await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({}),
      })).text();
      const rootId = parseSseText(genText).find((e) => e.type === 'done')!.nodeId;

      const askText = await (await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${rootId}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({
          question: '通俗解释一下信号',
          role: 'leaf',
          anchor: { quote: '信号', prefix: '介绍 ', suffix: ' 与', termClick: true },
        }),
      })).text();
      const leafId = parseSseText(askText).find((e) => e.type === 'done')!.nodeId;

      // 2. Manual mastery toggle
      const patchRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${leafId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ mastery: 'mastered' }),
      });
      expect(patchRes.status).toBe(200);
      expect(((await patchRes.json()) as { node: { mastery: string } }).node.mastery).toBe('mastered');

      await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${leafId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ mastery: 'digesting' }),
      });

      // 3. Feynman fail keeps digesting
      const failRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${leafId}/feynman`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ explanation: '信号就是节点之间传消息的东西' }),
      });
      expect(failRes.status).toBe(200);
      const failJson = (await failRes.json()) as { node: { mastery: string }; feynman: { passed: boolean; feedback: string } };
      expect(failJson.feynman.passed).toBe(false);
      expect(failJson.node.mastery).toBe('digesting');

      // 4. Feynman pass auto-upgrades to mastered
      const passRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${leafId}/feynman`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ explanation: '信号让发送方只管广播事件，不用知道谁在监听，接收方自己用 connect 绑定回调，实现解耦。' }),
      });
      expect(passRes.status).toBe(200);
      const passJson = (await passRes.json()) as { node: { mastery: string }; feynman: { passed: boolean } };
      expect(passJson.feynman.passed).toBe(true);
      expect(passJson.node.mastery).toBe('mastered');

      // 5. Next trunk continuation automatically receives mastered concept "信号" in prompt
      const nextTrunkRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${rootId}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ question: '接着讲 Callable.bind', role: 'trunk' }),
      });
      await nextTrunkRes.text();
      expect(capturedBodies[4]).toContain('读者已掌握的概念');
      expect(capturedBodies[4]).toContain('信号');

      // 6. Bookshelf summary & Markdown export reflect sources + mastery + Feynman check
      const listJson = (await (await fetch(`${env.baseUrl}/api/books`)).json()) as {
        books: Array<{ sourceCount: number; masteredLeafCount: number; totalLeafCount: number }>;
      };
      expect(listJson.books[0]!.sourceCount).toBe(1);
      expect(listJson.books[0]!.masteredLeafCount).toBe(1);
      expect(listJson.books[0]!.totalLeafCount).toBe(1);

      const finalBook = await env.bookStore.getBook(book.id);
      const md = exportBookMarkdown(finalBook!);
      expect(md).toContain('## 参考资料');
      expect(md).toContain('[已掌握]');
      expect(md).toContain('我的复述');
      expect(md).toContain('AI 点评');
    } finally {
      await env.close();
    }
  });

  it('extracts clean text/code from HTML and ranks relevant source chunks under tight budgets', () => {
    const html = `
      <html><head><title>Godot Signals</title><style>.a{color:red}</style></head>
      <body><nav>Home Docs</nav><main><h1>Using Signals</h1><p>Call <code>collected.emit(10)</code> safely.</p>
      <pre>func _ready():\n    pass</pre></main><script>alert(1)</script></body></html>
    `;
    const parsed = extractTextFromHtml(html);
    expect(parsed.title).toBe('Godot Signals');
    expect(parsed.content).toContain('# Using Signals');
    expect(parsed.content).toContain('`collected.emit(10)`');
    expect(parsed.content).not.toContain('alert(1)');
    expect(parsed.content).not.toContain('Home Docs');

    const longDoc = [
      '第一章：基础变量和算术运算。'.repeat(40),
      '第二章：Tween 补间动画与插值曲线设置。'.repeat(40),
      '第三章：Callable.bind() 可以在连接信号时预绑定额外参数，顺序是信号参数在前。'.repeat(20),
    ].join('\n\n');
    const selected = selectRelevantSourceContext([{ title: '手册', content: longDoc }], 'Callable.bind 额外参数', 1200);
    expect(selected).toContain('Callable.bind()');
  });

  it('supports parallel trunk forks and light-context divergent leaves with full Markdown export', async () => {
    const capturedPayloads: string[] = [];
    let idx = 0;
    const env = await startTestServer(async (_input, init) => {
      capturedPayloads.push(String(init?.body ?? ''));
      idx += 1;
      if (idx === 1) return createSseResponse(['主讲独特暗号_CHAPTER_LECTURE_UNIQUE_BODY_999，讲解 [[信号]]。']);
      if (idx === 2) return createSseResponse(['分支 A 实战代码路径。']);
      if (idx === 3) return createSseResponse(['分支 B 底层机制路径。']);
      return createSseResponse(['跨界发散：对比前端 Vue EventBus 与浏览器 CustomEvent。']);
    });

    try {
      const book = await env.bookStore.createBook({
        title: '三态对话验证',
        overview: '验证分支、子对话与发散对话',
        chapters: [{ title: '信号模式', summary: '信号解耦', keyConcepts: ['信号'] }],
      });
      const chId = book.chapters[0]!.id;

      // 1. Root lecture
      const rootText = await (await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({}),
      })).text();
      const rootId = parseSseText(rootText).find((e) => e.type === 'done')!.nodeId;

      // 2. Two parallel trunk branches from root (Fork!)
      const branchAText = await (await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${rootId}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ question: '走实战代码路线', role: 'trunk' }),
      })).text();
      const branchAId = parseSseText(branchAText).find((e) => e.type === 'done')!.nodeId;

      const branchBText = await (await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${rootId}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ question: '走底层引擎路线', role: 'trunk' }),
      })).text();
      const branchBId = parseSseText(branchBText).find((e) => e.type === 'done')!.nodeId;

      // 3. Divergent leaf from root (must NOT dump the full ancestor lecture body!)
      const divergeText = await (await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${rootId}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({
          question: '这和前端 Vue 的事件总线是一回事吗？',
          role: 'leaf',
          branchStyle: 'divergent',
          anchor: { quote: '信号', prefix: '', suffix: '', termClick: true },
        }),
      })).text();
      const divergeId = parseSseText(divergeText).find((e) => e.type === 'done')!.nodeId;

      // Verify divergent prompt omitted the heavy chapter lecture body
      expect(capturedPayloads[3]).toContain('发散对话');
      expect(capturedPayloads[3]).toContain('信号');
      expect(capturedPayloads[3]).not.toContain('CHAPTER_LECTURE_UNIQUE_BODY_999');

      // Verify Branch B did NOT include Branch A's content
      expect(capturedPayloads[2]).not.toContain('分支 A 实战代码路径');

      // Verify persisted graph + full multi-branch Markdown export
      const latest = await env.bookStore.getBook(book.id);
      const root = latest!.chapters[0]!.nodes[rootId]!;
      expect(root.childrenIds).toEqual([branchAId, branchBId, divergeId]);
      expect(latest!.chapters[0]!.nodes[divergeId]!.branchStyle).toBe('divergent');

      const md = exportBookMarkdown(latest!);
      expect(md).toContain('### 02-A · 走实战代码路线');
      expect(md).toContain('### 02-B · 走底层引擎路线');
      expect(md).toContain('发散探索：');
    } finally {
      await env.close();
    }
  });

  it('exports mermaid diagrams verbatim while rendering quiz and reveal cards into clean Markdown', () => {
    const sampleBook: Book = {
      id: 'book_cards_export_test',
      title: '互动卡片导出验证',
      overview: '测试 Mermaid / Quiz / Reveal 的导出与提示词',
      createdAt: '2026-12-08T00:00:00.000Z',
      updatedAt: '2026-12-08T00:00:00.000Z',
      chapters: [
        {
          id: 'ch_1',
          index: 0,
          title: '信号与回调',
          summary: '解耦机制',
          keyConcepts: ['Signal'],
          status: 'ready',
          rootNodeId: 'n_root',
          nodes: {
            n_root: {
              id: 'n_root',
              parentId: null,
              kind: 'chapter',
              title: '信号与回调',
              status: 'done',
              childrenIds: [],
              createdAt: '2026-12-08T00:00:00.000Z',
              updatedAt: '2026-12-08T00:00:00.000Z',
              content: [
                '先看数据流向：',
                '',
                '```mermaid',
                'flowchart LR',
                '  A["金币 emit(10)"] --> B["Level 接收"]',
                '```',
                '',
                '再来一题随堂小测：',
                '',
                '```quiz',
                JSON.stringify({
                  question: 'Godot 4 中发出带参数信号的推荐写法是？',
                  options: ['emit_signal("hit", 10)', 'hit.emit(10)', 'call("hit", 10)'],
                  answer: 1,
                  hint: 'Godot 4 把信号当成一等对象',
                  explanation: 'Godot 4 直接调用信号对象的 .emit() 方法，编辑器还能做静态检查。',
                }),
                '```',
                '',
                '最后先想再看：',
                '',
                '```reveal',
                JSON.stringify({
                  title: '先想 10 秒',
                  prompt: '如果没人监听这个信号，调用 `hit.emit(10)` 会报错吗？',
                  answer: '不会报错，只会静默跳过，这正是发布订阅解耦的好处。',
                }),
                '```',
              ].join('\n'),
            },
          },
        },
      ],
    };

    const md = exportBookMarkdown(sampleBook);
    // Mermaid stays intact for Notion / Obsidian / Typora
    expect(md).toContain('```mermaid\nflowchart LR\n  A["金币 emit(10)"] --> B["Level 接收"]\n```');
    // Quiz turns into readable blockquote without raw JSON fence
    expect(md).not.toContain('```quiz');
    expect(md).toContain('**随堂小测**');
    expect(md).toContain('- B. hit.emit(10)');
    expect(md).toContain('**参考答案**：B');
    // Reveal turns into readable blockquote without raw JSON fence
    expect(md).not.toContain('```reveal');
    expect(md).toContain('先想 10 秒');
    expect(md).toContain('静默跳过');

    // Lecture, trunk continuation, AND concept-leaf prompts all teach the 3 native card blocks cleanly
    const prompt = buildChapterLecturePrompt(sampleBook, sampleBook.chapters[0]!);
    expect(prompt.instructions).toContain('```mermaid');
    expect(prompt.instructions).toContain('```quiz');
    expect(prompt.instructions).toContain('```reveal');

    const leafPrompt = buildFollowupPrompt({
      book: sampleBook,
      chapter: sampleBook.chapters[0]!,
      parentNodeId: 'n_root',
      question: '用一下卡片和流程图让我理解这个',
    });
    expect(leafPrompt.instructions).toContain('```mermaid');
    expect(leafPrompt.instructions).toContain('```quiz');
    expect(leafPrompt.instructions).toContain('```reveal');

    const trunkPrompt = buildTrunkContinuationPrompt({
      book: sampleBook,
      chapter: sampleBook.chapters[0]!,
      parentNodeId: 'n_root',
      question: '用流程图总结一下',
    });
    expect(trunkPrompt.instructions).toContain('```mermaid');
    expect(trunkPrompt.instructions).toContain('```quiz');
    expect(trunkPrompt.instructions).toContain('```reveal');
  });

  it('nested HTML extraction, Feynman anti-false-pass & demotion, fence-safe context, no-op mtime, length truncation, and SSE usage capture', async () => {
    // 1. Nested <main><article> must NOT truncate the remaining 80% of <main>
    const nestedHtml = [
      '<html><head><title>Godot Docs</title></head><body><nav>Menu</nav><main>',
      '<article><h2>Intro Banner</h2><p>Short header box inside main.</p></article>',
      `<section><h2>Core Body</h2><p>${'关键主文段落内容。'.repeat(60)}</p><p>UNIQUE_TAIL_MARKER_42</p></section>`,
      '</main></body></html>',
    ].join('');
    const extracted = extractTextFromHtml(nestedHtml);
    expect(extracted.content).toContain('Core Body');
    expect(extracted.content).toContain('UNIQUE_TAIL_MARKER_42');

    // 2. Feynman fallback must NEVER false-pass negated or gap-qualified prose
    expect(parseFeynmanResponse('通过不了，因为没有解释信号如何解耦。').passed).toBe(false);
    expect(parseFeynmanResponse('准确率不够，核心机制没讲清楚。').passed).toBe(false);
    expect(parseFeynmanResponse('很好，但是你漏掉了发布者不认识接收者这一点。').passed).toBe(false);
    expect(parseFeynmanResponse('对，不过混淆了值传递与引用传递。').passed).toBe(false);
    expect(parseFeynmanResponse('检验通过，核心机制抓得很准。').passed).toBe(true);

    // 3. Fence-safe condenser preserves tail & never leaves unclosed ``` fences
    const longLecture = [
      '## 一、开篇直觉\n\n介绍基本数据结构与计分目标。',
      '## 二、中间代码示例\n\n```gdscript\n' + 'var x := 1\n'.repeat(120) + '```',
      '## 三、循环累加\n\n' + '详细讲解每轮循环更新总分的步骤。'.repeat(80),
      '## 四、结尾达标判断\n\n```gdscript\nif score >= TARGET_SCORE:\n    print("达标")\n```\nTAIL_GUARD_SENTENCE_99',
    ].join('\n\n');
    const condensed = condenseMarkdownContext(longLecture, 1600, 'tail-priority');
    expect(condensed).toContain('TAIL_GUARD_SENTENCE_99');
    expect((condensed.match(/```/g) ?? []).length % 2).toBe(0);

    // 4. Server-level checks: finish_reason=length, SSE usage-only chunk, no-op mutateBook mtime, Feynman re-check demotion
    let mode: 'usage' | 'length' | 'feynman-fail' = 'usage';
    const env = await startTestServer(async () => {
      const encoder = new TextEncoder();
      if (mode === 'length') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '被长度截断的前半段' }, finish_reason: null }] })}\n\n`),
            );
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`),
            );
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (mode === 'feynman-fail') {
        return createSseResponse([JSON.stringify({ passed: false, feedback: '复测退步，漏掉了关键解耦机制。' })]);
      }
      // Stream with trailing usage-only chunk (empty choices)
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '完整正文含用量统计。' }, finish_reason: null }] })}\n\n`),
          );
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`),
          );
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1200, completion_tokens: 240, prompt_tokens_details: { cached_tokens: 800 } } })}\n\n`,
            ),
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });

    try {
      const book = await env.bookStore.createBook({
        title: '回归验证书',
        overview: '测试用量、截断、空写与降级',
        chapters: [{ title: '第一章', summary: '测试', keyConcepts: [] }],
      });
      const chId = book.chapters[0]!.id;

      // 4a. Trailing SSE usage-only chunk captured onto node & done event
      const genEvents = parseSseText(
        await (
          await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: env.baseUrl },
            body: JSON.stringify({}),
          })
        ).text(),
      );
      const doneEv = genEvents.find((e) => e.type === 'done');
      expect(doneEv?.type).toBe('done');
      expect(doneEv?.type === 'done' ? doneEv.usage : undefined).toEqual({
        inputTokens: 1200,
        outputTokens: 240,
        cachedTokens: 800,
      });
      const rootId = doneEv!.nodeId;

      // 4b. No-op mutateBook must NOT bump book.updatedAt in SQLite
      const beforeBook = await env.bookStore.getBook(book.id);
      await new Promise((r) => setTimeout(r, 35));
      await env.bookStore.mutateBook(book.id, () => 'noop');
      const afterBook = await env.bookStore.getBook(book.id);
      expect(afterBook!.updatedAt).toBe(beforeBook!.updatedAt);

      // 4c. finish_reason='length' must surface output_truncated error & preserve partial content
      mode = 'length';
      const truncEvents = parseSseText(
        await (
          await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${rootId}/ask`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: env.baseUrl },
            body: JSON.stringify({ question: '写一个超长解答', role: 'leaf' }),
          })
        ).text(),
      );
      const errEv = truncEvents.find((e) => e.type === 'error');
      expect(errEv?.type === 'error' ? errEv.code : undefined).toBe('output_truncated');
      const truncNodeId = errEv?.type === 'error' ? errEv.nodeId! : '';
      const afterTrunc = await env.bookStore.getBook(book.id);
      expect(afterTrunc!.chapters[0]!.nodes[truncNodeId]!.status).toBe('error');
      expect(afterTrunc!.chapters[0]!.nodes[truncNodeId]!.content).toBe('被长度截断的前半段');

      // 4d. Failing a Feynman re-check on a previously 'mastered' node must demote mastery back to 'digesting'
      await env.bookStore.updateNode(book.id, chId, truncNodeId, { mastery: 'mastered' });
      mode = 'feynman-fail';
      const recheckRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${truncNodeId}/feynman`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ explanation: '不太记得了' }),
      });
      expect(recheckRes.status).toBe(200);
      const recheckJson = (await recheckRes.json()) as { node: { mastery: string }; feynman: { passed: boolean } };
      expect(recheckJson.feynman.passed).toBe(false);
      expect(recheckJson.node.mastery).toBe('digesting');

      // 4e. JSON export endpoint returns valid formatted book JSON
      const exportJsonRes = await fetch(`${env.baseUrl}/api/books/${book.id}/export.json`);
      expect(exportJsonRes.status).toBe(200);
      const exportedObj = JSON.parse(await exportJsonRes.text()) as Book;
      expect(exportedObj.id).toBe(book.id);
      expect(exportedObj.title).toBe('回归验证书');
    } finally {
      await env.close();
    }
  });

  it('SQLite: losslessly migrates legacy JSON (preserving followup+anchor mastery, errorMessage, order), enforces non-destructive outline & token-guarded checkpoints, and searches CJK+EN via FTS5', async () => {
    const dataDir = await makeTempDir('study-book-sqlite-mig-');
    const legacyDir = join(dataDir, 'books');
    await mkdir(legacyDir, { recursive: true });

    const legacyBook: Book = {
      id: 'book_legacy_parity',
      title: 'GDscript 迁移对账样本',
      overview: '复刻真实书本结构',
      createdAt: '2026-12-07T06:00:00.000Z',
      updatedAt: '2026-12-08T06:00:00.000Z',
      chapters: [
        {
          id: 'ch_1',
          index: 1,
          title: '把计分规则写成函数',
          summary: '字典与数组遍历',
          keyConcepts: ['字典', '循环遍历'],
          status: 'error',
          errorMessage: 'The response was cancelled.',
          rootNodeId: 'n_root',
          updatedAt: '2026-12-07T09:00:00.000Z',
          nodes: {
            n_root: {
              id: 'n_root',
              parentId: null,
              childrenIds: ['n_leaf_legacy', 'n_trunk_legacy'],
              kind: 'lecture',
              title: '把计分规则写成函数',
              content: '用 Array[Dictionary] 存拾取记录，再用 for 循环遍历计算总分。',
              status: 'error',
              errorMessage: 'The response was cancelled.',
              createdAt: '2026-12-07T06:33:00.000Z',
              updatedAt: '2026-12-07T07:07:00.000Z',
            },
            n_leaf_legacy: {
              id: 'n_leaf_legacy',
              parentId: 'n_root',
              childrenIds: [],
              kind: 'followup', // Legacy kind with anchor MUST count as leaf!
              title: '循环遍历直觉',
              anchor: { quote: '循环遍历', prefix: 'for ', suffix: ' 计算', termClick: true },
              question: '通俗解释一下循环遍历',
              content: '像传送带一样按顺序处理每一件商品。',
              status: 'ready',
              mastery: 'mastered',
              feynman: {
                userExplanation: '一个个按顺序拿出来算',
                passed: true,
                feedback: '抓住了核心，不会从原数组里删掉元素。',
                checkedAt: '2026-12-07T09:15:00.000Z',
              },
              createdAt: '2026-12-07T06:38:00.000Z',
              updatedAt: '2026-12-07T09:15:00.000Z',
            },
            n_trunk_legacy: {
              id: 'n_trunk_legacy',
              parentId: 'n_root',
              childrenIds: [],
              kind: 'followup', // Legacy kind without anchor -> trunk continuation
              title: '继续讲解',
              question: '继续讲解',
              content: '未写完的半截流式内容',
              status: 'streaming',
              generationToken: 'tok_old',
              createdAt: '2026-12-07T07:07:00.000Z',
              updatedAt: '2026-12-07T07:07:00.000Z',
            },
          },
        },
      ],
    };

    await writeFile(join(legacyDir, `${legacyBook.id}.json`), JSON.stringify(legacyBook, null, 2), 'utf8');

    // First boot: migrates legacy JSON into SQLite and backs up original into books_backup_v1
    const store1 = new BookStore(dataDir);
    try {
      const summaries = await store1.listBooks();
      expect(summaries).toHaveLength(1);
      expect(summaries[0]!.id).toBe('book_legacy_parity');
      expect(summaries[0]!.totalNodes).toBe(3);
      expect(summaries[0]!.totalLeafCount).toBe(1);
      expect(summaries[0]!.masteredLeafCount).toBe(1);

      const loaded = await store1.getBook('book_legacy_parity');
      expect(loaded!.chapters[0]!.errorMessage).toBe('The response was cancelled.');
      expect(loaded!.chapters[0]!.nodes.n_root!.childrenIds).toEqual(['n_leaf_legacy', 'n_trunk_legacy']);
      expect(loaded!.chapters[0]!.nodes.n_leaf_legacy!.feynman?.passed).toBe(true);
      expect(loaded!.chapters[0]!.nodes.n_trunk_legacy!.status).toBe('error');
      expect(loaded!.chapters[0]!.nodes.n_trunk_legacy!.content).toBe('未写完的半截流式内容');

      // Backup exists in books_backup_v1
      const backupRaw = await readFile(join(dataDir, 'books_backup_v1', `${legacyBook.id}.json`), 'utf8');
      expect(JSON.parse(backupRaw).id).toBe(legacyBook.id);

      // Non-destructive outline guard rejects dropping populated chapter when allowDeletePopulated=false
      await expect(
        store1.updateOutline(
          legacyBook.id,
          { chapters: [{ title: '全新覆盖章', summary: '试图抹掉旧章' }] },
          { allowDeletePopulated: false },
        ),
      ).rejects.toThrow('不得删除已生成的章节');

      // Token-guarded streaming checkpoint accepts active token and rejects stale token
      await store1.mutateBook(legacyBook.id, (b) => {
        b.chapters[0]!.nodes.n_trunk_legacy!.status = 'streaming';
        b.chapters[0]!.nodes.n_trunk_legacy!.generationToken = 'tok_live_2';
      });
      expect(
        await store1.checkpointStreamingNode(legacyBook.id, 'ch_1', 'n_trunk_legacy', 'tok_stale_1', '脏旧稿'),
      ).toBe(false);
      expect(
        await store1.checkpointStreamingNode(legacyBook.id, 'ch_1', 'n_trunk_legacy', 'tok_live_2', '最新检查点正文'),
      ).toBe(true);
      const afterCp = await store1.getBook(legacyBook.id);
      expect(afterCp!.chapters[0]!.nodes.n_trunk_legacy!.content).toBe('最新检查点正文');

      // FTS5 search matches BOTH 2-char Chinese terms AND English tokens
      const cnHits = await store1.searchNodes('遍历');
      expect(cnHits.some((h) => h.nodeId === 'n_leaf_legacy')).toBe(true);
      const enHits = await store1.searchNodes('Dictionary');
      expect(enHits.some((h) => h.nodeId === 'n_root')).toBe(true);
    } finally {
      store1.close();
    }

    // Second boot: 100% idempotent, recovers the streaming checkpoint node to 'error' keeping checkpoint text
    const store2 = new BookStore(dataDir);
    try {
      const summaries2 = await store2.listBooks();
      expect(summaries2).toHaveLength(1);
      expect(summaries2[0]!.masteredLeafCount).toBe(1);
      const reloaded2 = await store2.getBook('book_legacy_parity');
      expect(reloaded2!.chapters[0]!.nodes.n_trunk_legacy!.status).toBe('error');
      expect(reloaded2!.chapters[0]!.nodes.n_trunk_legacy!.content).toBe('最新检查点正文');
    } finally {
      store2.close();
    }
  });

  it('Grounding: explicit local-file consent preview blocks secrets, syncs disk edits, expands bilingual queries, and verifies real vs fabricated citations', async () => {
    const projectDir = await makeTempDir('study-book-local-proj-');
    const gdPath = join(projectDir, 'player.gd');
    await writeFile(
      gdPath,
      [
        'extends CharacterBody2D',
        'signal coin_collected(amount: int)',
        'const SPEED := 240.0',
        'func collect(value: int) -> void:',
        '    coin_collected.emit(value)',
      ].join('\n'),
      'utf8',
    );
    await writeFile(join(projectDir, '.env'), 'SECRET_TOKEN=do_not_expose\n', 'utf8');
    await writeFile(join(projectDir, 'private.key'), '-----BEGIN PRIVATE KEY-----\n', 'utf8');
    await writeFile(join(projectDir, 'binary.gd'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

    let lastPromptText = '';
    const env = await startTestServer(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content?: string }> };
      lastPromptText = parsed.messages?.map((m) => m.content ?? '').join('\n') ?? '';
      // Model emits one real local-file citation [S1:L1-5], one real paged citation [S2:p14], and one hallucinated [S9:p999]
      return createSseResponse([
        '角色拾取金币时通过 `coin_collected.emit(value)` 广播事件 [S1:L1-5]，详见手册第 14 页 [S2:p14]。这里故意编造一个假引用 [S9:p999]。',
      ]);
    });

    try {
      // 1. Directory preview lists readable code and excludes sensitive .env / .key
      const dirPreviewRes = await fetch(`${env.baseUrl}/api/local-files/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ path: projectDir }),
      });
      expect(dirPreviewRes.status).toBe(200);
      const dirPreview = (await dirPreviewRes.json()) as {
        isDirectory: boolean;
        items: Array<{ name: string; readable: boolean; reason?: string; lineCount?: number }>;
      };
      expect(dirPreview.isDirectory).toBe(true);
      const playerItem = dirPreview.items.find((i) => i.name === 'player.gd');
      expect(playerItem?.readable).toBe(true);
      expect(playerItem?.lineCount).toBe(5);
      expect(dirPreview.items.some((i) => i.name === '.env' || i.name === 'private.key')).toBe(false);
      const binItem = dirPreview.items.find((i) => i.name === 'binary.gd');
      expect(binItem?.readable).toBe(false);

      // Direct preview of .env is explicitly blocked
      const envPreviewRes = await fetch(`${env.baseUrl}/api/local-files/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ path: join(projectDir, '.env') }),
      });
      const envPreview = (await envPreviewRes.json()) as { items: Array<{ readable: boolean; reason?: string }> };
      expect(envPreview.items[0]?.readable).toBe(false);
      expect(envPreview.items[0]?.reason).toContain('安全保护');

      // 2. Mount explicit local-file + paged PDF-like source
      const book = await env.bookStore.createBook({
        title: 'Godot 信号伴读',
        overview: '结合真实代码与分页 PDF 学习信号',
        chapters: [{ title: '信号广播机制', summary: '理解 emit 与解耦', keyConcepts: ['signal', 'emit'] }],
      });

      const mountLocalRes = await fetch(`${env.baseUrl}/api/books/${book.id}/sources`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ kind: 'local-file', filePath: gdPath }),
      });
      expect(mountLocalRes.status).toBe(201);
      const { source: localSrc } = (await mountLocalRes.json()) as { source: { id: string; meta?: { lineCount?: number } } };
      expect(localSrc.meta?.lineCount).toBe(5);

      // Direct mounting of .env MUST fail with 400
      const mountSecretRes = await fetch(`${env.baseUrl}/api/books/${book.id}/sources`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ kind: 'local-file', filePath: join(projectDir, '.env') }),
      });
      expect(mountSecretRes.status).toBe(400);

      // Add a paged textbook source with <!-- page:14 -->
      await env.bookStore.addBookSource(book.id, {
        title: 'Godot4_Manual',
        kind: 'file',
        origin: 'Godot4_Manual.pdf',
        content: '<!-- page:13 -->\nIntroductory scene notes.\n\n<!-- page:14 -->\nSignals decouple emitters from listeners via emit() and connect().',
        meta: { pageCount: 14 },
      });

      // 3. Bilingual expansion translates Chinese query "信号" -> English "signal emit connect"
      expect(expandBilingualQuery('信号如何解耦')).toContain('signal');
      expect(expandBilingualQuery('信号如何解耦')).toContain('emit');

      // 4. Generate chapter lecture -> verifies real citations [S1:L1-5] & [S2:p14], drops fake [S9:p999]
      const chId = book.chapters[0]!.id;
      const genRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({}),
      });
      const events = parseSseText(await genRes.text());
      const doneEv = events.find((e) => e.type === 'done');
      expect(doneEv?.type).toBe('done');
      expect(lastPromptText).toContain('[S1:L1-5]');
      expect(lastPromptText).toContain('[S2:p14]');

      const afterGen = await env.bookStore.getBook(book.id);
      const rootNode = afterGen!.chapters[0]!.nodes[afterGen!.chapters[0]!.rootNodeId!]!;
      const tags = (rootNode.citations ?? []).map((c) => c.tag);
      expect(tags).toEqual(['S1:L1-5', 'S2:p14']);
      expect(tags).not.toContain('S9:p999');
      expect(rootNode.content).not.toContain('[S9:p999]');
      expect(doneEv?.node.content).toBe(rootNode.content);

      // 5. Disk edit + sync updates indexed content cleanly
      await new Promise((r) => setTimeout(r, 40));
      await writeFile(gdPath, 'extends CharacterBody2D\nconst SPEED := 999.0\n# UPDATED_ON_DISK\n', 'utf8');
      const syncRes = await fetch(`${env.baseUrl}/api/books/${book.id}/sources/${localSrc.id}/sync`, {
        method: 'POST',
        headers: { origin: env.baseUrl },
      });
      expect(syncRes.status).toBe(200);
      const syncJson = (await syncRes.json()) as { changed: boolean; source: { content: string } };
      expect(syncJson.changed).toBe(true);
      expect(syncJson.source.content).toContain('UPDATED_ON_DISK');

      // Citation verifier standalone check
      const grounded = buildGroundedSourceContext({
        sources: afterGen!.sources,
        queryText: '信号',
      });
      const verifiedOnly = extractAndVerifyCitations('见 [S2:p14] 以及假页 [S2:p999]', grounded.citations, afterGen!.sources);
      expect(verifiedOnly.map((c) => c.tag)).toEqual(['S2:p14']);
    } finally {
      await env.close();
    }
  });

  it('learningMode switch, diagnostic & non-destructive outline adapt, quiz persistence -> FSRS cap & Anki TSV', async () => {
    let aiMode: 'diag' | 'adapt' | 'lecture' = 'diag';
    let lastInstructions = '';
    const env = await startTestServer(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content?: string }> };
      lastInstructions = parsed.messages?.[0]?.content ?? '';
      if (aiMode === 'diag') {
        return createSseResponse([
          JSON.stringify({
            questions: [
              { id: 'q1', topicTag: '变量与函数', question: '你写过函数和作用域吗？', options: ['没写过', '非常熟练，可跳过'] },
              { id: 'q2', topicTag: '异步协程', question: '你理解 await 的挂起恢复机制吗？', options: ['完全不懂', '听过'] },
              { id: 'q3', topicTag: '状态机', question: '做过有限状态机吗？', options: ['还没做过', '做过'] },
            ],
          }),
        ]);
      }
      if (aiMode === 'adapt') {
        // AI tries to archive BOTH populated ch1 and empty ch2, and insert a new chapter after ch1
        return createSseResponse([
          JSON.stringify({
            summary: '已折叠熟练的基础章，并补充异步协程专项章。',
            archiveIds: ['PLACEHOLDER_CH1', 'PLACEHOLDER_CH2'],
            inserts: [{ afterChapterId: 'PLACEHOLDER_CH1', title: '协程与 await 深度拆解', summary: '补强异步薄弱点', keyConcepts: ['await'] }],
          }),
        ]);
      }
      return createSseResponse(['速查档高密度正文。']);
    });

    try {
      const book = await env.bookStore.createBook({
        title: 'Python 进阶实战',
        overview: '系统进阶',
        chapters: [
          { title: '已有笔记的第一章', summary: '已学过的内容', keyConcepts: ['基础'] },
          { title: '未学的冗余基础章', summary: '可折叠', keyConcepts: ['入门'] },
        ],
      });
      const ch1Id = book.chapters[0]!.id;
      const ch2Id = book.chapters[1]!.id;

      // Populate ch1 with a node so it MUST NOT be archived or dropped
      await env.bookStore.mutateBook(book.id, (b) => {
        b.chapters[0]!.status = 'ready';
        b.chapters[0]!.rootNodeId = 'n_pop';
        b.chapters[0]!.nodes.n_pop = {
          id: 'n_pop',
          parentId: null,
          childrenIds: [],
          kind: 'lecture',
          title: '已有笔记的第一章',
          content: '重要笔记内容',
          status: 'ready',
          mastery: 'mastered',
          createdAt: b.createdAt,
          updatedAt: b.updatedAt,
        };
      });

      // 1. Learning mode switch (deep -> fast)
      const modeRes = await fetch(`${env.baseUrl}/api/books/${book.id}/learning-mode`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ learningMode: 'fast' }),
      });
      expect(modeRes.status).toBe(200);
      const modeJson = (await modeRes.json()) as { book: Book };
      expect(modeJson.book.learningMode).toBe('fast');
      const fastPrompt = buildChapterLecturePrompt(modeJson.book, modeJson.book.chapters[0]!);
      expect(fastPrompt.instructions).toContain('速查档');

      // 2. Generate 30-second diagnostic questions
      aiMode = 'diag';
      const diagRes = await fetch(`${env.baseUrl}/api/books/diagnostic-questions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ title: book.title, bookId: book.id }),
      });
      expect(diagRes.status).toBe(200);
      const diagJson = (await diagRes.json()) as { questions: Array<{ id: string }> };
      expect(diagJson.questions).toHaveLength(3);

      // 3. Non-destructive adaptive outline: archives empty ch2, preserves populated ch1 un-archived, inserts new chapter
      const adapted = await env.bookStore.adaptOutlineNonDestructive(book.id, {
        archiveIds: [ch2Id],
        inserts: [{ afterChapterId: ch1Id, title: '协程与 await 深度拆解', summary: '补强异步薄弱点', keyConcepts: ['await'] }],
      });
      expect(adapted.chapters).toHaveLength(3);
      expect(adapted.chapters[0]!.id).toBe(ch1Id);
      expect(adapted.chapters[0]!.archived).toBeUndefined();
      expect(adapted.chapters[0]!.nodes.n_pop?.content).toBe('重要笔记内容');
      expect(adapted.chapters[1]!.title).toBe('协程与 await 深度拆解');
      expect(adapted.chapters[2]!.id).toBe(ch2Id);
      expect(adapted.chapters[2]!.archived).toBe(true);

      // Also verify parseAdaptOutlineResponse strips populated ch1Id from archiveIds automatically
      const { parseAdaptOutlineResponse } = await import('../src/ai/prompts.js');
      const parsedOps = parseAdaptOutlineResponse(
        JSON.stringify({ summary: '调整完成', archiveIds: [ch1Id, ch2Id] }),
        adapted,
      );
      expect(parsedOps.archiveIds).not.toContain(ch1Id);
      expect(parsedOps.archiveIds).toContain(ch2Id);

      // 4. Quiz attempts persistence + auto-enqueue misses into FSRS + anti-avalanche daily cap (12 misses -> cap 8 => 4 deferred)
      const questions = Array.from({ length: 12 }, (_, i) => questionFixture(`关于概念 ${i} 的随堂题？`, ['错项A', '正确项B', '错项C'], 1, `第 ${i} 题的解析说明。`));
      await env.bookStore.mutateBook(book.id, b => { b.chapters.find(c => c.id === ch1Id)!.nodes.n_pop!.content += quizMarkdown(...questions); });
      for (let i = 0; i < 12; i += 1) {
        const qaRes = await fetch(`${env.baseUrl}/api/books/${book.id}/quiz-attempts`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({
            chapterId: ch1Id,
            nodeId: 'n_pop',
            ...questions[i], selectedIndex: 0,
            concept: `核心概念_${i}`,
          }),
        });
        expect(qaRes.status).toBe(201);
      }

      const attemptsListRes = await fetch(`${env.baseUrl}/api/books/${book.id}/quiz-attempts?nodeId=n_pop`);
      const attemptsList = (await attemptsListRes.json()) as { attempts: Array<{ isCorrect: boolean }> };
      expect(attemptsList.attempts).toHaveLength(12);
      expect(attemptsList.attempts.every((a) => !a.isCorrect)).toBe(true);

      // Due queue respects daily cap=8 and reports deferredCount=4 (zero avalanche!)
      const dueRes = await fetch(`${env.baseUrl}/api/review/due?cap=8`);
      expect(dueRes.status).toBe(200);
      const dueJson = (await dueRes.json()) as {
        cards: Array<{ id: string; concept: string }>;
        totalDue: number;
        deferredCount: number;
        completedToday: number;
      };
      expect(dueJson.totalDue).toBe(12);
      expect(dueJson.cards).toHaveLength(8);
      expect(dueJson.deferredCount).toBe(4);
      expect(dueJson.completedToday).toBe(0);
      expect(await (await fetch(env.baseUrl + '/api/review/due?cap=8&countsOnly=1')).json()).toEqual({
        dueToday:8, totalDue:12, totalCards:12, deferredCount:4, completedToday:0, dailyCap:8,
      });

      // Rate first card Good (3) -> schedules forward & increments completedToday
      const firstCardId = dueJson.cards[0]!.id;
      const rateRes = await fetch(`${env.baseUrl}/api/review/${firstCardId}/rate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ rating: 3 }),
      });
      expect(rateRes.status).toBe(200);
      const rateJson = (await rateRes.json()) as { nextDueAt: string; card: { reps: number } };
      expect(rateJson.card.reps).toBeGreaterThanOrEqual(1);
      expect(new Date(rateJson.nextDueAt).getTime()).toBeGreaterThan(Date.now());

      const dueAfter = (await (await fetch(`${env.baseUrl}/api/review/due?cap=8`)).json()) as {
        cards: Array<{ id: string }>;
        completedToday: number;
      };
      expect(dueAfter.completedToday).toBe(1);
      expect(dueAfter.cards).toHaveLength(7); // remaining daily cap = 8 - 1
      expect(await (await fetch(env.baseUrl + '/api/review/due?cap=8&countsOnly=1')).json()).toMatchObject({
        dueToday:dueAfter.cards.length, completedToday:1, deferredCount:4,
      });

      // 5. Anki TSV export contains BOM, headers, and escaped quiz content
      const tsvRes = await fetch(`${env.baseUrl}/api/review/export-anki.tsv`);
      expect(tsvRes.status).toBe(200);
      const tsvText = await tsvRes.text();
      expect(tsvText).toContain('#separator:tab');
      expect(tsvText).toContain('核心概念_0');
      expect(tsvText).toContain('StudyBook');

      // 6. Cross-book learner profile reflects trunk mastery AND active quiz misconceptions
      const profileRes = await fetch(`${env.baseUrl}/api/profile/learner`);
      expect(profileRes.status).toBe(200);
      const profile = (await profileRes.json()) as {
        masteredConcepts: string[];
        activeMisconceptions: Array<{ concept: string; note: string }>;
      };
      expect(profile.masteredConcepts).toContain('已有笔记的第一章');
      expect(profile.activeMisconceptions.length).toBeGreaterThan(0);
      void lastInstructions;
    } finally {
      await env.close();
    }
  });

  it('System & custom HTTP proxy support (no TUN): parses Windows registry formats, validates URLs, and routes remote traffic while bypassing loopback', async () => {
    // 1. Registry parsing: enabled single port (Clash Verge / Mihomo style)
    const regEnabled = [
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
      '    ProxyEnable    REG_DWORD    0x1',
      '    ProxyServer    REG_SZ    127.0.0.1:7897',
      '    ProxyOverride    REG_SZ    localhost;127.*;*.local;<local>',
    ].join('\r\n');
    const parsedOn = parseRegQueryProxyOutput(regEnabled);
    expect(parsedOn.enabled).toBe(true);
    expect(parsedOn.httpsProxy).toBe('http://127.0.0.1:7897');
    expect(parsedOn.noProxy).toContain('127.0.0.1');
    expect(parsedOn.noProxy).toContain('.local');

    // 2. Registry parsing: disabled retains lastKnown rawServer
    const regOff = regEnabled.replace('0x1', '0x0');
    const parsedOff = parseRegQueryProxyOutput(regOff);
    expect(parsedOff.enabled).toBe(false);
    expect(parsedOff.rawServer).toBe('127.0.0.1:7897');

    // 3. Per-protocol Windows ProxyServer string (v2rayN / IE style)
    const protoParsed = parseWindowsProxyServer('http=127.0.0.1:10809;https=127.0.0.1:10809;socks=127.0.0.1:10808');
    expect(protoParsed.httpProxy).toBe('http://127.0.0.1:10809');
    expect(protoParsed.httpsProxy).toBe('http://127.0.0.1:10809');

    // 4. URL normalization & SOCKS helpful rejection
    expect(normalizeProxyUrl('127.0.0.1:7890')).toBe('http://127.0.0.1:7890');
    expect(() => normalizeProxyUrl('socks5://127.0.0.1:10808')).toThrow('HTTP / 混合端口');

    // 4b. macOS `scutil --proxy` parsing (ClashX / Clash Verge / Surge style)
    const macScutilOn = [
      '<dictionary> {',
      '  ExceptionsList : <array> {',
      '    0 : 127.0.0.1',
      '    1 : localhost',
      '    2 : *.local',
      '    3 : 192.168.0.0/16',
      '  }',
      '  HTTPEnable : 1',
      '  HTTPPort : 7890',
      '  HTTPProxy : 127.0.0.1',
      '  HTTPSEnable : 1',
      '  HTTPSPort : 7890',
      '  HTTPSProxy : 127.0.0.1',
      '  SOCKSEnable : 1',
      '  SOCKSPort : 7891',
      '  SOCKSProxy : 127.0.0.1',
      '}',
    ].join('\n');
    const macOn = parseScutilProxyOutput(macScutilOn);
    expect(macOn.enabled).toBe(true);
    expect(macOn.httpProxy).toBe('http://127.0.0.1:7890');
    expect(macOn.httpsProxy).toBe('http://127.0.0.1:7890');
    expect(macOn.noProxy).toContain('.local');
    expect(macOn.noProxy).toContain('127.0.0.1');

    const macScutilSocksOnly = [
      '<dictionary> {',
      '  HTTPEnable : 0',
      '  HTTPSEnable : 0',
      '  SOCKSEnable : 1',
      '  SOCKSPort : 1080',
      '  SOCKSProxy : 127.0.0.1',
      '}',
    ].join('\n');
    const macSocks = parseScutilProxyOutput(macScutilSocksOnly);
    expect(macSocks.enabled).toBe(false);
    expect(macSocks.unsupportedProtocol).toBe('socks=127.0.0.1:1080');

    const macScutilOff = macScutilOn
      .replace('HTTPEnable : 1', 'HTTPEnable : 0')
      .replace('HTTPSEnable : 1', 'HTTPSEnable : 0')
      .replace('SOCKSEnable : 1', 'SOCKSEnable : 0');
    const macOff = parseScutilProxyOutput(macScutilOff);
    expect(macOff.enabled).toBe(false);
    expect(macOff.rawServer).toBe('127.0.0.1:7890');

    // 5. Real end-to-end global fetch routing via local HTTP proxy + direct loopback bypass
    const { createServer } = await import('node:http');
    const proxiedUrls: string[] = [];
    const fakeProxy = createServer((req, res) => {
      proxiedUrls.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('VIA_LOCAL_PROXY');
    });
    const localEndpoint = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('DIRECT_LOCALHOST');
    });
    await new Promise<void>((r) => fakeProxy.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => localEndpoint.listen(0, '127.0.0.1', r));
    const proxyPort = (fakeProxy.address() as AddressInfo).port;
    const localPort = (localEndpoint.address() as AddressInfo).port;

    const pm = new ProxyManager({
      readSystemProxy: async () => ({
        enabled: true,
        httpProxy: `http://127.0.0.1:${proxyPort}`,
        httpsProxy: `http://127.0.0.1:${proxyPort}`,
        noProxy: 'localhost,127.0.0.1,::1',
        rawServer: `127.0.0.1:${proxyPort}`,
      }),
    });

    try {
      const st = await pm.configure('system', '', { forceRefresh: true });
      expect(st.source).toBe('system');
      expect(st.effectiveUrl).toBe(`http://127.0.0.1:${proxyPort}`);

      const remoteResp = await fetch('http://example.invalid/proxy-check').then((r) => r.text());
      expect(remoteResp).toBe('VIA_LOCAL_PROXY');
      expect(proxiedUrls).toContain('http://example.invalid/proxy-check');

      // Loopback MUST bypass proxy directly (protects local Ollama & local endpoints)
      const localResp = await fetch(`http://127.0.0.1:${localPort}/health`).then((r) => r.text());
      expect(localResp).toBe('DIRECT_LOCALHOST');
      expect(proxiedUrls).toHaveLength(1);

      // Switching to direct mode clears proxy immediately
      const directSt = await pm.configure('direct', '', { forceRefresh: true });
      expect(directSt.source).toBe('direct');
      expect(directSt.effectiveUrl).toBeUndefined();
    } finally {
      await pm.configure('direct', '', { forceRefresh: true });
      await pm.close();
      await new Promise<void>((r) => fakeProxy.close(() => r()));
      await new Promise<void>((r) => localEndpoint.close(() => r()));
    }
  });

  it('Chapter AI syllabus streaming, out-of-order splice, question-signal injection, fork isolation, and atomic node conversion/reparenting', async () => {
    const capturedBodies: string[] = [];
    let callIdx = 0;
    const env = await startTestServer(async (_input, init) => {
      capturedBodies.push(String(init?.body ?? ''));
      callIdx += 1;
      if (callIdx === 1) {
        // Single-call streamed chapter outline + Part 1
        return createSseResponse([
          '<<<OUTLINE_JSON>>>\n',
          '{"parts":[',
          '{"title":"信号为何解耦","goal":"理解发送方与接收方解耦"},',
          '{"title":"声明与连接","goal":"掌握 signal 声明与 connect 语法"},',
          '{"title":"实战计分板","goal":"用信号串联角色与 UI 计分板"}',
          ']}\n<<<PART_1>>>\n',
          '第 1 节核心讲授：通过 [[信号解耦]] 降低脚本耦合。',
        ]);
      }
      if (callIdx === 2) return createSseResponse(['旁支回答正文：UNIQUE_SECRET_ANSWER_BODY_SHOULD_NOT_LEAK。']);
      if (callIdx === 3) return createSseResponse(['用户自建实验分支内容：先从角色脚本直接动手。']);
      if (callIdx === 4) return createSseResponse(['第 3 节正文：实战串联计分板。']);
      if (callIdx === 5) return createSseResponse(['第 2 节补讲：声明 signal 与 connect 绑定。']);
      return createSseResponse([JSON.stringify({ passed: true, feedback: '复述非常精准。' })]);
    });

    try {
      const book = await env.bookStore.createBook({
        title: 'Godot 信号专题',
        overview: '测试章内分段提纲、接缝分叉与节点互转',
        learningMode: 'deep',
        chapters: [{ title: '信号与事件解耦', summary: '理解并实战 Godot 信号', keyConcepts: ['signal', 'emit'] }],
      });
      const chId = book.chapters[0]!.id;

      // 1. First-time chapter generate emits outline SSE + Part 1 cleanly without delimiter markers
      const genText = await (
        await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/generate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({}),
        })
      ).text();
      const genEvents = parseSseText(genText);
      const outlineEvent = genEvents.find((e) => e.type === 'outline');
      const doneEvent = genEvents.find((e) => e.type === 'done');
      expect(outlineEvent).toBeDefined();
      expect(doneEvent).toBeDefined();
      const rootId = doneEvent!.nodeId;

      const afterPart1 = await env.bookStore.getBook(book.id);
      const ch1 = afterPart1!.chapters[0]!;
      expect(ch1.outline?.parts).toHaveLength(3);
      expect(ch1.outline?.parts[0]?.nodeId).toBe(rootId);
      expect(ch1.nodes[rootId]?.outlinePartId).toBe('part_1');
      expect(ch1.nodes[rootId]?.title).toBe('信号为何解耦');
      expect(ch1.nodes[rootId]?.content).not.toContain('<<<OUTLINE_JSON>>>');
      expect(ch1.nodes[rootId]?.content).toContain('第 1 节核心讲授');

      // 2. Side-branch leaf question on Part 1 (unmastered -> should become question signal, NOT leak answer body)
      const leafText = await (
        await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${rootId}/ask`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({
            question: '信号和直接调用父节点函数到底差在哪？',
            role: 'leaf',
            branchStyle: 'child',
            anchor: { quote: '信号解耦', prefix: '通过 ', suffix: ' 降低' },
          }),
        })
      ).text();
      const leafId = parseSseText(leafText).find((e) => e.type === 'done')!.nodeId;

      // 3. Create user fork BEFORE generating Part 2 -> fork receives remainingSyllabusParts, no outlinePartId
      const forkText = await (
        await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${rootId}/ask`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({ question: '我想先直接写一个角色吃金币的实验脚本', role: 'trunk' }),
        })
      ).text();
      const forkId = parseSseText(forkText).find((e) => e.type === 'done')!.nodeId;
      expect(capturedBodies[2]).toContain('声明与连接');
      expect(capturedBodies[2]).toContain('实战计分板');

      // 4. Out-of-order jump to Part 3 -> receives question signal title (NOT leaf answer body) & notes skipped Part 2
      const part3Text = await (
        await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/parts/part_3/generate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({}),
        })
      ).text();
      const part3Id = parseSseText(part3Text).find((e) => e.type === 'done')!.nodeId;
      expect(capturedBodies[3]).toContain('信号和直接调用父节点函数到底差在哪');
      expect(capturedBodies[3]).not.toContain('UNIQUE_SECRET_ANSWER_BODY_SHOULD_NOT_LEAK');
      expect(capturedBodies[3]).toContain('声明与连接');

      // 5. Back-fill skipped Part 2 -> splices cleanly in topological order: root(part_1) -> part_2 -> part_3,
      //    and places part_2 at childrenIds[0] ahead of user fork!
      const part2Text = await (
        await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/parts/part_2/generate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({}),
        })
      ).text();
      const part2Id = parseSseText(part2Text).find((e) => e.type === 'done')!.nodeId;

      const afterSplice = (await env.bookStore.getBook(book.id))!.chapters[0]!;
      expect(afterSplice.nodes[rootId]!.childrenIds[0]).toBe(part2Id);
      expect(afterSplice.nodes[part2Id]!.parentId).toBe(rootId);
      expect(afterSplice.nodes[part3Id]!.parentId).toBe(part2Id);
      expect(afterSplice.nodes[forkId]!.parentId).toBe(rootId);
      expect(afterSplice.nodes[forkId]!.outlinePartId).toBeUndefined();

      // 6. Reparent leaf from rootId -> part2Id preserves anchor.sourceNodeId = rootId
      const moveRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${leafId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ parentId: part2Id, branchStyle: 'divergent' }),
      });
      expect(moveRes.status).toBe(200);
      const movedJson = (await moveRes.json()) as { node: { parentId: string; branchStyle: string; anchor?: { sourceNodeId?: string } } };
      expect(movedJson.node.parentId).toBe(part2Id);
      expect(movedJson.node.branchStyle).toBe('divergent');
      expect(movedJson.node.anchor?.sourceNodeId).toBe(rootId);

      // Add Feynman check to leaf, then promote leaf -> trunk and confirm Markdown export keeps Feynman check
      const feynRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${leafId}/feynman`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ explanation: '信号广播不关心谁监听，实现解耦' }),
      });
      expect(feynRes.status).toBe(200);

      const promoteRes = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${leafId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ kind: 'trunk' }),
      });
      expect(promoteRes.status).toBe(200);
      const promotedBook = ((await promoteRes.json()) as { book: Book }).book;
      expect(promotedBook.chapters[0]!.nodes[leafId]!.kind).toBe('trunk');
      expect(promotedBook.chapters[0]!.nodes[leafId]!.branchStyle).toBeUndefined();
      expect(exportBookMarkdown(promotedBook)).toContain('信号广播不关心谁监听，实现解耦');

      // 7. Guardrails: reject demoting trunk that has child trunks (part_2 has part_3), allow demoting tail trunk (part_3)
      const badDemote = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${part2Id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ kind: 'leaf' }),
      });
      expect(badDemote.status).toBe(400);

      const okDemote = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${part3Id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ kind: 'leaf', branchStyle: 'child' }),
      });
      expect(okDemote.status).toBe(200);
      const afterDemote = ((await okDemote.json()) as { book: Book }).book.chapters[0]!;
      expect(afterDemote.nodes[part3Id]!.kind).toBe('leaf');
      expect(afterDemote.outline?.parts[2]?.nodeId).toBeUndefined();

      // Reject cycle & root mutation
      const badCycle = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${part2Id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ parentId: part3Id }),
      });
      expect(badCycle.status).toBe(400);

      const badRoot = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${rootId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ kind: 'leaf' }),
      });
      expect(badRoot.status).toBe(400);

      // 8a. Prototype property names like 'toString' / '__proto__' MUST be rejected (Object.hasOwn guard)
      const badProto = await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/nodes/${part3Id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify({ parentId: 'toString' }),
      });
      expect(badProto.status).toBe(404);

      // 8b. Regenerating chapter root while Part 2 already exists MUST preserve existing outline & Part 2 nodeId
      const regenText = await (
        await fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chId}/generate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({ regenerate: true }),
        })
      ).text();
      expect(parseSseText(regenText).some((e) => e.type === 'done')).toBe(true);
      const afterRegen = (await env.bookStore.getBook(book.id))!.chapters[0]!;
      expect(afterRegen.outline?.parts).toHaveLength(3);
      expect(afterRegen.outline?.parts[0]?.nodeId).toBe(rootId);
      expect(afterRegen.outline?.parts[1]?.nodeId).toBe(part2Id);
      expect(afterRegen.nodes[rootId]?.outlinePartId).toBe('part_1');

      // 8c. Retrying a deep-mode root node that failed BEFORE outline was emitted MUST parse <<<OUTLINE_JSON>>> cleanly
      const book2 = await env.bookStore.createBook({
        title: '首节中断重试测试',
        overview: '测试深学模式首节在提纲前中断后的重试',
        learningMode: 'deep',
        chapters: [{ title: '基础章', summary: '测试重试拆分器', keyConcepts: ['基础'] }],
      });
      const ch2Id = book2.chapters[0]!.id;
      await env.bookStore.mutateBook(book2.id, (cur) => {
        const ch = cur.chapters[0]!;
        const now = new Date().toISOString();
        ch.rootNodeId = 'n_failed_root';
        ch.status = 'error';
        ch.nodes.n_failed_root = {
          id: 'n_failed_root',
          parentId: null,
          childrenIds: [],
          kind: 'lecture',
          title: ch.title,
          content: '',
          status: 'error',
          errorMessage: '模拟断线',
          createdAt: now,
          updatedAt: now,
        };
      });
      // Next mock call returns <<<OUTLINE_JSON>>>...<<<PART_1>>>
      callIdx = 0; // reset to reuse callIdx===1 outline+part1 response
      const retryText = await (
        await fetch(`${env.baseUrl}/api/books/${book2.id}/chapters/${ch2Id}/nodes/n_failed_root/retry`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({}),
        })
      ).text();
      const retryEvents = parseSseText(retryText);
      expect(retryEvents.some((e) => e.type === 'outline')).toBe(true);
      const afterRetry2 = (await env.bookStore.getBook(book2.id))!.chapters[0]!;
      expect(afterRetry2.outline?.parts).toHaveLength(3);
      expect(afterRetry2.nodes.n_failed_root?.outlinePartId).toBe('part_1');
      expect(afterRetry2.nodes.n_failed_root?.content).not.toContain('<<<OUTLINE_JSON>>>');
      expect(afterRetry2.nodes.n_failed_root?.content).toContain('第 1 节核心讲授');

      // 8d. Legacy chapter 1-click continue-mainline retrofits syllabus onto existing mainline while keeping sibling user fork untouched
      const legacyBook = await env.bookStore.createBook({
        title: '老章节无提纲续讲验证',
        overview: '验证历史已生成章节点击继续生成下一节时自动补齐提纲并直接续讲',
        learningMode: 'deep',
        chapters: [{ title: '把计分规则写成函数', summary: '把计分规则封装成函数并处理边界', keyConcepts: ['func', 'return'] }],
      });
      const legChId = legacyBook.chapters[0]!.id;
      await env.bookStore.mutateBook(legacyBook.id, (cur) => {
        const ch = cur.chapters[0]!;
        const now = new Date().toISOString();
        ch.status = 'ready';
        ch.rootNodeId = 'leg_root';
        ch.nodes = {
          leg_root: {
            id: 'leg_root',
            parentId: null,
            childrenIds: ['leg_cont', 'leg_fork'],
            kind: 'lecture',
            title: '把计分规则写成函数',
            content: '已讲完函数基本声明。',
            status: 'ready',
            createdAt: now,
            updatedAt: now,
          },
          leg_cont: {
            id: 'leg_cont',
            parentId: 'leg_root',
            childrenIds: [],
            kind: 'followup',
            title: '继续讲解',
            question: '继续讲解',
            content: '已讲完返回值怎么接收。',
            status: 'ready',
            createdAt: now,
            updatedAt: now,
          },
          leg_fork: {
            id: 'leg_fork',
            parentId: 'leg_root',
            childrenIds: [],
            kind: 'trunk',
            title: '衍生规则高级运用',
            question: '我想探索衍生机制和高级运用',
            content: '用户自建分支内容。',
            status: 'ready',
            createdAt: now,
            updatedAt: now,
          },
        };
      });

      callIdx = 0; // next response returns 3 parts outline + Part 1 body -> becomes parts 3..5 after [leg_root, leg_cont]
      const legContText = await (
        await fetch(`${env.baseUrl}/api/books/${legacyBook.id}/chapters/${legChId}/continue-mainline`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify({ parentNodeId: 'leg_cont' }),
        })
      ).text();
      const legEvents = parseSseText(legContText);
      const legOutlineEvt = legEvents.find((e) => e.type === 'outline');
      const legDoneEvt = legEvents.find((e) => e.type === 'done');
      expect(legOutlineEvt).toBeDefined();
      expect(legDoneEvt).toBeDefined();

      const afterLegacy = (await env.bookStore.getBook(legacyBook.id))!.chapters[0]!;
      expect(afterLegacy.outline?.parts.length).toBe(5);
      expect(afterLegacy.nodes.leg_root?.outlinePartId).toBe('part_1');
      expect(afterLegacy.nodes.leg_cont?.outlinePartId).toBe('part_2');
      expect(afterLegacy.nodes[legDoneEvt!.nodeId]?.outlinePartId).toBe('part_3');
      // User fork MUST remain clean with no outlinePartId!
      expect(afterLegacy.nodes.leg_fork?.outlinePartId).toBeUndefined();
      expect(afterLegacy.nodes[legDoneEvt!.nodeId]?.content).not.toContain('<<<OUTLINE_JSON>>>');
    } finally {
      await env.close();
    }
  });

  describe('重写保护', () => {
    const plan = (title: string) => '<<<OUTLINE_JSON>>>\n' +
      JSON.stringify({ parts: [{ title }, { title: '后续' }] }) + '\n<<<PART_1>>>\n';

    async function setup(fetchImpl: typeof fetch) {
      const env = await startTestServer(fetchImpl);
      const book = await env.bookStore.createBook({
        title: '测试', overview: '重写', chapters: [{ title: '章节', summary: '简介', keyConcepts: [] }],
      });
      const chapterId = book.chapters[0]!.id;
      const request = (path: string, body: object = {}, signal?: AbortSignal) =>
        fetch(`${env.baseUrl}/api/books/${book.id}/chapters/${chapterId}/${path}`, {
          method: 'POST', headers: { 'content-type': 'application/json', origin: env.baseUrl },
          body: JSON.stringify(body), signal,
        });
      const post = async (path: string, body?: object) => parseSseText(await (await request(path, body)).text());
      const read = async (store = env.bookStore) => (await store.getBook(book.id))!.chapters[0]!;
      return { ...env, id: book.id, chapterId, request, post, read };
    }

    it('整章、指定节、节点重试中断后都保留原稿、提纲和元数据，重开仍然一致', async () => {
      let drop = false;
      const env = await setup(async () => drop
        ? createSseResponse([plan('无效新提纲'), '废稿'], { dropBeforeDone: true })
        : createSseResponse([plan('第一节'), '首稿']));
      let original: Book['chapters'][number];
      try {
        const root = (await env.post('generate')).find(e => e.type === 'done')!.nodeId;
        await env.bookStore.mutateBook(env.id, book => {
          const node = book.chapters[0]!.nodes[root]!;
          node.mastery = 'mastered';
          node.usage = { outputTokens: 12 };
          node.feynman = { userExplanation: '复述', passed: true, feedback: '对', checkedAt: book.createdAt };
          node.citations = [{ tag: 'S1:p2', sourceId: 's', sourceIndex: 1, sourceKind: 'text', sourceTitle: '资料', snippet: '例' }];
        });
        original = await env.read();
        drop = true;
        for (const path of ['generate', 'parts/part_1/generate', `nodes/${root}/retry`]) {
          const events = await env.post(path, { regenerate: true });
          expect(await env.read()).toEqual(original);
          expect(events.at(-1)).toMatchObject({ type: 'error', node: original.nodes[root], chapterStatus: 'ready' });
        }
      } finally {
        await env.close();
      }
      const reopened = new BookStore(env.dataDir);
      try {
        expect(await env.read(reopened)).toEqual(original);
      } finally {
        reopened.close();
      }
    });

    it.each(['   ', '[S99:p1]', '<<<PART_1>>>', '<<<OUTLINE_JSON>>>{"parts":[{"title":"空章"}]}', plan('空章')])(
      '去掉提纲和无效引用后无正文不能完成或替换原稿 %s', async empty => {
        let text = empty;
        const env = await setup(async () => createSseResponse([text]));
        try {
          expect((await env.post('generate')).at(-1)?.type).toBe('error');
          expect((await env.read()).status).toBe('error');
          text = plan('有效提纲') + '正文';
          await env.post('generate', { regenerate: true });
          const original = await env.read();
          expect(original.status).toBe('ready');
          text = empty;
          expect((await env.post('generate', { regenerate: true })).at(-1)?.type).toBe('error');
          expect(await env.read()).toEqual(original);
        } finally {
          await env.close();
        }
      },
    );

    it('重写成功删除未使用的旧提纲', async () => {
      let text = plan('第一节') + '首稿';
      const env = await setup(async () => createSseResponse([text]));
      try {
        const root = (await env.post('generate')).find(e => e.type === 'done')!.nodeId;
        text = '新版单节';
        const rewritten = (await env.post('generate', { regenerate: true })).at(-1);
        expect((await env.read()).outline).toBeUndefined();
        expect(rewritten).toMatchObject({ type: 'done', outline: null, node: { content: text } });
        expect((await env.read()).nodes[root]!.outlinePartId).toBeUndefined();
        await env.bookStore.updateNode(env.id, env.chapterId, root, { title: '读者自定标题', mastery: 'mastered' });
        text = plan('重新规划') + '有效新稿';
        await env.post('generate', { regenerate: true });
        const saved = await env.read();
        expect(saved.outline?.parts[0]).toMatchObject({ title: '重新规划', nodeId: root });
        expect(saved.nodes[root]).toMatchObject({
          title: '读者自定标题', content: '有效新稿', outlinePartId: 'part_1', mastery: 'mastered',
        });
      } finally {
        await env.close();
      }
    });

    it('有后续小节则保留关联，发散问题和后代不进入主线', async () => {
      let text = plan('第一节') + '首稿';
      let prompt = '';
      const env = await setup(async (_input, init) => {
        prompt = String(init?.body);
        return createSseResponse([text]);
      });
      try {
        const root = (await env.post('generate')).find(e => e.type === 'done')!.nodeId;
        await env.bookStore.addBookSource(env.id, { kind: 'text', title: '未注入的资料', content: '资料正文' });
        text = '回答 [S1]';
        const ask = async (parent: string, question: string, branchStyle = 'child') =>
          (await env.post(`nodes/${parent}/ask`, { role: 'leaf', branchStyle, question })).find(e => e.type === 'done')!.nodeId;
        const divergent = await ask(root, '发散问题', 'divergent');
        expect((await env.read()).nodes[divergent]).toMatchObject({ content: '回答', citations: [] });
        await ask(divergent, '发散下的普通提问');
        await ask(root, '普通问题');
        text = '第二节';
        const second = (await env.post('parts/part_2/generate')).find(e => e.type === 'done')!.nodeId;
        expect(prompt).toContain('普通问题');
        expect(prompt).not.toContain('发散问题');
        expect(prompt).not.toContain('发散下的普通提问');
        const original = await env.read();
        text = '仅改首节';
        await env.post('generate', { regenerate: true });
        const saved = await env.read();
        expect(saved.outline).toEqual(original.outline);
        expect(saved.nodes[second]).toEqual(original.nodes[second]);
        expect(saved.nodes[root]).toMatchObject({ content: text, outlinePartId: 'part_1' });
      } finally {
        await env.close();
      }
    });

    it('资料准备出错、模型一直没有回包都释放生成编号，迟到回复无效', async () => {
      const { vi } = await import('vitest');
      const pending = Promise.withResolvers<Response>();
      const started = Promise.withResolvers<void>();
      let slow = false;
      const env = await setup(async () => {
        if (!slow) return createSseResponse(['首稿']);
        started.resolve();
        return pending.promise;
      });
      try {
        const root = (await env.post('generate')).find(e => e.type === 'done')!.nodeId;
        const original = await env.read();
        vi.spyOn(env.bookStore.reviewEngine, 'getCrossBookProfile').mockImplementationOnce(() => { throw new Error('准备失败'); });
        const path = `nodes/${root}/retry`;
        expect((await env.request(path)).status).toBe(400);
        expect(await env.read()).toEqual(original);
        slow = true;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const result = env.post(path);
        await started.promise;
        vi.advanceTimersByTime(180_000);
        vi.useRealTimers();
        expect((await result).at(-1)).toMatchObject({ type: 'error', code: 'timeout', node: original.nodes[root] });
        pending.resolve(createSseResponse(['迟到']));
        expect(await env.read()).toEqual(original);
      } finally {
        vi.useRealTimers();
        vi.restoreAllMocks();
        pending.resolve(createSseResponse(['结束']));
        await env.close();
      }
    });

    it('首次中断的片段在重试再次中断时不被清空，分节和旁支重写同样保护', async () => {
      let drop = false;
      let text = plan('开头') + '首节';
      const env = await setup(async () => createSseResponse([text], { dropBeforeDone: drop }));
      try {
        const root = (await env.post('generate')).find(e => e.type === 'done')!.nodeId;
        text = '第二节';
        await env.post('parts/part_2/generate');
        text = '旁支片段';
        drop = true;
        const leaf = (await env.post(`nodes/${root}/ask`, { role: 'leaf', question: '普通疑问' })).at(-1)!.nodeId!;
        const original = await env.read();
        expect(original.nodes[leaf]).toMatchObject({ status: 'error', content: text });
        text = '废稿';
        for (const path of [`nodes/${leaf}/retry`, 'parts/part_2/generate']) {
          expect((await env.post(path, { regenerate: true })).at(-1)?.type).toBe('error');
          expect(await env.read()).toEqual(original);
        }
      } finally {
        await env.close();
      }
    });

    it.each(['重启', '并发重试', '并发续讲', '中断', '取消'])(
      '重写时仍可读原稿，%s和迟到的检查点不丢改名、掌握状态和新分支', async action => {
        const pending = Promise.withResolvers<Response>();
        const started = Promise.withResolvers<void>();
        let slow = false;
        let text = plan('首节') + '原文';
        const env = await setup(async () => {
          if (!slow) return createSseResponse([text]);
          started.resolve();
          return pending.promise;
        });
        try {
          const root = (await env.post('generate')).find(e => e.type === 'done')!.nodeId;
          const ctrl = new AbortController();
          slow = true;
          const response = env.request('generate', { regenerate: true }, ctrl.signal)
            .then(r => r.text()).catch(e => { if (!ctrl.signal.aborted) throw e; });
          await started.promise;
          slow = false;
          const token = (await env.read()).nodes[root]!.generationToken!;
          expect(token).toBeTruthy();
          const checkpoint = () => env.bookStore.checkpointStreamingNode(env.id, env.chapterId, root, token, '废稿');
          expect(await checkpoint()).toBe(false);
          await env.bookStore.updateNode(env.id, env.chapterId, root, { title: '个人标题', mastery: 'mastered' });
          text = '新回答';
          const branch = (await env.post(`nodes/${root}/ask`, { role: 'leaf', question: '新分支' }))
            .find(e => e.type === 'done')!.nodeId;
          const expected = { title: '个人标题', mastery: 'mastered', childrenIds: [branch], status: 'ready', content: '原文' };
          expect((await env.read()).nodes[root]).toMatchObject(expected);
          if (action === '重启') {
            const reopened = new BookStore(env.dataDir);
            try {
              const saved = await env.read(reopened);
              expect(saved.nodes[root]).toMatchObject(expected);
              expect(saved.nodes[root]?.generationToken).toBeUndefined();
            } finally {
              reopened.close();
            }
          } else if (action === '并发重试') {
            text = '新稿';
            await env.post(`nodes/${root}/retry`);
            expected.content = text;
          } else if (action === '并发续讲') {
            const nextPart = (await env.post('parts/part_2/generate')).find(e => e.type === 'done')!.nodeId;
            expected.childrenIds.unshift(nextPart);
          } else if (action === '取消') {
            ctrl.abort();
            await response;
            await expect.poll(async () => (await env.read()).nodes[root]?.generationToken).toBeUndefined();
          }
          pending.resolve(createSseResponse([plan('过时提纲'), '迟到正文'], { dropBeforeDone: action === '中断' }));
          await response;
          expect(await checkpoint()).toBe(false);
          const saved = await env.read();
          expect(saved.nodes[root]).toMatchObject(expected);
          expect(saved.nodes[root]?.generationToken).toBeUndefined();
          expect(saved.nodes[branch]?.content).toBe('新回答');
          expect(saved.outline?.parts[0]?.title).toBe('首节');
          if (action === '并发续讲') expect(saved.outline?.parts[1]?.nodeId).toBe(expected.childrenIds[0]);
        } finally {
          pending.resolve(createSseResponse(['迟到']));
          await env.close();
        }
      },
    );
  });

  it('长划词、长题干和长解析完整保存，拒绝越界选项与失效节点，换档后旧页面不能更新长期卡', async () => {
    const env = await startTestServer(async () => { throw new Error('答题不应调用模型'); });
    try {
      const book = await env.bookStore.createBook({
        title: '长题', overview: '', chapters: [{ title: '练习', summary: '', keyConcepts: [] }],
      });
      const chapterId = book.chapters[0]!.id;
      await env.bookStore.mutateBook(book.id, b => {
        const chapter = b.chapters[0]!;
        chapter.rootNodeId = 'main';
        chapter.nodes.main = {
          id: 'main', kind: 'lecture', parentId: null, childrenIds: [], status: 'ready',
          title: '例题', content: '正文', createdAt: b.createdAt, updatedAt: b.updatedAt,
        };
      });
      const url = `${env.baseUrl}/api/books/${book.id}/quiz-attempts`;
      const body = {
        chapterId, nodeId: 'main', concept: '划词'.repeat(400), selectedIndex: 0,
        ...questionFixture('题干'.repeat(400), ['甲', '乙'.repeat(500)], 1, '完整推导'.repeat(1000)),
      };
      await env.bookStore.mutateBook(book.id, b => { b.chapters[0]!.nodes.main!.content += quizMarkdown(body); });
      const submit = (payload: typeof body) => fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: env.baseUrl },
        body: JSON.stringify(payload),
      });
      expect((await submit(body)).status).toBe(201);
      expect((await submit({ ...body, nodeId: 'expired' })).status).toBe(404);
      expect((await submit({ ...body, selectedIndex: 2 })).status).toBe(400);
      expect((await submit({ ...body, correctIndex: 2 })).status).toBe(400);
      expect(await (await fetch(url)).json()).toMatchObject({
        attempts: [{ questionText: body.questionText, isCorrect: false }],
      });
      const cards = env.bookStore.reviewEngine.getDueSummary().cards;
      expect(cards).toMatchObject([{
        concept: body.concept.slice(0, 80),
        prompt: { question: body.questionText, options: body.options, explanation: body.explanation },
      }]);
      const headers = { 'content-type': 'application/json', origin: env.baseUrl };
      const switched = await fetch(`${env.baseUrl}/api/books/${book.id}/learning-mode`, {
        method: 'PATCH', headers, body: JSON.stringify({ learningMode: 'review' }),
      });
      expect(switched.status).toBe(200);
      const stale = { ...body, learningMode: 'deep', reviewSkipped: false };
      expect((await submit(stale)).ok).toBe(false);
      const rating = await fetch(`${env.baseUrl}/api/review/${cards[0]!.id}/rate`, {
        method: 'POST', headers, body: JSON.stringify({ rating: 3 }),
      });
      expect(rating.status).toBe(404);
      expect(await (await fetch(`${env.baseUrl}/api/books/${book.id}/export.json`)).json()).toMatchObject({
        quizAttempts: [{ isCorrect: false }],
        reviewCards: [{ id: cards[0]!.id, lapses: 1, lastRatedAt: null }],
      });
    } finally {
      await env.close();
    }
  });

  it('旧客户端未确认范围、确认后下级新增或改写都不能删除，重新确认后只删除目标分支', async () => {
    const env = await startTestServer(async () => { throw new Error('删除无需模型'); });
    try {
      const book = await env.bookStore.createBook({
        title: '课程', overview: '', chapters: [{ title: '示例', summary: '', keyConcepts: [] }],
      });
      const { book: saved } = await env.bookStore.mutateBook(book.id, b => {
        const chapter = b.chapters[0]!;
        chapter.rootNodeId = 'root';
        const common = { content: '正文', status: 'ready' as const, createdAt: b.createdAt, updatedAt: b.createdAt };
        chapter.nodes = {
          root: { ...common, id: 'root', kind: 'lecture', title: '主讲', parentId: null, childrenIds: ['a'] },
          a: { ...common, id: 'a', kind: 'leaf', title: '追问', parentId: 'root', childrenIds: ['b'] },
          b: { ...common, id: 'b', kind: 'leaf', title: '再问', parentId: 'a', childrenIds: [] },
        };
      });
      const chapter = saved.chapters[0]!;
      const url = `${env.baseUrl}/api/books/${book.id}/chapters/${chapter.id}/nodes/`;
      const response = await fetch(url + 'a', { method: 'DELETE', headers: { origin: env.baseUrl } });
      expect(response.status).toBe(400);
      const remove = (body: unknown, target = 'a') => fetch(url + target, {
        method: 'DELETE', headers: { origin: env.baseUrl, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const version = await deletionVersion(deletionScope(chapter, 'a').snapshot);
      expect((await remove({ version })).status).toBe(400);
      expect((await remove({ confirmed: true })).status).toBe(400);
      expect((await remove({ confirmed: false, version })).status).toBe(400);
      expect((await remove({ confirmed: true, version }, 'root')).status).toBe(400);
      expect((await remove({ confirmed: true, version }, 'b')).status).toBe(400);
      expect(await env.bookStore.getBook(book.id)).toEqual(saved);
      const { book: edited } = await env.bookStore.mutateBook(book.id, b => {
        b.chapters[0]!.nodes.b!.content = '新正文';
      });
      expect((await remove({ confirmed: true, version })).status).toBe(400);
      expect(await env.bookStore.getBook(book.id)).toEqual(edited);
      const editedVersion = await deletionVersion(deletionScope(edited.chapters[0]!, 'a').snapshot);
      const { book: expanded } = await env.bookStore.mutateBook(book.id, b => {
        const nodes = b.chapters[0]!.nodes;
        nodes.c = { ...nodes.b!, id: 'c', parentId: 'b', title: '新增追问', childrenIds: [] };
        nodes.b!.childrenIds.push('c');
      });
      expect((await remove({ confirmed: true, version: editedVersion })).status).toBe(400);
      expect(await env.bookStore.getBook(book.id)).toEqual(expanded);
      const latest = await deletionVersion(deletionScope(expanded.chapters[0]!, 'a').snapshot);
      const success = await remove({ confirmed: true, version: latest });
      expect(success.status).toBe(200);
      expect(await success.json()).toMatchObject({ deletedIds: ['a', 'b', 'c'] });
      expect((await env.bookStore.getBook(book.id))!.chapters[0]!.nodes).toEqual({
        root: { ...chapter.nodes.root!, childrenIds: [] },
      });
    } finally {
      await env.close();
    }
  });

  it('完整 JSON 备份包含答题和复习进度，可通过书架恢复为独立的新书', async () => {
    const env = await startTestServer(async () => { throw new Error('恢复备份不应调用模型'); });
    try {
      const book = await env.bookStore.createBook({
        title: '备份回归', overview: '', chapters: [{ title: '第一章', summary: '', keyConcepts: [] }],
      });
      const chapterId = book.chapters[0]!.id;
      await env.bookStore.mutateBook(book.id, current => {
        const chapter = current.chapters[0]!;
        chapter.rootNodeId = 'root';
        chapter.status = 'ready';
        chapter.nodes.root = {
          id: 'root', parentId: null, childrenIds: [], kind: 'lecture', title: '第一讲', content: '测试正文',
          status: 'ready', createdAt: book.createdAt, updatedAt: book.updatedAt,
        };
      });
      const question = questionFixture('选哪一个？', ['甲', '乙'], 1);
      await env.bookStore.mutateBook(book.id, b => { b.chapters[0]!.nodes.root!.content += quizMarkdown(question); });
      await env.bookStore.saveQuizAttempt({ bookId: book.id, chapterId, nodeId: 'root', selectedIndex: 0, ...question });
      const exported = await fetch(`${env.baseUrl}/api/books/${book.id}/export.json`);
      expect(exported.status).toBe(200);
      const body = await exported.text();
      expect(JSON.parse(body)).toMatchObject({
        id: book.id, backupVersion: 1, quizAttempts: [{ isCorrect: false }], reviewCards: [{ cardType: 'quiz' }],
      });
      const restore = (origin: string, data = body) => fetch(`${env.baseUrl}/api/books/restore`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin }, body: data,
      });
      expect((await restore('https://other.example')).status).toBe(403);
      expect((await restore(env.baseUrl, '{')).status).toBe(400);
      // 仅发超限文件的请求头，验证服务端会在接收整个文件之前明确提示整库方案。
      const { request } = await import('node:http');
      const oversized = await new Promise<{ status?: number; text: string }>((resolve, reject) => {
        const req = request(env.baseUrl + '/api/books/restore', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': 256 * 1024 * 1024 + 1, connection: 'close' },
        }, res => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { text += chunk; });
          res.on('end', () => resolve({ status: res.statusCode, text }));
        });
        req.on('error', reject);
        req.end();
      });
      expect(oversized.status).toBe(413);
      expect(oversized.text).toContain('复制整个 data 文件夹');
      const response = await restore(env.baseUrl);
      expect(response.status).toBe(201);
      const restored = (await response.json() as { book: Book }).book;
      expect(restored.id).not.toBe(book.id);
      expect(restored.chapters[0]!.nodes.root?.content).toBe('测试正文' + quizMarkdown(question));
      expect(await env.bookStore.listQuizAttempts(restored.id)).toHaveLength(1);
      expect(env.bookStore.reviewEngine.getDueSummary({ bookId: restored.id }).totalCards).toBe(1);
      expect(await env.bookStore.listBooks()).toHaveLength(2);
    } finally {
      await env.close();
    }
  });

  it('目录接口拒绝旧请求漏章、空格标题和不完整确认，整章删除需匹配明确确认的范围', async () => {
    const env = await startTestServer(async () => { throw new Error('手调目录无需模型'); });
    try {
      const book = await env.bookStore.createBook({
        title: '课程', overview: '', chapters: ['保留', '删除'].map(title => ({ title, summary: '', keyConcepts: [] })),
      });
      const { book: opened } = await env.bookStore.mutateBook(book.id, b => {
        const ch = b.chapters[1]!;
        ch.rootNodeId = 'root';
        ch.nodes.root = { id: 'root', parentId: null, childrenIds: [], kind: 'lecture', title: '主讲',
          status: 'ready', content: '整章内容', createdAt: b.createdAt, updatedAt: b.createdAt };
      });
      const patch = (body: unknown) => fetch(`${env.baseUrl}/api/books/${book.id}/outline`, {
        method: 'PATCH', headers: { origin: env.baseUrl, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const kept = opened.chapters[0]!;
      const removed = opened.chapters[1]!;
      const baseOutline = outlineSnapshot(opened);
      const version = await deletionVersion(deletionScope(removed).snapshot);
      const confirmation = { id: removed.id, version, confirmed: true };
      const edit = { title: '新书名', chapters: [kept] };
      for (const body of [
        edit, { ...edit, baseOutline }, { ...edit, deleteChapters: [confirmation] },
        { ...edit, baseOutline, deleteChapters: [{ id: removed.id, version }] },
        { ...edit, baseOutline, deleteChapters: [{ ...confirmation, id: kept.id }] },
        { baseOutline, chapters: [kept, { ...removed, title: '　 ' }] },
      ]) {
        expect((await patch(body)).status).toBe(400);
      }
      expect(await env.bookStore.getBook(book.id)).toEqual(opened);
      expect((await patch({ ...edit, baseOutline, deleteChapters: [confirmation] })).status).toBe(200);
      const result = await env.bookStore.getBook(book.id);
      expect(result!.title).toBe('新书名');
      expect(result!.chapters.map(ch => ch.id)).toEqual([kept.id]);
    } finally {
      await env.close();
    }
  });

  it('自动调纲期间新增章节用完余量时不返回成功、不写入方案或摸底记录', async () => {
    const env = await startTestServer(async () => {
      await env.bookStore.adaptOutlineNonDestructive(book.id, { inserts: [{ title: '并行新增', summary: '' }] });
      return createSseResponse([JSON.stringify({
        summary: '已补章', overview: '误写入', inserts: [{ title: '已无位置', summary: '' }],
      })]);
    });
    const book = await env.bookStore.createBook({
      title: '课程', overview: '原简介',
      chapters: Array.from({ length: MAX_CHAPTERS_PER_BOOK - 1 }, (_, i) => ({ title: `第${i + 1}章`, summary: '', keyConcepts: [] })),
    });
    try {
      const res = await fetch(`${env.baseUrl}/api/books/${book.id}/outline/adapt`, {
        method: 'POST', headers: { origin: env.baseUrl, 'content-type': 'application/json' },
        body: JSON.stringify({
          questions: [{ id: 'q', question: '问题', topicTag: '主题', options: ['是', '否'] }],
          diagnosticAnswers: [{ questionId: 'q', question: '问题', topicTag: '主题', selectedIndex: 0, selectedText: '是' }],
        }),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { message: expect.stringContaining('最多') } });
      const current = (await env.bookStore.getBook(book.id))!;
      expect(current.diagnostic).toBeUndefined();
      expect(current.overview).toBe(book.overview);
      expect(current.chapters.at(-1)?.title).toBe('并行新增');
    } finally {
      await env.close();
    }
  });

  it('模型调纲尚未返回时，读者在别处改过的标题不会被旧方案覆盖', async () => {
    const env = await startTestServer(async () => {
      const current = (await env.bookStore.listBooks())[0]!;
      const book = (await env.bookStore.getBook(current.id))!;
      await env.bookStore.updateOutline(current.id, { baseOutline: outlineSnapshot(book), title:'人工改名' });
      return createSseResponse([JSON.stringify({
        summary: '过期', overview: '错误覆盖', updates:[{id:book.chapters[0]!.id,title:'错误改名'}],
      })]);
    });
    const book = await env.bookStore.createBook({ title:'课程', overview:'原简介',
      chapters:[{title:'原章',summary:'',keyConcepts:[]}] });
    try {
      const res = await fetch(`${env.baseUrl}/api/books/${book.id}/outline/adapt`, {
        method: 'POST', headers: { origin: env.baseUrl, 'content-type':'application/json' },
        body: JSON.stringify({ userNote:'调整目录' }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toMatch(/目录已变化/);
      expect(await env.bookStore.getBook(book.id)).toMatchObject({title:'人工改名',overview:'原简介',chapters:[{title:'原章'}]});
    } finally { await env.close(); }
  });

  it('混合批次包括大于 25 MiB 的 PDF、带备注的课件与普通讲义，末份仍能定位到原页', async () => {
    const env = await startTestServer(async () => { throw new Error('手工分章不应调用模型'); });
    try {
      let draftId = '';
      const ids: string[] = [];
      const slides = new Uint8Array(zipFiles(pptxFixtureFiles()));
      for (let i = 1; i <= 300; i++) {
        const format = i % 3 === 0 ? 'pdf' : i % 3 === 2 ? 'pptx' : 'text';
        const bytes = format === 'pptx' ? slides : format === 'pdf'
          ? new Uint8Array(smallPdf('BT /F1 12 Tf 40 600 Td (Atmospheric mechanics paper' + i + ') Tj ET' +
             (i === 3 ? ' '.repeat(25 * 1024 * 1024) : '')))
          : '动量与质量守恒的公式推导，第' + i + '讲。';
        const response = await fetch(env.baseUrl + '/api/source-drafts/' + format, {
          method: 'POST', body: bytes, headers: {
            origin: env.baseUrl, 'content-type':'application/octet-stream',
            'x-file-name': encodeURIComponent('讲义' + i + '.' + format),
            ...(draftId ? { 'x-source-draft': draftId } : {}),
          },
        });
        const result = await response.json();
        expect(response.status, '第' + i + '份 ' + (result.error?.message ?? '')).toBe(201);
        expect(result.source).not.toHaveProperty('content');
        ids.push(result.source.id);
        draftId = result.draftId;
      }
      const create = await fetch(env.baseUrl + '/api/books', {
        method:'POST', headers:{ origin:env.baseUrl, 'content-type':'application/json' },
        body:JSON.stringify({title:'课内复习', learningMode:'review', sourceDraft:{id:draftId,sourceIds:ids},
          chapters:[{title:'课程',summary:'全部资料',sourceRefs:['S299','S300']}]}),
      });
      expect(create.status).toBe(201);
      const { book } = await create.json();
      expect(book.sources).toHaveLength(300);
      expect(book.chapters[0].sourceRefs).toEqual(ids.slice(-2));
      expect(book.sources[298].originalPptxBytes).toBe(slides.length);
      expect(book.sources[299].originalPdfBytes).toBeGreaterThan(0);
      expect((await env.bookStore.getBookSource(book.id, ids[2]!))?.content).toContain('paper3');
      expect((await env.bookStore.getBookSource(book.id, ids[298]!))?.content).toContain('先验证单位');
      const result = await env.bookStore.groundSources(book, 'paper300', 18_000, book.chapters[0].sourceRefs);
      expect(result.citations).toEqual(expect.arrayContaining([expect.objectContaining({
        sourceId:ids[299],tag:'S300:p1',pageNum:1,
      })]));
      expect(result.promptText).toContain('paper300');
    } finally { await env.close(); }
  }, 30_000);

  it('复习档 300 份资料超过 16 MiB，单书备份仍可经 HTTP 恢复、检索、导出', async () => {
    const env = await startTestServer(async () => { throw new Error('恢复备份不应联网'); });
    try {
      const book = await env.bookStore.createBook({
        title: '大资料备份', learningMode: 'review', overview: '',
        chapters: [{ title: '课件', summary: '', keyConcepts: [] }],
      });
      const sources = Array.from({ length: 300 }, (_, i) => {
        const content = '课件'.repeat(10_000) + ' token' + i;
        return {
          id: 'src_' + i, title: '课件 ' + i, kind: 'file', content, charCount: content.length,
          provenance: 'user', addedAt: book.createdAt,
        };
      });
      book.chapters[0]!.sourceRefs = ['src_299'];
      const file = new Blob([JSON.stringify({ ...book, sources, backupVersion: 1, quizAttempts: [], reviewCards: [] })]);
      expect(file.size).toBeGreaterThan(16 * 1024 * 1024);
      const response = await fetch(env.baseUrl + '/api/books/restore', {
        method: 'POST', headers: { 'content-type': 'application/json', origin: env.baseUrl }, body: file,
      });
      expect(response.status).toBe(201);
      const { book: copy } = await response.json() as { book: Book };
      expect(copy.id).not.toBe(book.id);
      expect(await env.bookStore.searchSourceChunks(copy.id, 'token299')).toHaveLength(1);
      const downloaded = await fetch(`${env.baseUrl}/api/books/${copy.id}/export.json`);
      expect(downloaded.status).toBe(200);
      expect(Number(downloaded.headers.get('content-length'))).toBeGreaterThan(16 * 1024 * 1024);
      const snapshot = await downloaded.json() as Book;
      expect(snapshot.chapters[0]!.sourceRefs).toEqual(['src_299']);
      expect(snapshot.sources).toEqual(sources);
    } finally {
      await env.close();
    }
  }, 30_000);
});
