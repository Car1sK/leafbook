import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { imageFormats, mediaTypes, studyFormats } from '../src/shared/upload-format.js';
import { SourceUploadProgress } from '../../web/src/components/SourceUploadProgress.js';
import { api } from '../../web/src/lib/api.js';
import { setLanguagePreferences } from '../../web/src/lib/language.js';
import { importProgress, sourceFileAccept, uploadFormat, useSourceDraft } from '../../web/src/lib/sourceFiles.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('两处文件选择器使用同一套扩展名、媒体类型和单文件上限', () => {
  const accept = sourceFileAccept.split(',');
  expect(studyFormats).toEqual(['docx', 'epub', 'xlsx', 'csv', 'tsv']);
  expect(imageFormats).toEqual(['png', 'jpeg']);
  for (const [format, mime] of Object.entries(mediaTypes)) {
    expect(accept).toContain(mime);
    expect(uploadFormat(new File(['x'], 'scan', { type: mime }))).toBe(format);
  }
  for (const ext of ['pdf', 'pptx', ...studyFormats, ...imageFormats, 'jpg', 'txt', 'md', 'markdown', 'py', 'tex', 'yaml']) {
    expect(accept).toContain('.' + ext);
    const format = ext === 'jpg' ? 'jpeg' : Object.hasOwn(mediaTypes, ext) ? ext : 'text';
    const limit = ['text', 'csv', 'tsv'].includes(format) ? 10 : 30;
    const file = { name: '练习.' + ext.toUpperCase(), type: 'application/octet-stream', size: limit * 1024 * 1024 };
    expect(uploadFormat(file as File)).toBe(format);
    expect(() => uploadFormat({ ...file, size: file.size + 1 } as File)).toThrow(limit + ' MiB');
  }
  expect(uploadFormat(new File(['a,b'], 'sample.csv', {type: 'application/vnd.ms-excel'}))).toBe('csv');
  expect(uploadFormat(new File(['a\tb'], 'sample.tsv', {type: 'text/plain'}))).toBe('tsv');
  expect(() => uploadFormat(new File([], 'empty.pdf'))).toThrow('为空');
  for (const ext of ['ppt', 'doc', 'xls', 'zip', 'gif']) {
    expect(accept).not.toContain('.' + ext);
    expect(() => uploadFormat(new File(['x'], 'sample.' + ext))).toThrow();
  }
});

function monitor() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const controller = new AbortController();
  return { controller, signal: controller.signal, update: vi.fn() };
}

it('建书批次跳过不支持的文件，沿用草稿编号，停止后保留当前文件并跳过剩余文件', async () => {
  const error = vi.fn();
  let draft!: ReturnType<typeof useSourceDraft>;
  function Shelf() {
    draft = useSourceDraft(error);
    return null;
  }
  renderToStaticMarkup(createElement(Shelf));
  const storage = { setItem: vi.fn() };
  vi.stubGlobal('sessionStorage', storage);
  const fetch = vi.fn(async (url: string, _init: RequestInit) => {
    if (url.endsWith('/xlsx')) draft.stop();
    return Response.json({ draftId: 'd1', source: { id: url } });
  });
  vi.stubGlobal('fetch', fetch);
  await draft.upload(['a.jpg', 'b.zip', 'c.xlsx', 'd.pdf'].map(name => new File(['x'], name)));
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/source-drafts/jpeg', '/api/source-drafts/xlsx']);
  expect(new Headers(fetch.mock.calls[1]![1].headers).get('x-source-draft')).toBe('d1');
  expect(storage.setItem).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenLastCalledWith(expect.stringMatching(/b\.zip.*\n.*剩余 1/));
});

it('快速上传不查进度，建书与书内上传使用独立编号，并保留文件名和草稿编号', async () => {
  const watch = monitor();
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
  vi.stubGlobal('fetch', fetch);
  const photo = new File(['img'], '题目.jpg');
  const table = new File(['a,b'], '表.csv');
  await api.stageFile(photo, uploadFormat(photo), 'draft', watch);
  await api.uploadBookFile('a/b', table, uploadFormat(table), watch);
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/source-drafts/jpeg', '/api/books/a%2Fb/sources/upload-csv']);
  const ids = fetch.mock.calls.map(([, init], index) => {
    const file = [photo, table][index]!;
    const headers = new Headers(init.headers);
    expect(init.method).toBe('POST');
    expect(init.body).toBe(file);
    expect(headers.get('content-type')).toBe('application/octet-stream');
    expect(headers.get('x-file-name')).toBe(encodeURIComponent(file.name));
    expect(headers.get('x-source-draft')).toBe(index === 0 ? 'draft' : null);
    const id = headers.get('x-upload-id');
    expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
    return id;
  });
  expect(ids[0]).not.toBe(ids[1]);
});

