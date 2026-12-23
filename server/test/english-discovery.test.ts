import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { readCodexConversation } from '../src/ai/codex-reader.js';
import { withConcepts } from '../src/ai/generation-privacy.js';
import { discoverAuthoritativeSources } from '../src/ai/source-discovery.js';
import { buildOutlineCorpusDigest } from '../src/ai/source-skeleton.js';
import { checkRelease } from '../src/http/update-release.js';
import { mountUpdates } from '../src/http/updates.js';
import { withUiLanguage } from '../src/languages.js';
import type { Language } from '../src/shared/language.js';
import type { UpdateStatus } from '../src/shared/updates.js';

const english = { explanationLanguage: 'en' } as const;
const original = { title: '原题选讲', content: '例题 3 求下列方程的解。'.repeat(30), pageCount: 3 };
const webFetcher = async (origin: string) => ({ ...original, origin });
const fetchImpl = async () => Response.json({});

it('资料分类和建议跟书本语言，标题、原文、顺序和查找范围保持不变', async () => {
  const supplementalSearch = vi.fn(async () => ['https://arxiv.org/pdf/1234.56789', 'https://example.edu/course']);
  const params = { title: 'Python', webFetcher, fetchImpl, supplementalSearch, primaryOnly: true };
  const [en, zh] = await Promise.all([
    withUiLanguage('zh-CN', () => discoverAuthoritativeSources({ ...params, ...english })),
    withUiLanguage('en', () => discoverAuthoritativeSources(params)),
  ]);
  expect(en.referenceAnchors[0]?.role).toContain('Python 3 syntax');
  expect(zh.referenceAnchors[0]?.role).toContain('核心语法');
  expect(en.candidates.map(item => item.authorityLabel)).toEqual([
    'Official documentation', 'Open university course', 'Open-access paper',
  ]);
  expect(en.candidates.map(({ authorityLabel, ...rest }) => rest))
    .toEqual(zh.candidates.map(({ authorityLabel, ...rest }) => rest));
  expect(en.candidates[0]).toMatchObject(original);
  expect(supplementalSearch.mock.calls).toEqual([['Python', expect.any(AbortSignal)], ['Python', expect.any(AbortSignal)]]);
});

it('读者的参照不外发，建议说明用讲解语言，错误提示用界面语言', async () => {
  const preferredReference = '读者指定的课程 · 第一至三讲';
  const streamText = vi.fn(async () => ({ text: '{}', modelUsed: 'fixture', providerUsed: 'api-key' as const }));
  const supplementalSearch = async () => { throw new Error('private upstream details'); };
  const params = { title: 'Test topic', preferredReference, primaryOnly: true, supplementalSearch, fetchImpl, webFetcher, aiProvider: { streamText } };
  const en = await discoverAuthoritativeSources({ ...params, ...english });
  expect(streamText).toHaveBeenCalledWith(expect.objectContaining({
    instructions: expect.stringContaining('Teach in English'),
    messages: [{ role: 'user', content: JSON.stringify({ title: params.title }) }],
  }));
  expect(JSON.stringify(streamText.mock.calls)).not.toContain(preferredReference);
  expect(en.referenceAnchors[0]).toMatchObject({ name: preferredReference, role: expect.stringContaining('chosen reference') });
  expect(en.notice).toContain('搜索服务');
  const zh = await withUiLanguage('en', () => discoverAuthoritativeSources(params));
  expect(zh.referenceAnchors[0]?.role).toContain('读者指定');
  expect(zh.notice).toContain('search service');
  expect(zh.notice).not.toContain('private');
});

it('资料编号、讲师原话与概念名按原文保留，英文提示不改用户输入', () => {
  const slides = {
    title: '原始标题', content: '<!-- page:1 -->\n## 原始小节\n> **讲师备注**\n> 原话不改',
    meta: { slideCount: 1 },
  };
  const digest = buildOutlineCorpusDigest([slides], english);
  expect(digest).toContain('[S1] 原始标题 (PPTX 1 slide, Provided by the reader)');
  expect(digest).toContain('p.1 原始小节 · Speaker notes — 原话不改');
  const concepts = { ticket: 't'.repeat(64), sourceId: 'other', labels: ['线性变换'] };
  const question = { role: 'user' as const, content: '原问题' };
  const message = withConcepts([question], concepts, english)[0]!;
  expect(question.content).toBe('原问题');
  expect(message.content).toMatch(/^原问题\nUse .*analogies.*evidence\.\n\["线性变换"\]$/);
  expect(withUiLanguage('en', () => withConcepts([question], concepts))[0]?.content).toContain('不能作为资料证据');
});

it('读取错误在每次请求内决定语言，不回显输入', async () => {
  const invalid = 'private-invalid-id';
  const failure = () => readCodexConversation(invalid);
  await expect(withUiLanguage('en', failure)).rejects.toThrow(/valid Codex conversation ID/);
  await expect(failure()).rejects.toThrow(/对话编号/);
  await expect(withUiLanguage('en', failure)).rejects.not.toThrow(invalid);
});

const release = { tag_name: 'v1.0.0', draft: false, prerelease: false, assets: [] };

it('同时检查与读取缓存只取一次发布说明，各请求分别选语言且只返回纯文本', async () => {
  const body = '新版**功能**\n\n### English\n\nNew **features**. [Details](https://example.invalid)\n\n<script>ignore()</script>';
  const fetch = vi.fn(async () => Response.json({ ...release, body }));
  const app = express();
  mountUpdates(app, { version: '0.5.0', fetch });
  // Exercise the routes in memory without listening on a port.
  const run = (language: Language, check = false) => withUiLanguage(language, () => new Promise<UpdateStatus>(resolve => {
    const req = new IncomingMessage(new Socket());
    req.method = check ? 'POST' : 'GET';
    req.url = check ? '/api/updates/check' : '/api/updates';
    req.headers = { host: 'localhost', origin: 'http://localhost', 'x-leafbook-update': 'check' };
    app(req, Object.assign(new ServerResponse(req), { json: resolve }));
  }));
  const [en, zh] = await Promise.all([run('en', true), run('zh-CN', true)]);
  expect(en.summary).toBe('New features. Details');
  expect(zh).toEqual({ ...en, summary: '新版功能' });
  expect(await run('zh-CN')).toEqual(zh);
  expect(await run('en')).toEqual(en);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('中英文分节可调换顺序，单语说明保留原有纯文本', async () => {
  const read = (body: string) => checkRelease(
    async () => Response.json({ ...release, body }),
    { currentVersion: '0.5.0', platform: 'linux', arch: 'x64' },
    new AbortController().signal,
  );
  const bilingual = '## English\n\nFaster search\n\n## 简体中文\n\n搜索提速';
  expect((await withUiLanguage('en', () => read(bilingual))).summary).toBe('Faster search');
  expect((await read(bilingual)).summary).toBe('搜索提速');
  const changelog = '- 修复阅读问题。\n- Fixed a reading issue.\n\n升级前退出 LeafBook。\n\nQuit LeafBook before upgrading.';
  expect((await withUiLanguage('en', () => read(changelog))).summary).toBe('Fixed a reading issue.\nQuit LeafBook before upgrading.');
  expect((await read(changelog)).summary).toBe('修复阅读问题。\n升级前退出 LeafBook。');
  expect((await read('## 新版\n\n修复**阅读**问题。')).summary).toBe('新版\n修复阅读问题。');
  expect((await read('从源码构建\n\n    npm run build')).summary).toBe('从源码构建\nnpm run build');
});
