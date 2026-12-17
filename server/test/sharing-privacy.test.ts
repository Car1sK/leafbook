import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { BookStore, exportBookJson, exportBookMarkdown } from '../src/storage/book-store.js';
import type { Book, NodeCitation } from '../src/types.js';
import { sourceContentHash } from '../src/ai/local-files.js';

// Build representative Windows, macOS and Linux inputs independently of the host running the test.
const windowsProfile = (name: string) => win32.join('C:\\', 'Users', name);
const macProfile = posix.join('/', 'Users', 'fixture-owner');
const linuxSource = posix.join('/', 'home', 'student', 'code.ts');
const local = win32.join(windowsProfile('fixture-owner'), 'My Files', 'lesson.ts');
const web = 'https://docs.example.org/course?X-Amz-Signature=fixture-grant&expires=123#section-2';
const published = 'https://docs.example.org/course#section-2';
const hint = '连接在生成过程中断开，已保留已生成的片段，可点击重试。';
const failure = 'Authorization: Bearer fixture-header';
const notes = `我的笔记保留 Authorization: Bearer example 和 ${linuxSource}。`;
const content = 'const example = "保留原始资料文字";';
const citations: NodeCitation[] = [
  { sourceId: 'local', sourceIndex: 1, tag: 'S1:L1', sourceKind: 'local-file', sourceTitle: local,
    sourceOrigin: local, lineStart: 1, sourceHash: sourceContentHash(content), snippet: '引用原文' },
  { sourceId: 'web', sourceIndex: 2, tag: 'S2', sourceKind: 'url', sourceTitle: web,
    sourceOrigin: 'https://other.example.org/?token=fixture-forged', snippet: '网页原文' },
  { sourceId: 'removed', sourceIndex: 1, tag: 'S3', sourceKind: 'local-file', sourceTitle: posix.join(macProfile, 'gone.md'),
    sourceOrigin: local, snippet: '已移除的引文' },
];

let dir: string, store: BookStore, book: Book;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'study-book-sharing-'));
  store = new BookStore(dir);
  const created = await store.createBook({
    title: '分享测试', overview: '', background: notes,
    sources: [
      { id: 'local', kind: 'local-file', title: local, origin: local, content, meta: { mtimeMs: 1 } },
      { id: 'web', kind: 'url', title: web, origin: web, content: '网页原文',
        meta: { authorityLabel: '教材', skeletonSummary: '网页来源 ' + web + '\n' + posix.join(macProfile, 'sample.md') } },
      { id: 'file', kind: 'file', title: '附件', origin: '\\\\fixture-host\\private\\report.pdf', content: '上传的资料' },
    ],
    referenceAnchors: [{ name: '课程', role: '参照', confidence: 'high', kind: 'course',
      url: 'https://docs.example.org/read?access_token=fixture-grant#page=9' }],
    chapters: [{ title: '示例', summary: '', keyConcepts: [], sourceRefs: ['local', 'web'] }],
  });
  const { id, createdAt, updatedAt } = created;
  await store.mutateBook(id, draft => {
    const ch = draft.chapters[0]!;
    ch.rootNodeId = 'root';
    ch.status = 'error';
    ch.errorMessage = failure;
    const common = { status: 'error' as const, createdAt, updatedAt, citations, version: 2, versionCount: 2 };
    ch.nodes.root = {
      ...common, id: 'root', kind: 'lecture', title: '正文', parentId: null, childrenIds: [],
      content: '已生成片段 [S1:L1]', errorMessage: '上游返回了 fixture-opaque',
      turns: [{ ...common, id: 'turn', question: notes, content: '追问片段 [S2]', errorMessage: hint }],
    };
  });
  book = (await store.getBook(id, 'full'))!;
  for (const turnId of ['', 'turn']) {
    store.database.prepare('INSERT INTO answer_versions(book_id,chapter_id,node_id,turn_id,number,answer_json) VALUES(?,?,?,?,1,?)')
      .run(id, book.chapters[0]!.id, 'root', turnId, JSON.stringify({
        status: 'error', content: '历史片段' + turnId, errorMessage: turnId ? failure : '已停止生成。', citations,
      }));
  }
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

