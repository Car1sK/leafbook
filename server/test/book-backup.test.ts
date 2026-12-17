import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BookStore, exportBookJson } from '../src/storage/book-store.js';
import { deletionScope, deletionVersion } from '../src/outline-snapshot.js';
import type { BookBackup } from '../src/storage/backup-schema.js';
import type { Book } from '../src/types.js';
import { questionFixture, quizMarkdown } from './quiz-fixture.js';

let dir: string;
let store: BookStore;
let original: Book;
const now = '2026-01-20T08:35:00.000Z';
const question = {
  nodeId: 'root', selectedIndex: 0, ...questionFixture('求导的结果是？', ['0', '1'], 1, '一次函数的斜率是常数。'),
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'study-book-backup-'));
  store = new BookStore(dir);
  original = await store.createBook({
    title: '数学复习', overview: '微积分', focusDirective: '先举例子', learningMode: 'deep',
    referenceAnchors: [{ name: '数学', role: '参考', kind: 'course', confidence: 'high', url: 'https://example.edu/math' }],
    diagnostic: {
      questions: [{ id: 'q1', question: '学过吗？', options: ['是', '否'], topicTag: '导数' }],
      answers: [{ questionId: 'q1', selectedIndex: 0, selectedText: '是' }], completedAt: now, summary: '学过',
    },
    sources: [{ id: 'src_1', kind: 'file', title: '讲义', origin: '讲义.md', content: 'sourcetoken 原文' }],
    chapters: [
      { title: '导数', summary: '', keyConcepts: ['导数'], sourceRefs: ['src_1'] },
      { title: '积分', summary: '', keyConcepts: [] },
    ],
  });
  const chapterId = original.chapters[0]!.id;
  await store.mutateBook(original.id, b => {
    const ch = b.chapters[0]!;
    ch.rootNodeId = 'root';
    ch.status = 'ready';
    ch.outline = { parts: [{ id: 'p1', index: 1, title: '第一讲', goal: '求导', nodeId: 'root' }], createdAt: now };
    ch.nodes.root = {
      id: 'root', kind: 'lecture', title: '第一讲', content: 'lecturenode 导数' + quizMarkdown(question), status: 'ready',
      childrenIds: ['child'], parentId: null, createdAt: now, updatedAt: now, outlinePartId: 'p1',
      usage: { inputTokens: 200, outputTokens: 150, cachedTokens: 100 },
      citations: [{
        tag: 'S1', sourceId: 'src_1', sourceIndex: 1, sourceTitle: '讲义', sourceKind: 'file',
        sourceOrigin: '讲义.md', lineStart: 1, lineEnd: 1, snippet: '原文',
      }],
    };
    ch.nodes.child = {
      id: 'child', kind: 'leaf', title: '旁支', content: '有效内容', status: 'ready', childrenIds: [],
      parentId: 'root', createdAt: now, updatedAt: now, anchor: { quote: '导数', prefix: '', suffix: '' },
    };
    b.chapters[1]!.archived = true;
  });
  await store.saveQuizAttempt({ ...question, bookId: original.id, chapterId });
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

function cardRows(id: string) {
  return store.database.prepare('SELECT * FROM review_cards WHERE book_id = ? ORDER BY card_type').all(id)
    .map(({ id: _id, book_id: _bookId, ...fields }) => fields);
}

