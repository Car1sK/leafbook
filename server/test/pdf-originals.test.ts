import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import { encode } from 'fast-png';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { parseDocument } from '../src/ai/document-parser.js';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { BookStore } from '../src/storage/book-store.js';
import { extractPdfTextWithMeta } from '../src/ai/pdf-parser.js';
import { smallPdf } from './pdf-fixture.js';

const pdf = smallPdf('BT /F1 12 Tf 40 600 Td (Course notes page one) Tj ET' + ' '.repeat(330_000),
  'BT /F1 12 Tf 40 600 Td (Second page, the characteristic equation) Tj ET');
const chapters = [{ title: '练习', summary: '资料', keyConcepts: [] }];
let store: BookStore;
let directory: string;
let host: string;
let server: ReturnType<typeof createServer>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'study-pdf-'));
  store = new BookStore(directory);
  server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  host = 'http://127.0.0.1:' + port;
  server.on('request', createApp({ port, bookStore: store } as CreateAppOptions));
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  store.close();
  await rm(directory, {recursive:true, force:true});
});

const originalUrl = (bookId: string, sourceId: string) => host + '/api/books/' + bookId + '/sources/' + sourceId + '/original.pdf';
const upload = (url: string, data = pdf, name = 'course.pdf') => fetch(url, {method:'POST', body:new Uint8Array(data),
  headers: {origin:host, 'content-type':'application/octet-stream', 'x-file-name':name}});

it('逐份导入 PDF，草稿不可预览，建书后只按需返回原件，支持跨块读取', async () => {
  const staged = await upload(host + '/api/source-drafts/pdf');
  expect(staged.status).toBe(201);
  const {draftId,source} = await staged.json();
  expect(source.originalPdfBytes).toBe(pdf.length);
  expect(source.content).toBeUndefined();
  const url = originalUrl(draftId, source.id);
  expect((await fetch(url)).status).toBe(404);
  const created = await fetch(host + '/api/books', { method:'POST', headers: {origin:host,'content-type':'application/json'},
    body:JSON.stringify({title:'数学复习', learningMode:'review',chapters,sourceDraft:{id:draftId,sourceIds:[source.id]}}) });
  expect(created.status).toBe(201);
  const result = await created.json();
  expect(result.book.sources[0].originalPdfBytes).toBe(pdf.length);
  const summary = await fetch(host + '/api/books/' + draftId);
  const text = await summary.text();
  expect(text.length).toBeLessThan(4000);
  expect(JSON.parse(text).book.sources[0].originalPdfBytes).toBe(pdf.length);
  const section = await fetch(url, { headers:{range:'bytes=65000-271110'} });
  expect(section.status).toBe(206);
  expect(section.headers.get('content-range')).toBe('bytes 65000-271110/' + pdf.length);
  expect(section.headers.get('content-type')).toContain('application/pdf');
  expect(Buffer.from(await section.arrayBuffer()).equals(pdf.subarray(65000,271111))).toBe(true);
  const full = await fetch(url);
  expect(full.status).toBe(200);
  expect(Buffer.from(await full.arrayBuffer()).equals(pdf)).toBe(true);
  expect((await fetch(url,{headers:{range:'bytes=99999999-'}})).status).toBe(416);
  expect((await fetch(url,{headers:{origin:'https://example.org'}})).status).toBe(403);
  const other = await store.createBook({ title:'另一本书', overview:'',chapters });
  expect((await fetch(originalUrl(other.id,source.id))).status).toBe(404);
});

