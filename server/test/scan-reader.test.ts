import { deflateSync } from 'node:zlib';
import { PDFiumDocument, PDFiumLibrary } from '@hyzyla/pdfium';
import { decode, encode } from 'fast-png';
import { expect, it, vi } from 'vitest';
import { fitsScanImage, uprightImage } from '../src/ai/scan-image.js';
import * as ocr from '../src/ai/scan-ocr.js';
import { readScanPages } from '../src/ai/scan-reader.js';
import { smallPdf } from './pdf-fixture.js';

// Exercise the offline fallback even when optional models are installed.
vi.mock('../src/ai/rapid-reader.js', () => ({ rapidRead: async () => undefined }));

// Each line is shorter than the minimum height for a chart band.
const questions = 'BT /F1 18 Tf 50 730 Td (12. Solve 2 + 3 = 5) Tj ' +
  '0 -300 Td (13. Find 7 - 2 = 5) Tj 0 -300 Td (14. Verify 2 + 6 = 8) Tj ET';

async function raster(stream: string) {
  const lib = await PDFiumLibrary.init();
  try {
    const doc = await lib.loadDocument(smallPdf(stream));
    try {
      return await doc.getPage(0).render({ scale: 2, colorSpace: 'Gray' });
    } finally {
      doc.destroy();
    }
  } finally {
    lib.destroy();
  }
}

function checkQuestions(text: string) {
  expect(text.replace(/[ \t]/g, '')).toMatch(/12\.Solve2\+3=5\n+13\.Find7-2=5\n+14\.Verify2\+6=8/);
}

it('纯图片 PDF 逐页读到最后一题，遮挡底图的页面回传空串', async () => {
  const { width, height, data } = await raster(questions);
  const pixels = deflateSync(data).toString('hex');
  const scan = `q 600 0 0 800 0 0 cm BI /W ${width} /H ${height} /CS /G /BPC 8 /F [/AHx /Fl] ID ${pixels}> EI Q`;
  const bytes = smallPdf(scan, scan + ' 1 1 1 rg 0 0 600 800 re f');
  const results: [number, string][] = [];
  await readScanPages({ bytes, format: 'pdf' }, (page, text) => { results.push([page, text]); });
  expect(results).toEqual([[1, expect.any(String)], [2, '']]);
  checkQuestions(results[0]![1]);
}, 30_000);

it('按指定物理页去重并等待回调，单页失败不影响后页按行读题', async () => {
  // Aligned numbers, labels and expressions look like three table columns.
  const sheet = 'BT /F1 18 Tf 50 730 Td (12.          Solve       2 + 3 = 5) Tj ' +
    '0 -60 Td (13.          Find         7 - 2 = 5) Tj 0 -60 Td (14.          Verify       2 + 6 = 8) Tj ' +
    '0 -60 Td (15.          Find         8 + 2 = 10) Tj ET';
  const bytes = smallPdf('', '', sheet);
  const getPage = vi.spyOn(PDFiumDocument.prototype, 'getPage').mockImplementationOnce(() => { throw Error(); });
  const results: [number, string][] = [];
  try {
    await readScanPages({ bytes, format: 'pdf', pages: [3, 1, 0, 2.5, 3, 4] }, async (page, text) => {
      expect(getPage).toHaveBeenCalledTimes(results.length + 1);
      await new Promise(resolve => setTimeout(resolve, 5));
      results.push([page, text]);
    });
    expect(getPage.mock.calls).toEqual([[0], [2]]);
    expect(results).toEqual([[1, ''], [3, expect.any(String)]]);
    checkQuestions(results[1]![1]);
    expect(results[1]![1].replace(/[ \t]/g, '')).toMatch(/\n15\.Find8\+2=10$/);
  } finally {
    getPage.mockRestore();
  }
}, 30_000);

it.each([90, 270])('旋转 %i 度的 PNG 保留首尾题号、行序和算式', async angle => {
  const { width, height, data } = await raster(questions);
  const turned = new Uint8Array(data.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) turned[(width - 1 - x) * height + y] = data[y * width + x]!;
  if (angle === 90) turned.reverse();
  const bytes = encode({ width: height, height: width, data: turned, channels: 1 });
  const result = vi.fn();
  await readScanPages({ bytes, format: 'png', pages: [1, 1] }, result);
  expect(result).toHaveBeenCalledExactlyOnceWith(1, expect.any(String));
  checkQuestions(result.mock.calls[0]![1]);
}, 30_000);

it('未选中图片时不回调，损坏图片仅回调一次，调用方异常原样传出', async () => {
  const image = { bytes: new Uint8Array([255, 216]), format: 'jpeg' as const };
  const result = vi.fn();
  await readScanPages({ ...image, pages: [] }, result);
  await readScanPages({ ...image, pages: [2] }, result);
  expect(result).not.toHaveBeenCalled();
  const error = Error('cancel');
  result.mockRejectedValueOnce(error);
  await expect(readScanPages(image, result)).rejects.toBe(error);
  expect(result).toHaveBeenCalledExactlyOnceWith(1, '');
});

it('整列短算式不应被当成横放的页面', async () => {
  const items = Array.from({ length: 26 }, (_, n) => `(${n + 1}. Find 7 - 2 = 5) Tj 0 -29 Td`);
  const frame = await raster('BT /F1 14 Tf 50 770 Td ' + items.join(' ') + ' ET');
  expect(decode(uprightImage(frame)!).width).toBe(frame.width);
});

it('整页识别保留超过图表上限的原文、题号、中文顺序和数学符号', async () => {
  const lines = Array.from({ length: 200 }, (_, n) => `${n + 1}. 求 解下列不等式 x² + 2x − 1 ≤ √5，给出依据。`);
  const terminate = vi.fn();
  const recognize = vi.fn().mockResolvedValue({ data: { text: lines.join('\n'), confidence: 92 } });
  const create = vi.spyOn(ocr, 'createLocalOcr').mockResolvedValue({
    recognize, terminate, setParameters: vi.fn(),
  } as unknown as Awaited<ReturnType<typeof ocr.createLocalOcr>>);
  try {
    const result = vi.fn();
    await readScanPages({ bytes: smallPdf(questions), format: 'pdf' }, result);
    expect(result).toHaveBeenCalledExactlyOnceWith(1, lines.join('\n').replaceAll('求 解', '求解'));
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(terminate).toHaveBeenCalledTimes(1);
  } finally {
    create.mockRestore();
  }
});

it('在解码前按像素数限制 PNG 和 JPEG，允许普通手机拍照', () => {
  const png = Buffer.from(encode({ width: 1, height: 1, channels: 1, data: new Uint8Array(1) }));
  const jpeg = Buffer.alloc(32);
  jpeg.set([0xff, 0xd8, 0xff, 0xe1, 0, 4, 0, 0, 0xff, 0xc2, 0, 17, 8]);
  for (const [width, height, ok] of [[4032, 3024, true], [7000, 7000, false]] as const) {
    png.writeUInt32BE(width, 16);
    png.writeUInt32BE(height, 20);
    jpeg.writeUInt16BE(height, 13);
    jpeg.writeUInt16BE(width, 15);
    expect(fitsScanImage(png, 'png')).toBe(ok);
    expect(fitsScanImage(jpeg, 'jpeg')).toBe(ok);
  }
});