it('阅读视图导出 Markdown 和旧版 JSON 都隐藏资料位置及临时授权，原书不变', async () => {
  const summary = (await store.getBook(book.id, 'summary'))!;
  const before = structuredClone(summary);
  const md = exportBookMarkdown(summary);
  expect(md).not.toMatch(/fixture-|X-Amz|expires=/);
  expect(md).toContain('lesson.ts');
  expect(md).toContain(published);
  expect(md).toContain(notes);
  expect(summary).toEqual(before);
  const json = exportBookJson(book);
  expect(json).not.toMatch(/fixture-|X-Amz|expires=/);
  expect(JSON.parse(json).chapters[0].nodes.root.turns[0].question).toBe(notes);
  expect(book.sources![0]!.origin).toBe(local);
  expect(book.chapters[0]!.errorMessage).toBe(failure);
});

it('完整备份按资料编号核实引文，历史版、已移除资料和追问都不带原路径或原始错误', async () => {
  const backup = (await store.exportBackup(book.id))!;
  expect(JSON.stringify(backup)).not.toMatch(/fixture-|X-Amz|expires=|access_token|mtimeMs/);
  expect(backup.sources![0]).toMatchObject({ kind: 'file', content, meta: { contentHash: sourceContentHash(content) } });
  expect(backup.sources![1]!.origin).toBe(published);
  expect(backup.referenceAnchors![0]!.url).toBe('https://docs.example.org/read#page=9');
  const ch = backup.chapters[0]!, root = ch.nodes.root!;
  expect(ch.sourceRefs).toEqual(['local', 'web']);
  expect(root.turns![0]).toMatchObject({ question: notes, content: '追问片段 [S2]', errorMessage: hint });
  expect(root).toMatchObject({ status: 'error', content: '已生成片段 [S1:L1]' });
  expect(ch.errorMessage).toBeTruthy();
  expect(root.errorMessage).toBeTruthy();
  expect(backup.answerVersions).toHaveLength(2);
  for (const a of [root, root.turns![0]!, ...backup.answerVersions!.map(v => v.answer)]) {
    const refs = a.citations!;
    expect(refs[0]).toMatchObject({ sourceId: 'local', sourceHash: sourceContentHash(content), lineStart: 1, snippet: '引用原文' });
    expect(refs[0]).not.toHaveProperty('sourceOrigin');
    expect(refs[1]).toMatchObject({ sourceId: 'web', sourceOrigin: published });
    expect(refs[2]).toMatchObject({ sourceId: 'removed', sourceKind: 'text', snippet: '已移除的引文' });
    expect(refs[2]).not.toHaveProperty('sourceOrigin');
  }
  expect((await store.getBook(book.id))?.sources![0]!.origin).toBe(local);
  expect((await store.getBook(book.id))?.chapters[0]!.errorMessage).toBe(failure);
  const copy = await store.restoreBackup(backup);
  expect((await store.exportBackup(copy.id))!.answerVersions).toEqual(backup.answerVersions);
});

it('直接恢复旧备份也过滤失败消息与来源，重开及切换历史版本后仍安全', async () => {
  const input = { ...book, backupVersion: 1, quizAttempts: [], reviewCards: [], answerVersions: ['', 'turn'].map(turnId => ({
    chapterId: book.chapters[0]!.id, nodeId: 'root', ...(turnId ? {turnId} : {}), number: 1,
    answer: { content: '历史片段' + turnId, status: 'error', errorMessage: turnId ? failure : '已停止生成。', citations },
  })) };
  const copy = await store.restoreBackup(input);
  store.close();
  store = new BookStore(dir);
  expect(JSON.stringify(await store.getBook(copy.id))).not.toMatch(/fixture-/);
  const ch = copy.chapters[0]!;
  const old = await store.selectAnswerVersion(copy.id, ch.id, 'root', { version: 1, from: 2 });
  expect(old).toMatchObject({ content: '历史片段', errorMessage: '已停止生成。' });
  const changed = await store.selectAnswerVersion(copy.id, ch.id, 'root', { version: 1, from: 2, turnId: 'turn' });
  expect(changed.turns![0]).toMatchObject({ content: '历史片段turn', status: 'error', question: notes });
  expect(JSON.stringify(changed)).not.toMatch(/fixture-/);
  expect(input.chapters[0]!.errorMessage).toBe(failure);
});