const files = () => readdir(join(directory, 'pdf-originals')).catch(() => [] as string[]);
it('同一原件跨书、跨批次共用，最后一处关联删除后回收，写入失败不留下孤立文件', async () => {
  const addBook = async () => store.createBook({title:'课程',overview:'',chapters});
  const a = await addBook();
  const b = await addBook();
  const add = async (bookId:string) => {
    const response = await upload(host + '/api/books/' + bookId + '/sources/upload-pdf');
    expect(response.status).toBe(201);
    return (await response.json()).source;
  };
  const [s,t] = await Promise.all([add(a.id), add(b.id)]);
  const drafts = await upload(host + '/api/source-drafts/pdf');
  const pending = await drafts.json();
  expect(await files()).toHaveLength(1);
  await store.deleteBookSource(a.id,s.id);
  await store.removeDraftSource(pending.draftId,pending.source.id);
  expect(await files()).toHaveLength(1);
  expect((await fetch(originalUrl(b.id,t.id))).status).toBe(200);
  await store.deleteBook(b.id);
  expect(await files()).toEqual([]);
  const temporary = await upload(host + '/api/source-drafts/pdf');
  expect(temporary.status).toBe(201);
  store.expireDrafts(Date.now() + 25*3600_000);
  expect(await files()).toEqual([]);
  expect((await upload(host + '/api/books/book_missing/sources/upload-pdf')).status).toBe(404);
  expect(await files()).toEqual([]);
});

it('补选旧 PDF 核对每一页的正文，保留原编号和引用，错选时不改库', async () => {
  const { content } = await extractPdfTextWithMeta(pdf);
  const book = await store.createBook({title:'备考',overview:'',learningMode:'review',
    sources:[{title:'讲义',kind:'file',origin:'course.pdf',content,meta:{pageCount:2}}],
    chapters:[{...chapters[0]!,sourceRefs:['S1']}]});
  const sourceId = book.sources![0]!.id;
  const url = originalUrl(book.id,sourceId);
  const wrong = smallPdf('BT /F1 12 Tf 40 600 Td (Course notes page one) Tj ET',
    'BT /F1 12 Tf 40 600 Td (A different equation) Tj ET');
  expect((await upload(url,wrong)).status).toBe(400);
  expect((await fetch(url)).status).toBe(404);
  expect(await files()).toEqual([]);
  const linked = await upload(url);
  expect(linked.status).toBe(200);
  expect((await linked.json()).source).toMatchObject({id:sourceId, originalPdfBytes:pdf.length});
  expect((await upload(url)).status).toBe(200);
  expect((await upload(url,wrong)).status).toBe(400);
  const saved = await store.getBook(book.id,'summary');
  expect(saved?.sources).toHaveLength(1);
  expect(saved?.chapters[0]?.sourceRefs).toEqual([sourceId]);
  expect((await store.getBookSource(book.id,sourceId))?.content).toBe(content);
  const backup = (await store.exportBackup(book.id))!;
  expect(backup.sources?.[0]).not.toHaveProperty('originalPdfBytes');
  expect(JSON.stringify(backup).length).toBeLessThan(4000);
  const copy = await store.restoreBackup(backup);
  const copyUrl = originalUrl(copy.id,sourceId);
  expect((await fetch(copyUrl)).status).toBe(404);
  expect((await upload(copyUrl)).status).toBe(200);
  expect(await files()).toHaveLength(1);
  store.close();
  store = new BookStore(directory);
  expect((await store.getBook(copy.id,'summary'))?.sources?.[0]?.originalPdfBytes).toBe(pdf.length);
  expect((await store.getBookSource(copy.id,sourceId))?.content).toBe(content);
});

const mathPage = [
  'BT /F1 10 Tf 40 640 Td (Solve this example) Tj ET',
  'BT /F1 10 Tf 30 600 Td (y) Tj /F1 7 Tf 4 Ts (\\(4\\)) Tj /F1 10 Tf 0 Ts ( + e) Tj /F1 7 Tf 4 Ts (t) Tj /F1 10 Tf 0 Ts ( + y\\(4\\) = 0) Tj ET',
  'BT /F1 10 Tf 40 500 Td (y\\() Tj ET',
  'BT /F1 10 Tf 50 507 Td (3) Tj ET',
  'BT /F1 10 Tf 50 493 Td (4) Tj ET',
  'BT /F1 10 Tf 57 500 Td (\\) = 1) Tj ET',
  '0.4 w 50 502 m 56 502 l S',
];
it('原件坐标区分四阶导数与函数值，只有存在横线才能把上下字符还原成简单分数', async () => {
  const doc = await extractPdfTextWithMeta(smallPdf(mathPage.join('\n')));
  const compact = doc.content.replace(/\s/g,'');
  expect(compact).toContain('y^{(4)}+e^{t}+y(4)=0');
  expect(compact).toContain('y(3/4)=1');
  const withoutBar = await extractPdfTextWithMeta(smallPdf(mathPage.slice(0,-1).join('\n')));
  expect(withoutBar.content).not.toContain('3/4');
});

