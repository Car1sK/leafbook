import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { deletionScope, deletionVersion, outlineSnapshot } from '../src/outline-snapshot.js';
import { BookStore, MAX_CHAPTERS_PER_BOOK } from '../src/storage/book-store.js';
import type { Chapter } from '../src/types.js';

let directory: string;
let store: BookStore;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'study-outline-'));
  store = new BookStore(directory);
});
afterEach(async () => {
  store.close();
  await rm(directory, { recursive: true, force: true });
});

function sample(count = 2) {
  return store.createBook({
    title: '原书名', overview: '原简介',
    chapters: Array.from({ length: count }, (_, i) => ({ title: `第${i + 1}章`, summary: '原章简介', keyConcepts: [] })),
  });
}

function row({ id, title, summary }: Chapter) {
  return { id, title, summary };
}

it('旧窗口只改书名并回传原目录，不能删除另一窗口刚新增的空章', async () => {
  const opened = await sample();
  const current = await store.adaptOutlineNonDestructive(opened.id, { inserts: [{ title: '新章', summary: '' }] });
  await expect(store.updateOutline(opened.id, {
    title: '新书名', baseOutline: outlineSnapshot(opened), chapters: opened.chapters.map(row),
  })).rejects.toThrow(/目录已变化/);
  expect(await store.getBook(opened.id)).toEqual(current);
  const renamed = await store.updateOutline(opened.id, { title: '只改书名' });
  expect(renamed.chapters).toEqual(current.chapters);
});

it('目录漏传空章不能隐式删除', async () => {
  const opened = await sample();
  await expect(store.updateOutline(opened.id, {
    baseOutline: outlineSnapshot(opened), chapters: [row(opened.chapters[0]!)],
  })).rejects.toThrow(/删除范围/);
  expect(await store.getBook(opened.id)).toEqual(opened);
});

it('书名或章名只填空格时整次拒绝', async () => {
  const opened = await sample();
  const chapters = opened.chapters.map(row);
  chapters[1]!.title = ' \t　';
  await expect(store.updateOutline(opened.id, { title: '新书名', baseOutline: outlineSnapshot(opened), chapters })).rejects.toThrow(/标题/);
  await expect(store.updateOutline(opened.id, { title: '　', overview: '新简介' })).rejects.toThrow(/书名/);
  expect(await store.getBook(opened.id)).toEqual(opened);
});

it('拒绝重复、陌生章节编号和越界目录，即使带有有效快照也不写入', async () => {
  const opened = await sample();
  const edit = { title: '不应写入', baseOutline: outlineSnapshot(opened) };
  const rows = opened.chapters.map(row);
  for (const chapters of [
    [], [...rows, rows[0]!], [...rows, { ...rows[0]!, id: 'missing' }],
    [...rows, ...Array.from({ length: MAX_CHAPTERS_PER_BOOK - 1 }, () => ({ title: '超限', summary: '' }))],
  ]) {
    await expect(store.updateOutline(opened.id, { ...edit, chapters })).rejects.toThrow();
  }
  expect(await store.getBook(opened.id)).toEqual(opened);
});

it('两份相同快照串行提交，先保存的章名和顺序不能被后一次旧稿覆盖', async () => {
  const opened = await sample();
  const baseOutline = outlineSnapshot(opened);
  const rows = opened.chapters.map(row);
  const [first, second] = await Promise.allSettled([
    store.updateOutline(opened.id, { baseOutline, chapters: [rows[1]!, { ...rows[0]!, title: '已改名' }] }),
    store.updateOutline(opened.id, { baseOutline, chapters: rows, overview: '不应写入' }),
  ]);
  expect(first.status).toBe('fulfilled');
  expect(second.status).toBe('rejected');
  const current = (await store.getBook(opened.id))!;
  expect(current.overview).toBe(opened.overview);
  expect(current.chapters.map(ch => ch.title)).toEqual(['第2章', '已改名']);
});