it('同一行的文件名、网址和引文互不覆盖，保留公开定位和普通斜杠', async () => {
  const data = (await store.exportBackup(book.id))!;
  const url = 'https://fixture-user:fixture-password@docs.example.org/page?id=123&ticket=fixture-grant#推导';
  data.sources![1]!.origin = url;
  data.sources![1]!.meta!.skeletonSummary = '来源 ' + local + ' 与 ' + url;
  data.sources![2]!.title = 'D:\\report.pdf';
  data.sources![2]!.meta!.skeletonSummary = win32.join(windowsProfile("O'Connor"), 'report.pdf') + '\n/report.pdf';
  data.referenceAnchors![0]!.url = 'https://docs.example.org/guide#access_token=fixture-grant';
  const citation = data.answerVersions![0]!.answer.citations![0]!;
  citation.heading = `file://${posix.join(macProfile, 'test.md')}`;
  citation.snippet = '速度/时间，单位 m/s 和 a/b';
  const copy = await store.restoreBackup(data);
  const saved = (await store.exportBackup(copy.id))!;
  const safeUrl = 'https://docs.example.org/page?id=123#推导';
  expect(saved.sources![1]!.origin).toBe(safeUrl);
  expect(saved.sources![1]!.meta!.skeletonSummary).toBe('来源 lesson.ts 与 ' + safeUrl);
  expect(saved.sources![2]!.title).toBe('report.pdf');
  expect(saved.sources![2]!.meta!.skeletonSummary).toBe('report.pdf\nreport.pdf');
  expect(saved.answerVersions![0]!.answer.citations![0]).toMatchObject({ heading: 'test.md', snippet: citation.snippet });
  expect(JSON.stringify(saved)).not.toMatch(/fixture-/);
});

it('两种通道的固定提示原样保留，附带额外内容的同名提示仍须过滤', async () => {
  const data = (await store.exportBackup(book.id))!;
  const chapter = data.chapters[0]!;
  chapter.errorMessage = 'The response was cancelled.';
  chapter.nodes.root!.errorMessage = '尚未保存自定义 API Key，请先在设置中填入 API Key。';
  chapter.nodes.root!.turns![0]!.errorMessage = hint + failure;
  const copy = (await store.restoreBackup(data)).chapters[0]!;
  expect(copy.errorMessage).toBe(chapter.errorMessage);
  expect(copy.nodes.root!.errorMessage).toBe(chapter.nodes.root!.errorMessage);
  expect(copy.nodes.root!.turns![0]!.errorMessage).not.toContain(failure);
});

it('复习核对提示只保留确实属于该章的考法', async () => {
  const data = (await store.exportBackup(book.id))!;
  data.learningMode = 'review';
  const chapter = data.chapters[0]!;
  const name = '代入法';
  const message = (topic: string) => '「' + topic + '」的作答步骤或出处还无法核对，已保留其余讲解。请核对资料后重试。';
  chapter.outline = {
    parts: [{ id: 'part', index: 1, title: '解题思路', goal: '' }], createdAt: data.createdAt,
    review: { scopeSourceIds: ['local'], excluded: [], methods: [{ name, scope: [], queries: [], sourceIds: ['local'] }] },
  };
  chapter.errorMessage = message(name);
  chapter.nodes.root!.errorMessage = message(failure);
  const copy = (await store.restoreBackup(data)).chapters[0]!;
  expect(copy.errorMessage).toBe(message(name));
  expect(copy.nodes.root!.errorMessage).not.toContain(failure);
});

it('示例书恢复、重新导出和复习卡导出保持可用', async () => {
  const sample = JSON.parse(await readFile(new URL('../../examples/bounds/study-book.json', import.meta.url), 'utf8'));
  const copy = await store.restoreBackup(sample);
  const backup = (await store.exportBackup(copy.id))!;
  expect(backup.chapters[0]!.sourceRefs).toEqual(sample.chapters[0].sourceRefs);
  expect(backup.sources?.map(s => s.content)).toEqual(sample.sources.map((s: {content: string}) => s.content));
  expect(backup.answerVersions?.length).toBe(sample.answerVersions?.length);
  expect(store.reviewEngine.exportAnkiTsv(copy.id)).toContain('#columns:Front\tBack\tTags');
});
