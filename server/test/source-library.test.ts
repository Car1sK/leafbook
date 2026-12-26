import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { extractAndVerifyCitations, groundChapterSources } from '../src/ai/source-context.js';
import { BookStore } from '../src/storage/book-store.js';
import { buildOutlineCorpusDigest } from '../src/ai/source-skeleton.js';
import { buildChapterLecturePrompt, buildOutlinePrompt, parseOutlineResponse } from '../src/ai/prompts.js';
import { extractPdfTextWithMeta } from '../src/ai/pdf-parser.js';
import { smallPdf } from './pdf-fixture.js';

let directory: string;
let store: BookStore;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'study-library-'));
  store = new BookStore(directory);
});

it.each(['## CHAPTER 7', 'Lecture 8', 'Exercises', '第8讲', '## 8 Kinematics'])('重建旧书目段内 %s 的索引，原文和行号不变，重启不重复写入', async title => {
  const content = ['<!-- page:1 -->','A lesson','<!-- ref-section:start -->','## References','onlybib',
    '<!-- page:2 -->',title,'recallableword','<!-- ref-section:end -->'].join('\n');
  const b = await store.createBook({title:'测试',overview:'',chapters:[{title:'课',summary:'',keyConcepts:[]}],
    sources:[{kind:'file',title:'Book',content}]});
  store.database.exec(`INSERT OR IGNORE INTO schema_meta(key,value) VALUES ('chapter_reference_boundary_v1','1');
    DELETE FROM schema_meta WHERE key='chapter_reference_boundary_v2';
    DELETE FROM source_chunks WHERE page_num=2; DELETE FROM source_chunks_fts WHERE text LIKE '%recallableword%'`);
  store.close();
  store = new BookStore(directory);
  const hits = await store.searchSourceChunks(b.id,'recallableword');
  expect(hits).toMatchObject([{pageNum:2,lineStart:7}]);
  expect(await store.searchSourceChunks(b.id,'onlybib')).toHaveLength(0);
  const saved = await store.getBookSource(b.id,b.sources![0]!.id);
  expect(saved?.content).toBe(content);
  expect(saved?.meta?.referencesExcludedCount).toBe(1);
  store.close();
  store = new BookStore(directory);
  expect(await store.searchSourceChunks(b.id,'recallableword')).toEqual(hits);
});

afterEach(async () => {
  store.close();
  await rm(directory, { recursive: true, force: true });
});

it('新 PDF 和旧跨章标记入库后，检索能回到各讲和习题的原页，查不到中间的书目', async () => {
  const page = (...lines: string[]) => 'BT /F1 12 Tf 40 700 Td ' +
    lines.map(line => '(' + line + ') Tj').join(' 0 -22 Td ') + ' ET';
  const parsed = await extractPdfTextWithMeta(smallPdf(
    page(...Array(15).fill('The earlier lessons cover the fundamentals of motion.')),
    page('References', '7 Smith J. Introductory mechanics, 2018', '8 A Study of Ellipses', '[9] onlybib'),
    page('Lecture 8', '1. Work through angularmomentum'),
    page('Bibliography', '[1] laterbib'),
    page('Exercises', '1. Explain centrifugalforce'),
  ));
  expect(parsed.meta).toMatchObject({ pageCount: 5, referencesExcludedCount: 4 });
  const legacy = parsed.content.replaceAll('<!-- ref-section:end -->\n', '')
    .replace('<!-- ref-section:start -->\n## Bibliography', '## Bibliography') + '\n<!-- ref-section:end -->';
  const b = await store.createBook({ title: '讲义', overview: '', chapters: [{ title: '力学', summary: '', keyConcepts: [] }],
    sources: [parsed.content, legacy].map((content, i) => ({ kind: 'file', title: 'course' + i + '.pdf',
      content, meta: { docFormat: 'pdf', pageCount: 5 } })) });
  store.close();
  store = new BookStore(directory);
  for (const [i, content] of [parsed.content, legacy].entries()) {
    const id = b.sources![i]!.id;
    const saved = await store.getBookSource(b.id, id);
    expect(saved?.content).toBe(content);
    expect(saved?.pageCheck).toMatchObject({ indexedPages: 3, references: '2、4' });
    for (const [word, pageNum, heading] of [['angularmomentum', 3, 'Lecture 8'], ['centrifugalforce', 5, 'Exercises']] as const) {
      expect(await store.searchSourceChunks(b.id, word, 8, [id])).toMatchObject([{
        pageNum, lineStart: content.split('\n').indexOf(heading) + 1,
      }]);
    }
  }
  expect(await store.searchSourceChunks(b.id, 'onlybib laterbib Smith Ellipses')).toHaveLength(0);
});