it('慢解析按上传编号串行查询，0/0 只显示批次，上传完成后丢弃迟到的进度', async () => {
  const watch = monitor();
  const upload = Promise.withResolvers<Response>();
  const delayed = Promise.withResolvers<Response>();
  const fetch = vi.fn((_url: string, _init: RequestInit) => upload.promise)
    .mockImplementationOnce(() => upload.promise)
    .mockResolvedValueOnce(Response.json({ completed: 0, total: 0 }))
    .mockResolvedValueOnce(Response.json({ completed: 3, total: 8 }))
    .mockImplementationOnce(() => delayed.promise);
  vi.stubGlobal('fetch', fetch);
  const sent = api.stageFile(new File(['scan'], 'scan.pdf'), 'pdf', undefined, watch);
  const id = new Headers(fetch.mock.calls[0]![1].headers).get('x-upload-id');
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(6000);
  expect(fetch.mock.calls.slice(1).map(([url]) => url)).toEqual(Array(3).fill('/api/source-progress/' + id));
  const step = { current: 2, total: 5 };
  expect(importProgress({ ...step, reading: watch.update.mock.calls[0]![0] })).toBe(importProgress(step));
  expect(importProgress({ ...step, reading: watch.update.mock.calls[1]![0] })).toContain('解析 3/8');
  upload.resolve(Response.json({ draftId: 'done' }));
  await expect(sent).resolves.toMatchObject({draftId: 'done'});
  expect(fetch.mock.calls[3]![1].signal?.aborted).toBe(true);
  delayed.resolve(Response.json({completed: 8, total: 8}));
  await vi.advanceTimersByTimeAsync(3000);
  expect(watch.update).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('停止导入只取消进度查询，当前文件仍能完成', async () => {
  const watch = monitor();
  const upload = Promise.withResolvers<Response>();
  const fetch = vi.fn((_url: string, init: RequestInit) => init.method === 'POST' ? upload.promise : Response.json({ completed: 1, total: 8 }));
  vi.stubGlobal('fetch', fetch);
  const sent = api.uploadBookFile('b', new File(['img'], 'scan.png'), 'png', watch);
  await vi.advanceTimersByTimeAsync(1800);
  watch.controller.abort();
  await vi.advanceTimersByTimeAsync(4000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0]![1].signal).toBeUndefined();
  upload.resolve(Response.json({updatedAt: 'done'}));
  await expect(sent).resolves.toMatchObject({updatedAt: 'done'});
});

it('进度查询失败时退回文件计数，仍由上传响应报告实际错误', async () => {
  const watch = monitor();
  const upload = Promise.withResolvers<Response>();
  const fetch = vi.fn()
    .mockReturnValueOnce(upload.promise)
    .mockResolvedValueOnce(Response.json({ completed: 1, total: 5 }))
    .mockResolvedValueOnce(new Response(null, {status: 503}));
  vi.stubGlobal('fetch', fetch);
  const sent = api.uploadBookFile('b', new File(['scan'], 'test.pdf'), 'pdf', watch);
  await vi.advanceTimersByTimeAsync(5000);
  expect(watch.update).toHaveBeenLastCalledWith(undefined);
  expect(fetch).toHaveBeenCalledTimes(3);
  upload.resolve(Response.json({error: {code: 'unreadable', message: '无法解析'}}, {status: 400}));
  await expect(sent).rejects.toMatchObject({code: 'unreadable'});
  expect(vi.getTimerCount()).toBe(0);
});

it('英文单文件进度只显示解析数，停止后不再重复提供停止按钮', () => {
  vi.stubGlobal('document', {documentElement: {}});
  setLanguagePreferences({uiLanguage: 'en'});
  try {
    const progress = importProgress({current: 1, total: 1, reading: {completed: 3, total: 8}});
    const render = (stopping: boolean) => renderToStaticMarkup(createElement(SourceUploadProgress, {progress, stopping, stop: vi.fn()}));
    expect(progress).toBe('Reading 3/8');
    expect(render(false)).toContain('Stop import');
    expect(render(true)).not.toContain('Stop import');
  } finally {
    setLanguagePreferences({uiLanguage: 'zh-CN'});
  }
});