it('早期导入的分页纯文本可用同一 PDF 补选，不能因新版标题、页边和断行处理差异误拒', async () => {
  const raw = smallPdf(...[1,2,3].map(i => 'BT /F1 10 Tf 50 780 Td (Journal title) Tj 0 -110 Td (Practice case ' + i + ') Tj ET'));
  const { extractText } = await import('unpdf');
  const result = await extractText(new Uint8Array(raw), {mergePages:false});
  const text = result.text.map((s,i) => '<!-- page:'+(i+1)+' -->\n'+s.trim()).join('\n\n');
  const book = await store.createBook({title:'旧课件',overview:'',chapters,
    sources:[{title:'练习',kind:'file',origin:'old.pdf',content:text,meta:{pageCount:3}}]});
  const response = await upload(originalUrl(book.id,book.sources![0]!.id), raw);
  expect(response.status).toBe(200);
});

it('两处入口都能按表头导入数据并用行号核对，备份不依赖原件', async () => {
  const data = Buffer.from('项目,数值,说明\r\n样本,17,"第一组,第二组"\r\n');
  const staged = await upload(host + '/api/source-drafts/csv',data);
  expect(staged.status).toBe(201);
  const {draftId,source}=await staged.json();
  const book=await store.createBook({title:'练习',overview:'',chapters,sourceDraft:{id:draftId,sourceIds:[source.id]}});
  const src=await store.getBookSource(book.id,source.id);
  expect(src?.content).toContain('第一组,第二组');
  expect(src?.meta?.lineCount).toBeGreaterThan(0);
  const second=await upload(host+'/api/books/'+book.id+'/sources/upload-tsv',Buffer.from('课程\t资料\n统计\t期末试卷'));
  expect(second.status).toBe(201);
  expect(JSON.stringify(await store.exportBackup(book.id))).toContain('期末试卷');
});

it.each([
  { depth:1, packed:[0x5f,0xbf], expected:[0,255,0,255,0,255] },
  { depth:2, packed:[0x1b,0xe7], expected:[0,85,170,255,170,85] },
  { depth:4, packed:[0x05,0xaf,0xfa,0x5f], expected:[0,85,170,255,170,85] },
] as const)('解包 $depth 位灰度 PNG，跳过行尾填充，按原始灰度值核对透明色',async({depth,packed,expected})=>{
  const png=Buffer.from(encode({width:3,height:2,channels:1,depth,data:Uint8Array.from(packed)}));
  const key=depth===1 ? 0 : ((1<<depth)-1)/3;
  const transparency=Buffer.alloc(14);
  transparency.writeUInt32BE(2);
  transparency.write('tRNS',4);
  transparency.writeUInt16BE(key,8);
  transparency.writeUInt32BE(crc32(transparency.subarray(4,10)),10);
  const keyed=Buffer.concat([png.subarray(0,33),transparency,png.subarray(33)]);
  for (const bytes of [png,keyed]) {
    const {pdf}=await parseDocument({format:'png',bytes,title:'灰度图'});
    const output=Buffer.from(pdf);
    const start=output.indexOf('stream\n')+7;
    const pixels=inflateSync(output.subarray(start,output.indexOf('\nendstream',start)));
    const transparentGray=depth===1 ? 0 : 85;
    expect([...pixels]).toEqual(bytes===png ? expected : expected.map(v=>v===transparentGray ? 255 : v));
  }
});