const source = (i: number) => ({
  title: '第' + i + '讲 ' + '长标题'.repeat(29),
  kind: 'file' as const, content: '主题' + i + ' mechanics' + i + ' notes and samples.\n' + '课程的正文与推导过程'.repeat(16),
});

it('300 份复习资料每份都参与提纲，最后一份可绑定，资料不会因标题太长被跳过', () => {
  const docs = Array.from({ length: 300 }, (_, i) => source(i + 1));
  const digest = buildOutlineCorpusDigest(docs, { totalBudgetChars: 45_000 });
  expect(digest.length).toBeLessThanOrEqual(45_000);
  const prompt = buildOutlinePrompt({ title: '课程复习', learningMode: 'review', sources: docs }).messages[0]!.content;
  for (const text of [digest, prompt]) {
    expect([...text.matchAll(/\[S(\d+)\]/g)].map(m => Number(m[1]))).toEqual(docs.map((_, i) => i + 1));
    expect(text).toContain('mechanics300');
  }
  const refs = docs.map((_, i) => 'S' + (i + 1));
  const parsed = parseOutlineResponse(JSON.stringify({ chapters: [{ title: '综合复习', sourceRefs: refs }] }));
  expect(parsed.chapters[0]?.sourceRefs).toEqual(refs);
});

it('逐份入库，隐藏草稿，重启可继续，建书原子转正且超限不截断，打开和编辑只读元数据', async () => {
  let draftId: string | undefined;
  const ids: string[] = [];
  const spy = store.database;
  spy.exec('CREATE TEMP TABLE inserted(i INTEGER); CREATE TEMP TRIGGER counts AFTER INSERT ON source_chunks BEGIN INSERT INTO inserted VALUES(1); END;');
  for (let i = 1; i <= 300; i++) {
    const result = await store.stageSource(draftId, source(i));
    draftId = result.draftId;
    expect(result.source).not.toHaveProperty('content');
    ids.push(result.source.id);
  }
  expect(spy.prepare('SELECT count(*) AS n FROM inserted').get()?.n).toBe(300);
  expect(await store.listBooks()).toHaveLength(0);
  await expect(store.stageSource(draftId, source(301))).rejects.toThrow(/300/);
  store.close();
  store = new BookStore(directory);
  const batch = { id: draftId!, sourceIds: ids };
  const base = { title: '课程', learningMode: 'review' as const, overview: '测试', chapters: [
    { title: '综合复习', summary: '', keyConcepts: [], sourceRefs: ids.map((_, i) => 'S' + (i + 1)) },
  ] };
  await expect(store.createBook({ ...base, sourceDraft: { ...batch, sourceIds: ids.slice(1) } })).rejects.toThrow(/资料/);
  expect(await store.listBooks()).toHaveLength(0);
  const digest = await store.readDraft(batch);
  expect(digest[299]?.meta?.skeletonSummary).toContain('mechanics300');
  expect(digest[0]).not.toHaveProperty('content');
  store.database.exec("CREATE TEMP TRIGGER no_reindex BEFORE INSERT ON source_chunks BEGIN SELECT RAISE(ABORT,'unexpected full reindex'); END;");
  const book = await store.createBook({ ...base, sourceDraft: batch });
  expect(book.chapters[0]!.sourceRefs).toEqual(ids);
  expect(book.sources).toHaveLength(300);
  expect(book.sources![299]).not.toHaveProperty('content');
  expect(await store.listBooks()).toHaveLength(1);
  await expect(store.createBook({ ...base, sourceDraft: batch })).rejects.toThrow(/资料/);
  const light = (await store.getBook(book.id, 'summary'))!;
  expect(light.sources![0]).not.toHaveProperty('content');
  expect(light.sources![0]!.meta).not.toHaveProperty('skeletonSummary');
  expect((await store.getBookSource(book.id, ids.at(-1)!))?.content).toContain('mechanics300');
  const changed = await store.setBookFocusDirective(book.id, '主攻第三百讲');
  expect(changed.sources![1]).not.toHaveProperty('content');
  expect((await store.searchSourceChunks(book.id, 'mechanics300', 10, ids))[0]?.sourceId).toBe(ids.at(-1));
  const grounded = await groundChapterSources(light.sources!, 'mechanics300', 18_000, ids,
    (query, refs) => store.searchSourceChunks(book.id, query, 30, refs));
  expect(grounded.promptText).toContain('mechanics300');
  expect(grounded.citations[0]?.sourceId).toBe(ids[299]);
  expect(grounded.citations[0]?.tag).toMatch(/^S300:/);
  expect(grounded.promptText.length).toBeLessThanOrEqual(18_000);
  expect(extractAndVerifyCitations('错误 [S3]，真实 [S300]', grounded.citations, light.sources).map(c => c.tag)).toEqual(['S300']);
  expect((await store.getBook(book.id))?.sources?.[0]?.content).toContain('mechanics1');
});