it('确认删除空章后生成正文、重试或改写均使确认失效，保留章的正文流不阻止手调', async () => {
  const opened = await sample();
  const [first, last] = opened.chapters;
  const edit = { baseOutline: outlineSnapshot(opened), chapters: [row(first!)] };
  const confirm = async (ch: Chapter) => ({
    ...edit, deleteChapters: [{ id: ch.id, confirmed: true as const, version: await deletionVersion(deletionScope(ch).snapshot) }],
  });
  const start = (id: string, token: string) => store.prepareGeneration(opened.id, id, ch => {
    ch.rootNodeId = 'root';
    ch.status = 'generating';
    ch.nodes.root = { id: 'root', kind: 'lecture', title: '正文', content: '', status: 'streaming',
      generationToken: token, parentId: null, childrenIds: [], createdAt: ch.updatedAt, updatedAt: ch.updatedAt };
  });
  const empty = await confirm(last!);
  const { book: writing } = await start(last!.id, 'original');
  await expect(store.updateOutline(opened.id, empty)).rejects.toThrow(/确认/);
  const oldRun = await confirm(writing.chapters[1]!);
  const { book: retried } = await start(last!.id, 'retry');
  await expect(store.updateOutline(opened.id, oldRun)).rejects.toThrow(/确认/);
  const duringRetry = await confirm(retried.chapters[1]!);
  await store.finishGeneration(opened.id, last!.id, 'root', 'retry', (ch, n) => {
    ch.status = 'ready';
    n.status = 'ready';
    n.content = '更新的正文';
  });
  await expect(store.updateOutline(opened.id, duringRetry)).rejects.toThrow(/确认/);
  const completed = (await store.getBook(opened.id))!;
  const confirmed = await confirm(completed.chapters[1]!);
  await start(first!.id, 'kept');
  await store.checkpointStreamingNode(opened.id, first!.id, 'root', 'kept', '保留本章的最新内容');
  const saved = await store.updateOutline(opened.id, confirmed);
  expect(saved.chapters).toHaveLength(1);
  expect(saved.chapters[0]!.nodes.root).toMatchObject({ content: '保留本章的最新内容', generationToken: 'kept' });
  expect(await store.checkpointStreamingNode(opened.id, first!.id, 'root', 'kept', '仍可继续写入')).toBe(true);
});

it.each([0, 1])('自动调纲还剩 %i 个位置时拒绝整组两章，不改简介、章名或归档状态', async available => {
  const opened = await sample(MAX_CHAPTERS_PER_BOOK - available);
  await expect(store.adaptOutlineNonDestructive(opened.id, {
    overview: '新简介',
    updates: [{ id: opened.chapters[0]!.id, title: '新标题' }],
    archiveIds: [opened.chapters[1]!.id],
    inserts: [{ title: '新章一', summary: '' }, { title: '新章二', summary: '' }],
  })).rejects.toThrow(/上限|最多/);
  expect(await store.getBook(opened.id)).toEqual(opened);
});

it('同一次重写的预览与库内原稿共用删除范围，不放过之后的重试', async () => {
  const b = await sample();
  const chapter = b.chapters[0]!;
  chapter.status = 'ready';
  chapter.rootNodeId = 'root';
  chapter.nodes.root = {
    id: 'root', kind:'lecture', status:'ready', parentId:null, title:'开场', content:'旧讲解',
    createdAt:b.createdAt, updatedAt:b.updatedAt, childrenIds:[], generationToken:'writing',
  };
  const preview = structuredClone(chapter);
  preview.status = 'generating';
  Object.assign(preview.nodes.root!, {status:'streaming', content:'新讲解的开头'});
  expect(deletionScope(preview).snapshot).toEqual(deletionScope(chapter).snapshot);
  preview.nodes.root!.generationToken = 'next';
  expect(deletionScope(preview).snapshot).not.toEqual(deletionScope(chapter).snapshot);
});