it('纯图试卷可导入，题号定位到原页，备份恢复后可补选同一张照片并保留可搜索正文',async()=>{
  const {PDFiumLibrary}=await import('@hyzyla/pdfium');
  const library=await PDFiumLibrary.init();
  const original=await library.loadDocument(smallPdf(
    'BT /F1 23 Tf 50 660 Td (Question 17) Tj 0 -45 Td (Compare ocean currents.) Tj 0 -48 Td (Find the salinity of water.) Tj ET'));
  let pixels;
  try { pixels=await original.getPage(0).render({scale:2,colorSpace:'Gray'}); }
  finally { original.destroy();library.destroy(); }
  const png=Buffer.from(encode({width:pixels.width,height:pixels.height,channels:1,depth:8,data:pixels.data}));
  const first=await upload(host+'/api/source-drafts/png',png,'exam.png');
  const draft=await first.json();
  expect(first.status,JSON.stringify(draft)).toBe(201);
  const book=await store.createBook({title:'测验',overview:'',learningMode:'review',chapters,sourceDraft:{id:draft.draftId,sourceIds:[draft.source.id]}});
  const saved=await store.getBookSource(book.id,draft.source.id);
  expect(saved?.meta?.scanPages).toEqual([1]);
  const result=await store.groundSources(book,'S1 第17题',5000,undefined,'',undefined,'S1 第17题');
  expect(result.promptText).toMatch(/salinity/i);
  expect(result.citations.map(c=>c.tag)).toEqual(['S1:p1']);
  const originalPdf=await fetch(originalUrl(book.id,draft.source.id));
  expect(originalPdf.status).toBe(200);
  const bytes=Buffer.from(await originalPdf.arrayBuffer());
  const second=await upload(host+'/api/source-drafts/pdf',bytes);
  expect(second.status).toBe(201);
  const archive=await store.exportBackup(book.id);
  expect(JSON.stringify(archive)).toMatch(/salinity/i);
  const copy=await store.restoreBackup(archive!);
  const sourceId=draft.source.id;
  expect((await store.getBookSource(copy.id,sourceId))?.content).toContain('17');
  const url=originalUrl(copy.id,sourceId);
  const wrong=Buffer.from(encode({width:1,height:1,channels:1,data:Uint8Array.of(0)}));
  expect((await upload(url,pdf)).status).toBe(400);
  expect((await upload(url,wrong,'exam.png')).status).toBe(400);
  expect((await fetch(url)).status).toBe(404);
  expect((await upload(url,png,'renamed.png')).status).toBe(200);
  expect(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(bytes)).toBe(true);
  expect((await store.getBookSource(copy.id,sourceId))?.content).toBe(saved?.content);
  expect((await upload(url,bytes)).status).toBe(200);
},60_000);

it('无有效识别内容的页码不冒充正文，识别中断后重新打开书架复用同一文件已完成页',async()=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {createHash}=await import('node:crypto');
  const {ScanImports}=await import('../src/storage/scan-import.js');
  const file=join(directory,'checkpoints.db');
  const db=new DatabaseSync(file);
  const scans=new ScanImports(db);
  // A visible page number over a white page is not an indexed question.
  const blank=smallPdf('BT /F1 18 Tf 300 18 Td (1) Tj ET');
  const job={title:'卷',pages:[1],bytes:smallPdf('BT /F1 18 Tf 30 650 Td (Question 17. Find the current.) Tj ET'),content:'<!-- page:1 -->\n1',meta:{pageCount:1},signal:new AbortController().signal};
  try {
    await expect(scans.read({...job,bytes:blank})).rejects.toThrow(/识别|readable/);
    const key='scan-v1:'+createHash('sha256').update(job.bytes).digest('hex');
    db.prepare('INSERT INTO scan_parts VALUES (?,?,?,?)').run(key,1,'Question 17. Find the current.',Date.now()+90000);
  } finally { scans.close(); db.close(); }
  const reopened=new DatabaseSync(file);
  const restored=new ScanImports(reopened);
  try {
    const result=await restored.read(job);
    expect(result.content).toContain('Question 17');
    restored.committed(result.meta);
    expect(reopened.prepare('SELECT page FROM scan_parts WHERE digest=?').all('scan-v1:'+result.meta.scanDigest)).toEqual([]);
  } finally { restored.close();reopened.close(); }
},30000);