it('草稿撤下和过期时同步回收索引，已完成的资料不受影响', async () => {
  const draft = await store.stageSource(undefined, source(1));
  await store.removeDraftSource(draft.draftId, draft.source.id);
  const next = await store.stageSource(draft.draftId, source(2));
  const permanent = await store.createBook({title: '留存', overview: '', sources:[source(3)],
    chapters:[{title:'本章',summary:'',keyConcepts:[]}]});
  store.expireDrafts(Date.now() + 25 * 3600_000);
  await expect(store.readDraft({id:next.draftId,sourceIds:[next.source.id]})).rejects.toThrow(/资料/);
  for (const table of ['sources', 'source_chunks', 'source_chunks_fts']) {
    expect(store.database.prepare('SELECT COUNT(*) AS n FROM ' + table).get()?.n).toBe(1);
  }
  expect((await store.getBook(permanent.id))?.sources![0]?.content).toContain('mechanics3');
});

it('旧书没有摘要或仍保留旧的课件占位时，调整目录也能读到内容，不把原文装进目录', async () => {
  const book = await store.createBook({ title: '旧书', overview: '', chapters: [{ title: '复习', summary: '', keyConcepts: [] }],
    sources: [source(1), { title: '无标题课件', kind: 'file', content: '<!-- page:1 -->\n角动量与惯性矩' }] });
  const mutate = store.database.prepare('UPDATE sources SET meta_json=? WHERE book_id=? AND id=?');
  mutate.run(null, book.id, book.sources![0]!.id);
  mutate.run(JSON.stringify({docFormat:'pptx', slideCount:1, skeletonSummary:'无标题课件\np.1 无文字标题'}), book.id, book.sources![1]!.id);
  const outline = (await store.getBook(book.id, 'outline'))!.sources!;
  expect(outline[0]?.meta?.skeletonSummary).toContain('mechanics1');
  expect(outline[1]?.meta?.skeletonSummary).toContain('角动量与惯性矩');
  expect(outline.every(s => s.content === undefined)).toBe(true);
  expect((await store.getBook(book.id, 'summary'))!.sources!.every(s => !s.meta?.skeletonSummary && !s.content)).toBe(true);
});

