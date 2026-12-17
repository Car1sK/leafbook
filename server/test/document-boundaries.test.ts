import { expect, it, vi } from 'vitest';
import { extractPdfTextWithMeta } from '../src/ai/pdf-parser.js';
import { extractPptxTextWithMeta } from '../src/ai/pptx-parser.js';
import { smallPdf } from './pdf-fixture.js';
import { pptxFixtureFiles, zipFiles } from './pptx-fixture.js';

const textPage = 'BT /F1 12 Tf 40 600 Td (Course material with searchable text.) Tj ET';

it('单份 PDF 在遍历前限制页数，超过一千页的书仍保留末页文字和页码', async () => {
  await expect(extractPdfTextWithMeta(smallPdf(...Array(3001).fill('')))).rejects.toThrow(/3000 页.*拆分/);
  const book = await extractPdfTextWithMeta(smallPdf(...Array(1001).fill(textPage)));
  expect(book.pageCount).toBe(1001);
  expect(book.content).toContain('<!-- page:1001 -->\nCourse material');
}, 15_000);

it('单页异常密集的文字不能通过回退提取绕过限制，不影响下一份资料', async () => {
  const dense = smallPdf(textPage, 'BT /F1 0.005 Tf 10 30 Td (' + 'x'.repeat(100_001) + ') Tj ET');
  await expect(extractPdfTextWithMeta(dense)).rejects.toThrow(/第 2 页.*拆分/);
  const manyItems = smallPdf('BT /F1 10 Tf 40 600 Td (a) Tj ET\n'.repeat(20_001));
  await expect(extractPdfTextWithMeta(manyItems)).rejects.toThrow(/第 1 页.*拆分/);
  expect((await extractPdfTextWithMeta(smallPdf(textPage))).pageCount).toBe(1);
});

it('没有文字时仍能提示图片扫描件和转换办法', async () => {
  const scan = smallPdf('q 600 0 0 800 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /RGB ID abc EI Q');
  await expect(extractPdfTextWithMeta(scan)).rejects.toThrow(/为纯图片扫描件.*Markdown/);
});

it('课件单个 XML 解压前检查上限，媒体文件不占用该单项额度', async () => {
  const files = pptxFixtureFiles();
  const data = ' '.repeat(8 * 1024 * 1024);
  const slide = 'ppt/slides/slide8.xml';
  await expect(extractPptxTextWithMeta(zipFiles({ ...files, [slide]: files[slide] + data }))).rejects.toThrow(
    /8 MiB.*拆分/,
  );
  const ok = await extractPptxTextWithMeta(zipFiles({ ...files, 'ppt/media/diagram.png': data }));
  expect(ok.content).toContain('速度 & 位移');
});

it('课件正文中长段连续空格不导致反复扫描，保留两端正文', async () => {
  const files = pptxFixtureFiles();
  const slide = 'ppt/slides/slide8.xml';
  const text = 'Start' + ' '.repeat(100_000) + 'End';
  files[slide] = files[slide]!.replace('速度 &amp; 位移', text);
  expect((await extractPptxTextWithMeta(zipFiles(files))).content).toContain(text);
});

it.each([
  ['损坏', '<p:sp>'.repeat(2000)],
  ['过深', '<p:grpSp>'.repeat(130) + '</p:grpSp>'.repeat(130)],
  ['片段', '<p:pic/>'.repeat(200_001)],
])('课件拒绝%s的 XML，不会静默变成空白页', async (_kind, fragment) => {
  const files = pptxFixtureFiles();
  const slide = 'ppt/slides/slide2.xml';
  files[slide] = files[slide]!.replace('<p:pic/>', fragment);
  await expect(extractPptxTextWithMeta(zipFiles(files))).rejects.toThrow(/重新导出|拆分/);
});

it('解析时主线程可以响应其他工作，注释中的文字框不属于课件正文', async () => {
  const files = pptxFixtureFiles();
  const slide = 'ppt/slides/slide2.xml';
  files[slide] = files[slide]!.replace(
    '<p:pic/>',
    '<!-- <p:sp><a:p><a:t>已删除</a:t></a:p></p:sp> -->' +
      '<p:sp><a:p><a:t><![CDATA[normal <text> & notes]]></a:t></a:p></p:sp>',
  );
  let yielded = false;
  setImmediate(() => {
    yielded = true;
  });
  const parsed = await extractPptxTextWithMeta(zipFiles(files));
  expect(yielded).toBe(true);
  expect(parsed.content).not.toContain('已删除');
  expect(parsed.content).toContain('normal <text> & notes');
});

it('一份超时只终止当前解析，队列中的下一份仍能导入', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const first = extractPdfTextWithMeta(smallPdf(textPage));
  const next = extractPptxTextWithMeta(zipFiles(pptxFixtureFiles()));
  try {
    await Promise.resolve();
    vi.advanceTimersByTime(90_000);
  } finally {
    vi.useRealTimers();
  }
  await expect(first).rejects.toThrow(/90 秒.*拆分/);
  expect((await next).slideCount).toBe(2);
});
