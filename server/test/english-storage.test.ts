import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MissingItemError, withUiLanguage } from '../src/languages.js';
import { adaptationSnapshot } from '../src/outline-snapshot.js';
import { BackupTooLarge } from '../src/storage/backup-schema.js';
import { BookStore, exportBookMarkdown } from '../src/storage/book-store.js';
import { questionFixture, quizMarkdown } from './quiz-fixture.js';

let dir: string;
let store: BookStore;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'leafbook-storage-'));
  store = new BookStore(dir);
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

const study = { explanationLanguage: 'en', examAnswerLanguage: 'French' } as const;
const quiz = questionFixture('原题', ['<A>', '乙'], 1, '原题解析');
async function sample() {
  const book = await store.createBook({
    ...study, title: '原书名', overview: '', background: '基础',
    chapters: [{ title: '原章名', summary: '', keyConcepts: [] }],
  });
  return (await store.mutateBook(book.id, b => {
    const chapter = b.chapters[0]!;
    chapter.status = 'ready';
    chapter.rootNodeId = 'root';
    chapter.nodes.root = {
      id: 'root', kind: 'lecture', parentId: null, childrenIds: [], status: 'ready', title: '原概念',
      content: '正文 [S1] ' + quizMarkdown(quiz), createdAt: b.createdAt, updatedAt: b.updatedAt,
      generationLanguages: study,
    };
  })).book;
}

it('跨书复习和 Anki 标签逐书取语言，旧书仍用中文，原题与已存卡片正文不重写', async () => {
  const book = await sample();
  const { explanationLanguage, examAnswerLanguage, ...legacy } = book;
  const old = await store.restoreBackup(legacy);
  for (const b of [book, old]) {
    await withUiLanguage(b === book ? 'zh-CN' : 'en', async () => {
      const chapterId = b.chapters[0]!.id;
      await store.saveQuizAttempt({ ...quiz, bookId: b.id, chapterId, nodeId: 'root', selectedIndex: 0 });
      await store.updateNode(b.id, chapterId, 'root', { mastery: 'mastered' });
      await store.saveFeynmanCheck(b.id, chapterId, 'root', {
        passed: false, feedback: '反馈', userExplanation: '我的解释', checkedAt: b.updatedAt,
      });
    });
  }
  const cards = (await store.exportBackup(book.id))!.reviewCards;
  expect(cards.find(c => c.cardType === 'quiz')).toMatchObject({
    prompt: { question: quiz.questionText, options: quiz.options, answer: '乙', explanation: quiz.explanation },
    misconception: 'You chose “<A>”. The correct answer is “乙”.',
  });
  expect(cards.find(c => c.cardType === 'feynman')?.prompt.question).toContain('explain to a beginner');
  expect(cards.find(c => c.cardType === 'concept')?.prompt.question).toContain('What problem does “原概念” solve');
  const tsv = store.reviewEngine.exportAnkiTsv();
  expect(tsv).toContain('<b>Explanation: </b>原题解析');
  expect(tsv).toContain('<b>解析：</b>原题解析');
  expect(tsv).toContain('曾误选「&lt;A&gt;」');
  expect(tsv).not.toContain('<A>');
  await store.setBookLanguages(book.id, { explanationLanguage: 'zh-CN' });
  expect((await store.exportBackup(book.id))!.reviewCards).toEqual(cards);
});

it('Markdown 随书切换标签，保留原文、书名、引文和代码', async () => {
  const book = await sample();
  const node = book.chapters[0]!.nodes.root!;
  const plot = { title: '原图', xLabel: '时间', yLabel: '位移', series: [{ name: '甲', points: [[0, 0], [1, 1]] }] };
  node.content = [
    node.content, '原文 [S1] `[[代码]]`', '```reveal', '{"title":"思考","answer":"原文答案"}', '```',
    '```plot', JSON.stringify(plot), '```',
  ].join('\n');
  node.quality = { review: [{ name: '原词', status: 'uncertain' }] };
  const original = structuredClone(book);
  const md = exportBookMarkdown(book);
  expect(md).toContain('# 原书名');
  expect(md).toContain('## Chapter 1: 原章名');
  expect(md).toContain('**Quiz**');
  expect(md).toContain('原题解析');
  expect(md).toContain('Horizontal axis: 时间. Vertical axis: 位移.');
  expect(md).toContain('原文 [S1] `[[代码]]`');
  expect(md).toContain('**Explanation**: 原文答案');
  expect(md).toContain('**Needs review** 原词 · Verification incomplete');
  expect(book).toEqual(original);
  const old = withUiLanguage('en', () => exportBookMarkdown({ ...book, explanationLanguage: undefined }));
  expect(old).toContain('## 第 1 章：原章名');
  expect(old).toContain('**随堂小测**');
  expect(old).toContain('横轴为时间，纵轴为位移。');
});