it('正文、标题同等命中时优先标题，限定章节后只返回绑定资料', async () => {
  const book = await store.createBook({title:'对照检索', overview:'', chapters:[{title:'力学',summary:'',keyConcepts:[]}],
    sources: [
      { title:'physics', kind:'text', content:'traction model introduction' },
      { title:'traction', kind:'text', content:'physics model introduction' },
    ]});
  const [body, title] = book.sources!;
  const hits = await store.searchSourceChunks(book.id, 'traction');
  expect(hits.map(hit => hit.sourceId)).toEqual([title!.id, body!.id]);
  expect(hits[0]!.score).toBeLessThan(hits[1]!.score);
  expect((await store.searchSourceChunks(book.id, 'traction', 8, [body!.id])).map(h => h.sourceId)).toEqual([body!.id]);
});

it('每页加上标题和出处后超预算时，短文件的末页也能检索到', async () => {
  const content = Array.from({length:87},(_,i) => '<!-- page:'+(i+1)+' -->\n## Introductory material for the lesson\n' +
    (i===86 ? 'lastpageanchor' : 'Course outline. '.repeat(8))).join('\n');
  expect(content.length).toBeLessThan(18_000);
  const book = await store.createBook({title:'材料',overview:'',chapters:[{title:'课',summary:'',keyConcepts:[]}],
    sources:[{title:'A long course title printed above every individual excerpt',kind:'file',content}]});
  const view = (await store.getBook(book.id,'summary'))!;
  for (const input of [book,view]) {
    const result = await store.groundSources(input,'lastpageanchor',18_000,[book.sources![0]!.id]);
    expect(result.citations.map(c=>c.pageNum)).toContain(87);
    expect(result.promptText).toContain('lastpageanchor');
    expect(result.promptText.length).toBeLessThanOrEqual(18000);
  }
});

it('无法直接命中时逐份补读已绑定的多个片段，保留原位置，也不让开头几份一直占满', async () => {
  const docs = Array.from({length: 40}, (_, i) => ({
    title:'材料' + (i+1), kind:'text' as const, content: Array.from({length: 30}, (_, n) =>
      '第' + (i+1) + '份 第' + (n+1) + '段 ' + '课堂笔记'.repeat(170)).join('\n'),
  }));
  const book = await store.createBook({title:'材料', overview:'', chapters:[{title:'第一章',summary:'',keyConcepts:[]}], sources:docs});
  const last = book.sources!.at(-1)!;
  const selected = await store.groundSources(book, 'nomatchterm', 10_000, [last.id]);
  expect(selected.promptText.length).toBeLessThanOrEqual(10_000);
  expect(selected.promptText).toContain('第40份 第8段');
  expect(selected.promptText).toContain('第40份 第30段');
  expect(selected.citations.length).toBeGreaterThan(2);
  expect(selected.citations.every(c => c.sourceId === last.id)).toBe(true);
  const all = await store.groundSources(book, 'nomatchterm', 10_000);
  expect(all.citations.some(c => c.sourceId === last.id)).toBe(true);
  expect(all.citations.some(c => c.sourceId === book.sources![0]!.id)).toBe(true);
});

it('18 份长讲义同样相关时，单份的重复标题不能占满讲解摘录，特有词仍精准命中', async () => {
  const sources = Array.from({length:18}, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return { title:'thermodynamics ' + n, kind:'text' as const,
      content: ('example derivation' + n + ' ' + '物理公式与推导步骤'.repeat(95) + '\n').repeat(68) };
  });
  const book = await store.createBook({title:'长讲义',learningMode:'review',overview:'',
    chapters:[{title:'复习',summary:'',keyConcepts:[]}], sources});
  const current = (await store.getBook(book.id, 'summary'))!;
  const all = current.sources!.map(s => s.id);
  const general = await store.groundSources(current, 'thermodynamics', 18_000, all);
  expect(new Set(general.citations.map(c => c.sourceId)).size).toBeGreaterThanOrEqual(8);
  expect(general.promptText.length).toBeLessThanOrEqual(18_000);
  expect(general.excerptChars).toBeGreaterThan(10_800);
  const targeted = await store.groundSources(current, 'thermodynamics derivation18', 18_000, all);
  expect(targeted.promptText).toContain('derivation18');
  const specific = await store.groundSources(current, 'derivation18', 18_000, all);
  expect(new Set(specific.citations.map(c => c.sourceId))).toEqual(new Set([all.at(-1)]));
});