describe('单书备份', () => {
  it('超过列表上限的答题和三类卡片逐字段恢复，重开后重复答题及复习只更新新书', async () => {
    const chapterId = original.chapters[0]!.id;
    const ref = { bookId: original.id, chapterId, nodeId: 'root' };
    for (let i = 0; i < 205; i++) await store.saveQuizAttempt({ ...question, ...ref, selectedIndex: 1 });
    const db = store.database;
    if (!db.prepare("SELECT 1 FROM pragma_table_info('review_cards') WHERE name = 'last_rated_at'").get()) {
      db.exec('ALTER TABLE review_cards ADD COLUMN last_rated_at TEXT');
    }
    const card = store.reviewEngine.getDueSummary({ bookId: original.id }).cards[0]!;
    store.reviewEngine.rateCard(card.id, 2);
    await store.updateNode(original.id, chapterId, 'root', { mastery: 'mastered' });
    const check = { userExplanation: '未掌握', feedback: '缺少斜率', passed: false, checkedAt: now };
    await store.saveFeynmanCheck(original.id, chapterId, 'root', check);
    db.prepare('UPDATE review_cards SET last_rated_at = ?, elapsed_days = 5.5 WHERE id = ?').run(now, card.id);
    const backup = (await store.exportBackup(original.id))!;
    expect(backup.quizAttempts).toHaveLength(206);
    expect(backup.reviewCards).toHaveLength(3);
    expect(backup.reviewCards.find(c => c.id === card.id)).toMatchObject({ lastRatedAt: now, elapsedDays: 5.5 });
    const rows = cardRows(original.id);
    const first = await store.restoreBackup(backup);
    const second = await store.restoreBackup(backup);
    expect(new Set([original.id, first.id, second.id]).size).toBe(3);
    store.close();
    store = new BookStore(dir);
    const restored = (await store.exportBackup(first.id))!;
    expect(restored.quizAttempts.map(({ id, bookId, ...r }) => r))
      .toEqual(backup.quizAttempts.map(({ id, bookId, ...r }) => r));
    expect(restored.quizAttempts.every(a => a.bookId === first.id)).toBe(true);
    expect(restored.reviewCards.every(c => c.bookId === first.id)).toBe(true);
    expect(cardRows(first.id)).toEqual(rows);
    expect(cardRows(second.id)).toEqual(rows);
    expect(restored.chapters).toEqual(backup.chapters);
    expect(restored.sources).toEqual(backup.sources);
    expect(restored.diagnostic).toEqual(backup.diagnostic);
    expect(restored.referenceAnchors).toEqual(backup.referenceAnchors);
    expect(await store.searchNodes('lecturenode', { bookId: first.id })).toHaveLength(1);
    expect(await store.searchSourceChunks(first.id, 'sourcetoken')).toHaveLength(1);
    const ids = restored.reviewCards.map(c => c.id);
    await store.saveQuizAttempt({ ...question, ...ref, bookId: first.id });
    await store.saveFeynmanCheck(first.id, chapterId, 'root', check);
    await store.updateNode(first.id, chapterId, 'root', { mastery: 'mastered' });
    const newQuiz = restored.reviewCards.find(c => c.cardType === 'quiz')!;
    store.reviewEngine.rateCard(newQuiz.id, 3);
    expect((await store.exportBackup(first.id))!.reviewCards.map(c => c.id)).toEqual(ids);
    expect(cardRows(first.id)).not.toEqual(rows);
    expect(cardRows(second.id)).toEqual(rows);
    expect(await store.exportBackup(original.id)).toEqual(backup);
  });

  it('旧版 Book 恢复为静态副本，清除绝对路径、同步入口和所有生成令牌，保留未完正文', async () => {
    const { backupVersion, quizAttempts, reviewCards, ...book } = (await store.exportBackup(original.id))!;
    const legacy = JSON.parse(exportBookJson(book)) as Book;
    const ch = legacy.chapters[0]!;
    const path = 'C:\\fictional\\snapshot.ts';
    ch.sourceRefs = ['S1'];
    ch.status = 'generating';
    Object.assign(ch.nodes.root!, { status: 'streaming', generationToken: 'dead' });
    ch.nodes.child!.generationToken = 'stale';
    Object.assign(legacy.sources![0]!, { kind: 'local-file', origin: path, meta: { mtimeMs: 1000, docFormat: 'code' } });
    Object.assign(ch.nodes.root!.citations![0]!, { sourceKind: 'local-file', sourceOrigin: path });
    const copy = await store.restoreBackup(legacy);
    const saved = (await store.exportBackup(copy.id))!;
    expect(saved.quizAttempts).toEqual([]);
    expect(saved.reviewCards).toEqual([]);
    expect(saved.sources![0]).toMatchObject({ kind: 'file', content: 'sourcetoken 原文', meta: { docFormat: 'code' } });
    expect(saved.sources![0]).not.toHaveProperty('origin');
    expect(saved.chapters[0]!.sourceRefs).toEqual(['src_1']);
    expect(saved.chapters[0]!.status).toBe('error');
    expect(saved.chapters[0]!.nodes.root).toMatchObject({ content: 'lecturenode 导数' + quizMarkdown(question), status: 'error' });
    expect(JSON.stringify(saved)).not.toMatch(/fictional|local-file|generationToken|mtimeMs/);
    expect((await store.refreshStaleLocalSources(copy.id)).refreshedIds).toEqual([]);
    expect(store.database.prepare('SELECT COUNT(*) AS n FROM nodes WHERE book_id = ? AND generation_token IS NOT NULL').get(copy.id)?.n).toBe(0);
  });

  it('移动划词后删除原位置，旧引用与选词仍能备份恢复，不复活已删除的内容', async () => {
    const ch = original.chapters[0]!;
    await store.mutateBook(original.id, book => {
      const nodes = book.chapters[0]!.nodes;
      nodes.child!.childrenIds = ['quoted'];
      nodes.quoted = { ...nodes.child!, id:'quoted', parentId:'child', childrenIds:[], anchor:{quote:'词句',prefix:'',suffix:''} };
    });
    const moved = await store.updateNode(original.id, ch.id, 'quoted', {parentId:'root'});
    expect(moved.node.anchor?.sourceNodeId).toBe('child');
    const snap = deletionScope(moved.book!.chapters[0]!, 'child');
    await store.deleteNodeSubtree(original.id, ch.id, 'child', {confirmed:true,version:await deletionVersion(snap.snapshot)});
    await store.deleteBookSource(original.id, 'src_1');
    const backup = (await store.exportBackup(original.id))!;
    const anchor = backup.chapters[0]!.nodes.quoted!.anchor!;
    expect(anchor.sourceNodeId).toBeUndefined();
    anchor.sourceNodeId = 'legacy_missing';
    const copy = await store.restoreBackup(backup);
    expect(copy.chapters[0]!.nodes.quoted!.anchor).toEqual({quote:'词句',prefix:'',suffix:''});
    expect(copy.chapters[0]!.nodes.root!.citations?.[0]?.snippet).toBe('原文');
    expect(copy.sources).toEqual([]);
  });

  it('新备份不暴露本地来源路径，恢复代码快照不会改变原书的关联', async () => {
    await store.addBookSource(original.id, {
      kind: 'local-file', title: 'demo.ts', content: 'const snapshot = true;',
      origin: 'C:\\fixture-only\\demo.ts', meta: { docFormat: 'code', mtimeMs: 1234 },
    });
    const snapshot = (await store.exportBackup(original.id))!;
    expect(JSON.stringify(snapshot)).not.toContain('fixture-only');
    const copy = await store.restoreBackup(snapshot);
    expect(copy.sources![1]).toMatchObject({ kind: 'file', content: 'const snapshot = true;' });
    expect(copy.sources![1]).not.toHaveProperty('origin');
    const hash = snapshot.sources![1]!.meta?.contentHash;
    expect(hash).toMatch(/^[a-f0-9]{16}$/);
    snapshot.sources![1]!.content = 'const snapshot = null;';
    const changed = await store.restoreBackup(snapshot);
    expect(changed.sources![1]!.meta?.contentHash).not.toBe(hash);
    expect(store.database.prepare("SELECT kind FROM sources WHERE book_id = ? AND title = 'demo.ts'").get(original.id)?.kind).toBe('local-file');
  });

  it('版本、书号、树、提纲、资料、错题和调度字段均严格校验，坏备份不落库', async () => {
    const backup = (await store.exportBackup(original.id))!;
    const corruptions: Array<(b: BookBackup) => void> = [
      b => { Object.assign(b, { backupVersion: 2 }); },
      b => { Reflect.deleteProperty(b, 'backupVersion'); },
      b => { Reflect.deleteProperty(b, 'quizAttempts'); },
      b => { b.id = '../unsafe'; },
      b => { b.chapters.push(b.chapters[0]!); },
      b => { b.chapters[0]!.rootNodeId = 'gone'; },
      b => { b.chapters[0]!.nodes.root!.childrenIds = []; },
      b => { b.chapters[0]!.nodes.child!.childrenIds = ['root']; },
      b => {
        const nodes = b.chapters[0]!.nodes;
        nodes.root!.childrenIds = [];
        nodes.child!.childrenIds = ['child'];
        nodes.child!.parentId = 'child';
      },
      b => { b.chapters[0]!.nodes.child!.id = 'constructor'; },
      b => { b.chapters[0]!.outline!.parts[0]!.nodeId = 'child'; },
      b => { b.chapters[1]!.outline = b.chapters[0]!.outline; },
      b => { b.chapters[0]!.sourceRefs = ['missing']; },
      b => { b.sources![0]!.charCount++; },
      b => { b.sources![0]!.kind = 'url'; b.sources![0]!.origin = 'http://127.1/'; },
      b => { b.referenceAnchors![0]!.url = 'file:///etc/invalid'; },
      b => { b.quizAttempts[0]!.bookId = 'book_other'; },
      b => { b.quizAttempts[0]!.chapterId = b.chapters[1]!.id; },
      b => { b.quizAttempts[0]!.questionHash = 'wrong'; },
      b => { b.reviewCards[0]!.nodeId = 'child'; },
      b => { b.reviewCards[0]!.bookId = 'book_other'; },
      b => { b.reviewCards.push(b.reviewCards[0]!); },
      b => { b.reviewCards[0]!.prompt.correctIndex = 7; },
      b => { b.reviewCards[0]!.scheduledDays = -1; },
      b => { b.reviewCards[0]!.state = 4; },
      b => { b.reviewCards[0]!.dueAt = '不是日期'; },
    ];
    for (const corrupt of corruptions) {
      const input = structuredClone(backup);
      corrupt(input);
      await expect(store.restoreBackup(input), String(corrupt)).rejects.toThrow();
    }
    expect(await store.listBooks()).toHaveLength(1);
    expect(await store.exportBackup(original.id)).toEqual(backup);
  });

  it('写复习卡失败会回滚书本、章节、答题、资料及两类全文索引', async () => {
    const backup = await store.exportBackup(original.id);
    store.database.exec(`CREATE TEMP TRIGGER stop_restore BEFORE INSERT ON review_cards
      BEGIN SELECT RAISE(ABORT, '模拟写入失败'); END`);
    await expect(store.restoreBackup(backup)).rejects.toThrow('模拟写入失败');
    expect(await store.listBooks()).toHaveLength(1);
    for (const table of ['chapters', 'nodes', 'sources', 'source_chunks', 'source_chunks_fts', 'nodes_fts', 'quiz_attempts', 'review_cards']) {
      expect(store.database.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE book_id <> ?`).get(original.id)?.n, table).toBe(0);
    }
    expect(await store.exportBackup(original.id)).toEqual(backup);
  });
});

it('公开数字地址的静态网页资料可以离线备份，私有地址仍然拒绝', async () => {
  const snapshot = (await store.exportBackup(original.id))!;
  Object.assign(snapshot.sources![0]!, {kind:'url', origin:'https://1.1.1.1/docs'});
  const copy = await store.restoreBackup(snapshot);
  expect((await store.exportBackup(copy.id))?.sources?.[0]?.origin).toBe('https://1.1.1.1/docs');
  snapshot.sources![0]!.origin='http://192.168.1.1/site';
  await expect(store.restoreBackup(snapshot)).rejects.toThrow(/网页来源/);
});
