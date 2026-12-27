import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { BookStore } from '../src/storage/book-store.js';
import { currentQuiz } from '../src/ai/quiz-blocks.js';

it('随源码提供的虚构书能独立恢复、关联两份 PDF、核对页码，存疑题不会写入成绩', async () => {
  const example = new URL('../../examples/bounds/', import.meta.url);
  const input = JSON.parse(await readFile(new URL('study-book.json', example), 'utf8'));
  const dir = await mkdtemp(join(tmpdir(), 'sb-example-'));
  const store = new BookStore(dir);
  try {
    const restored = await store.restoreBackup(input);
    expect(restored.id).not.toBe(input.id);
    expect(restored.sources?.map(s => s.origin)).toEqual(['scope.pdf', 'practice.pdf']);
    for (const source of restored.sources!) {
      const pdf = await readFile(new URL(source.origin!, example));
      const result = await store.attachOriginalFile(restored.id, source.id, 'pdf', pdf);
      expect('source' in result && result.source.originalPdfBytes).toBe(pdf.length);
    }
    const book = (await store.getBook(restored.id, 'summary'))!;
    const chapter = book.chapters[0]!;
    const root = chapter.nodes[chapter.rootNodeId!]!;
    const exercise = root.citations!.find(c => c.tag === 'S2:p2')!;
    expect(store.citedText(book, [exercise])).toContain('greater than 4');
    const check = root.quality!.quizzes![0]!;
    const row = currentQuiz(root, check.id);
    expect(row.conflict).toBeTruthy();
    expect(row.item.options[1]).toBe('4');
    expect(chapter.nodes[root.childrenIds[0]!]!.turns).toHaveLength(2);
    expect(book.learningMode).toBe('review');
    await store.setBookLearningMode(book.id, 'deep');
    await expect(
      store.saveQuizAttempt({
        bookId: book.id,
        chapterId: chapter.id,
        nodeId: root.id,
        questionHash: check.id,
        questionText: row.item.question,
        options: row.item.options,
        selectedIndex: 1,
        correctIndex: row.item.answerIndex,
      }),
    ).rejects.toThrow(/存疑/);
    expect(await store.listQuizAttempts(book.id)).toEqual([]);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('老书库不自动加示例，清空后仍可主动打开', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sb-upgrade-'));
  let store = new BookStore(dir);
  try {
    const old = await store.createBook({
      title: '我的资料',
      overview: '',
      chapters: [{ title: '第一章', summary: '', keyConcepts: [] }],
    });
    store.close();
    store = new BookStore(dir);
    await store.openExample('startup');
    expect((await store.listBooks()).map(b => b.id)).toEqual([old.id]);
    await store.deleteBook(old.id);
    await store.openExample('startup');
    expect(await store.listBooks()).toEqual([]);
    expect((await store.openExample('requested'))?.sources).toHaveLength(2);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('第二个原件写入失败时撤销示例与两份文件，下次启动可以重试', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sb-rollback-'));
  const store = new BookStore(dir);
  const db = new DatabaseSync(join(dir, 'study-book.db'));
  try {
    db.exec(`CREATE TRIGGER simulate_failure BEFORE INSERT ON source_pdf_links
      WHEN EXISTS (SELECT 1 FROM source_pdf_links)
      BEGIN SELECT RAISE(ABORT, 'second PDF'); END`);
    await expect(store.openExample('startup')).rejects.toThrow(/second PDF/);
    expect(await store.listBooks()).toEqual([]);
    expect(await readdir(join(dir, 'pdf-originals'))).toEqual([]);
    db.exec('DROP TRIGGER simulate_failure');
    await store.openExample('startup');
    expect(await store.listBooks()).toHaveLength(1);
  } finally {
    db.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('新书库一次预装示例与两个原件，保留使用进度，手动删后不会自动复活', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sb-first-run-'));
  let store = new BookStore(dir);
  try {
    await Promise.all([store.openExample('startup'), store.openExample('startup')]);
    const shelf = await store.listBooks();
    expect(shelf).toHaveLength(1);
    expect(shelf[0]).toMatchObject({
      isExample: true,
      learningMode: 'review',
      sourceCount: 2,
      generatedChapterCount: 2,
    });
    const book = (await store.getBook(shelf[0]!.id, 'summary'))!;
    for (const source of book.sources!) {
      const link = store.getOriginalFile(book.id, source.id, 'pdf');
      expect(link?.size).toBeGreaterThan(0);
      expect(await readFile(link!.path)).toEqual(
        await readFile(new URL('../../examples/bounds/' + source.origin, import.meta.url)),
      );
    }
    const first = book.chapters[0]!;
    await store.updateNode(book.id, first.id, first.rootNodeId!, { mastery: 'mastered' });
    store.close();
    store = new BookStore(dir);
    await store.openExample('startup');
    const again = await store.openExample('requested');
    expect(again?.id).toBe(book.id);
    expect(again?.chapters[0]?.nodes[first.rootNodeId!]?.mastery).toBe('mastered');
    expect((await store.exportBackup(book.id))?.reviewCards).toEqual([]);
    await store.deleteBook(book.id);
    store.close();
    store = new BookStore(dir);
    await store.openExample('startup');
    expect(await store.listBooks()).toEqual([]);
    const [one, two] = await Promise.all([store.openExample('requested'), store.openExample('requested')]);
    expect(one?.id).not.toBe(book.id);
    expect(two?.id).toBe(one?.id);
    expect(await store.listBooks()).toHaveLength(1);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