it('逐题精讲先完整取回点名作业与考试范围，不让长教材或同名前缀挤掉第 1 页', async () => {
  const sources = Array.from({length:10}, (_,i) => ({
    title:'教材' + (i + 1),kind:'file' as const,
    content:('method function parameter return def 14 第十四题方法 ' + '相关教材内容'.repeat(147) + '\n').repeat(90),
  }));
  sources[0]!.title = 'HW30';
  const pages = [[1,2,3],[4,5,6],[7,8,9,10],[11,12,13],[14]];
  sources[2] = {title:'HW3', kind:'file',content:pages.map((ns, i) =>
    '<!-- page:' + (i+1) + ' -->\n' + ns.map(n => '## Problem '+n+'\n' + 'independent equation '.repeat(11)).join('\n')).join('\n')};
  sources[9] = {title:'考试大纲',kind:'file',content:'只考线性常微分方程；边界唯一凭据 scope_xyz'};
  const book = await store.createBook({title:'课程', overview:'', learningMode:'review', sources,
    chapters:[{title:'HW3逐题精讲',summary:'依照 S10 的范围，第1至14题逐题讲解方法',keyConcepts:[],
      sourceRefs:['S3','S10','S1','S2','S4','S5','S6','S7','S8','S9']}]});
  const current = (await store.getBook(book.id, 'summary'))!;
  const ch = current.chapters[0]!;
  const ground = await store.groundSources(current, ch.title + ' ' + ch.summary, 18_000, ch.sourceRefs);
  const text = ground.promptText;
  expect([...text.matchAll(/## Problem (\d+)/g)].map(m => Number(m[1]))).toEqual(Array.from({length:14}, (_,i) => i+1));
  expect(text).toContain('scope_xyz');
  expect(ground.citations.filter(c => c.sourceIndex === 3).map(c => c.tag)).toEqual(['S3:p1','S3:p2','S3:p3','S3:p4','S3:p5']);
  expect(ground.citations.some(c => c.sourceIndex === 10)).toBe(true);
  expect(text.length).toBeLessThanOrEqual(18_000);
});

it('首讲、重讲与续讲都循点名材料的原页取题，沿用旧题号范围，不复制过期缺页判断', async () => {
  const base = await store.createBook({
    title:'示例', overview:'按顺序逐题讲', learningMode:'review',
    chapters:[{title:'HW3逐题',summary:'按 S3 划定的范围',keyConcepts:[],sourceRefs:['S1','S2','S3']}],
    sources:[
      {title:'HW30',kind:'file',content:'other '.repeat(4000)},
      {title:'HW3',kind:'file',content:'<!-- page:1 -->\n## Problem 1\ny^{(4)}\n## Problem 2\nsecond\n## Problem 3\nthird\n<!-- page:2 -->\n## Problem 4\nfourth'},
      {title:'大纲',kind:'text',content:'重要范围'},
    ],
  });
  const book = (await store.getBook(base.id,'summary'))!;
  const chapter = book.chapters[0]!;
  const refs = chapter.sourceRefs!;
  chapter.outline = {createdAt:book.createdAt,parts:[{id:'p1',index:1,title:'第1至3题',goal:'缺页时用自拟题'}]};
  const ground = await store.groundSources(book, 'HW3逐题 第1至3题',18_000,refs,chapter.summary);
  const prompt = buildChapterLecturePrompt(book, chapter, {groundedSources:ground});
  const text = prompt.messages[0]!.content;
  expect(text).toContain('第1至3题');
  expect(text).not.toContain('缺页时用自拟题');
  expect(text).toContain('重要范围');
  expect(text).toContain('y^{(4)}');
  expect(ground.citations[0]).toMatchObject({sourceIndex:2,pageNum:1});
  expect(ground.citations[1]).toMatchObject({sourceIndex:2,pageNum:2});
  expect(ground.citations[2]?.sourceIndex).toBe(3);
});