it('切换回答版本保留生成时的语言和历史原文，备份仅保留完整匹配的错误提示', async () => {
  const book = await sample();
  const backup = (await store.exportBackup(book.id))!;
  const chapter = backup.chapters[0]!;
  const message = 'Generation timed out. Try again.';
  const previous = { explanationLanguage: 'zh-CN', examAnswerLanguage: 'German' } as const;
  Object.assign(chapter.nodes.root!, { version: 2, versionCount: 2 });
  backup.answerVersions = [{ chapterId: chapter.id, nodeId: 'root', number: 1, answer: {
    status: 'error', content: '旧版原文', errorMessage: message, generationLanguages: previous,
  } }];
  const restored = await store.restoreBackup(backup);
  const old = await store.selectAnswerVersion(restored.id, chapter.id, 'root', { from: 2, version: 1 });
  expect(old).toMatchObject({ content: '旧版原文', generationLanguages: previous, errorMessage: message });
  const saved = (await store.exportBackup(restored.id))!;
  expect(saved).toMatchObject(study);
  expect(saved.answerVersions![0]!.answer.generationLanguages).toEqual(study);
  backup.answerVersions[0]!.answer.errorMessage += ' private extra text';
  const filtered = await store.restoreBackup(backup);
  expect(JSON.stringify(await store.exportBackup(filtered.id))).not.toContain('private extra text');
});

it('重启和恢复备份只更新中断中的内容，保留版本语言，过滤冒充固定提示的错误', async () => {
  const book = await sample();
  const { book: pending } = await store.mutateBook(book.id, b => {
    const chapter = b.chapters[0]!;
    chapter.status = 'generating';
    const root = chapter.nodes.root!;
    root.status = 'streaming';
    root.generationToken = 'interrupted';
    const turn = { question: '原问题', content: '已收部分', createdAt: b.createdAt, updatedAt: b.updatedAt };
    root.turns = [
      { ...turn, id: 'old', status: 'error', errorMessage: '已停止生成。' },
      { ...turn, id: 'new', status: 'streaming', generationLanguages: study },
    ];
  });
  store.close();
  store = new BookStore(dir);
  const recovered = (await store.exportBackup(book.id))!;
  const chapter = recovered.chapters[0]!;
  const root = chapter.nodes.root!;
  expect(chapter.errorMessage).toContain('restarted');
  expect(root.errorMessage).toContain('partial text');
  expect(root.turns![0]!.errorMessage).toBe('已停止生成。');
  expect(root.turns![1]).toMatchObject({ status: 'error', content: '已收部分', generationLanguages: study });
  expect(root.turns![1]!.errorMessage).toContain('follow-up');
  const saved = pending.chapters[0]!;
  expect((await store.restoreBackup(pending)).chapters).toEqual([{
    ...chapter, updatedAt: saved.updatedAt,
    nodes: { root: { ...root, updatedAt: saved.nodes.root!.updatedAt } },
  }]);
  root.errorMessage += ' private extra text';
  const restored = await store.restoreBackup(recovered);
  expect(restored).toMatchObject(study);
  expect(restored.chapters[0]!.nodes.root).toMatchObject({
    generationLanguages: study, errorMessage: 'The answer was interrupted. Try again.',
  });
});

it('界面错误逐请求选语言，语言设置变化后拒绝旧的自动调纲结果', async () => {
  const book = await sample();
  const chapterId = book.chapters[0]!.id;
  const basePlan = adaptationSnapshot(book);
  await store.setBookLanguages(book.id, { ...study, examAnswerLanguage: 'English' });
  await withUiLanguage('en', async () => {
    await expect(store.adaptOutlineNonDestructive(book.id, {}, { basePlan })).rejects.toThrow(/study settings/);
    await expect(store.deleteNodeSubtree(book.id, chapterId, 'absent', { confirmed: true, version: '' }))
      .rejects.toBeInstanceOf(MissingItemError);
    await expect(store.restoreBackup({ ...book, explanationLanguage: 'fr' })).rejects.toThrow(/invalid fields/);
    expect(new BackupTooLarge().message).toContain('Close LeafBook');
  });
  await expect(store.renameNode(book.id, chapterId, 'root', '')).rejects.toThrow('节点标题不能为空。');
  expect(new BackupTooLarge().message).toContain('请先退出应用');
});
