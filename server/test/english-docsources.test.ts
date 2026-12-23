import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { withUiLanguage } from '../src/languages.js';
import { parseDocument } from '../src/ai/document-parser.js';
import { previewLocalPath, readLocalFileForSource } from '../src/ai/local-files.js';
import { extractPdfTextWithMeta } from '../src/ai/pdf-parser.js';
import { extractPptxTextWithMeta } from '../src/ai/pptx-parser.js';
import { cleanExtractedText, fetchWebSource } from '../src/ai/source-context.js';
import { SourceDraftError } from '../src/storage/source-library.js';
import { smallPdf } from './pdf-fixture.js';
import { pptxFixtureFiles, zipFiles } from './pptx-fixture.js';

const english = <T>(run: () => T) => withUiLanguage('en', run);
const page = (html: string) => ({ format: 'html' as const, bytes: new TextEncoder().encode(html).buffer });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('复用文档线程时，排队请求各自选择错误语言，课件原文、空页、备注和索引不变', async () => {
  const slides = zipFiles(pptxFixtureFiles());
  const broken = zipFiles({ 'ppt/presentation.xml': '<broken>' });
  const [original, , , , translated] = await Promise.all([
    extractPptxTextWithMeta(slides),
    expect(english(() => extractPptxTextWithMeta(broken))).rejects.toThrow(/PPTX.*damaged/),
    expect(extractPptxTextWithMeta(broken)).rejects.toThrow(/PPTX.*损坏/),
    expect(english(() => extractPdfTextWithMeta(smallPdf('')))).rejects.toThrow(/1-page PDF.*Markdown/),
    english(() => extractPptxTextWithMeta(slides)),
  ]);
  expect(translated).toEqual(original);
  expect(translated.content).toContain('> **讲师备注**\n> 先验证单位');
  expect(translated.content).toContain('<!-- page:2 -->\n（本页主要为图片');
});

it('网页解析和截断提示区分界面错误与正文标记', async () => {
  const deep = () => parseDocument(page('<div>'.repeat(300)));
  await Promise.all([
    expect(english(deep)).rejects.toThrow(/complex.*paste/i),
    expect(deep()).rejects.toThrow(/复杂.*粘贴/),
  ]);
  const raw = '<title>示例</title><p>原题 <math><mtable></mtable></math></p>';
  const original = await parseDocument(page(raw));
  expect(original.content).toContain('[公式请核对原页]');
  expect(await english(() => parseDocument(page(raw)))).toEqual(original);
  expect(english(() => cleanExtractedText('abcdef', 3))).toBe(cleanExtractedText('abcdef', 3));
});

it('在其他语言的上下文中触发取消和超时，仍回到原请求显示错误', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const controller = new AbortController();
  const first = parseDocument(page('a'));
  const next = english(() => parseDocument(page('b')));
  const canceled = english(() => parseDocument(page('c'), controller.signal));
  controller.abort();
  vi.advanceTimersByTime(10_000);
  await Promise.all([
    expect(first).rejects.toThrow(/解析网页.*5 秒/),
    expect(next).rejects.toThrow(/5 seconds/),
    expect(canceled).rejects.toThrow(/canceled/),
  ]);
});

it('本地权限和草稿错误按请求选择语言，保留机器状态', async () => {
  const path = resolve('fixture/.ssh/readme.md');
  expect((await english(() => previewLocalPath(path))).items[0]).toMatchObject({
    readable: false, reason: expect.stringMatching(/security/),
  });
  await expect(readLocalFileForSource(path)).rejects.toThrow(/安全/);
  expect(english(() => new SourceDraftError('draft_expired'))).toMatchObject({
    code: 'draft_expired', message: expect.stringMatching(/expired/),
  });
  expect(new SourceDraftError('draft_expired').message).toContain('过期');
});

it('网页响应流失败时不回传远端异常和网址中的隐私内容', async () => {
  const get = vi.fn(async () => new Response(new ReadableStream({
    start(controller) { controller.error(new Error('private-marker')); },
  })));
  vi.stubGlobal('fetch', get);
  await expect(english(() => fetchWebSource('http://127.0.0.1/'))).rejects.toThrow(/public web pages/);
  expect(get).not.toHaveBeenCalled();
  await expect(english(() => fetchWebSource('https://93.184.216.34/private-marker'))).rejects.toThrow(/^Could not connect(?!.*private-marker)/);
  expect(get).toHaveBeenCalledOnce();
});
