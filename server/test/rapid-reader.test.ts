import { existsSync } from 'node:fs';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import { encode } from 'fast-png';
import { expect, it, vi } from 'vitest';
import { modelPixels, readPage } from '../src/ai/rapid-image.js';
import { decodeLine, textRows } from '../src/ai/rapid-layout.js';
import { smallPdf } from './pdf-fixture.js';

it('透明区域先合成白色纸面，单色扫描图按行解包', () => {
  const page = readPage(encode({
    width: 2, height: 1, channels: 4, data: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 255),
  }))!;
  const box = { x: 1, y: 0.5, width: 2, height: 1, slope: 0 };
  expect([...modelPixels(page, box, 2, 1, 3)]).toEqual([1, -1, 0, 1, -1, 0, 1, -1, 0]);
  const packed = encode({ width: 3, height: 2, depth: 1, channels: 1, data: Uint8Array.of(0xa0, 0x40) });
  expect([...readPage(packed)!.pixels]).toEqual([255, 0, 255, 0, 255, 0]);
});

it('并排选项按从左到右排序，扩张后的裁切框不重复读相邻字符', () => {
  const width = 90, height = 50;
  const map = new Float32Array(width * height);
  for (let i = 0; i < 10; i++) {
    map.fill(0.9, (i + 6) * width + 10, (i + 6) * width + 38);
    map.fill(0.9, (i + 5) * width + 42, (i + 5) * width + 76);
    map.fill(0.9, (i + 30) * width + 10, (i + 30) * width + 76);
  }
  const rows = textRows(map, width, height, { width, height });
  expect(rows.map(row => row.length)).toEqual([2, 1]);
  const [a, b] = rows[0]!;
  expect(a!.x + a!.width / 2).toBeCloseTo(b!.x - b!.width / 2);
});

it('去重保留空白标记分隔的相同数字、中文和英文空格，忽略低置信度行', () => {
  const alphabet = ['', '答', '1', '0', ' '];
  const ids = [1, 1, 4, 2, 3, 3, 0, 3, 0];
  const data = new Float32Array(ids.length * alphabet.length);
  ids.forEach((id, i) => { data[i * alphabet.length + id] = 0.95; });
  expect(decodeLine(data, alphabet)).toBe('答 100');
  expect(decodeLine(Float32Array.of(0.1, 0.45, 0.2, 0.15, 0.1), alphabet)).toBe('');
});

it('缺少模型时不加载推理引擎，交回原识别流程', async () => {
  vi.resetModules();
  vi.doMock('node:fs', () => ({ existsSync: () => false }));
  vi.doMock('onnxruntime-web', () => { throw new Error('unexpected model initialization'); });
  try {
    const { rapidRead } = await import('../src/ai/rapid-reader.js');
    const png = encode({ width: 160, height: 60, channels: 1, data: new Uint8Array(160 * 60) });
    expect(await rapidRead(png)).toBeUndefined();
  } finally {
    vi.doUnmock('node:fs');
    vi.doUnmock('onnxruntime-web');
    vi.resetModules();
  }
});

const prepared = ['PP-OCRv6_det_small.onnx', 'PP-OCRv6_rec_small.onnx', 'keys.txt'].every(
  file => existsSync(new URL('../dist/models/rapidocr/' + file, import.meta.url)),
);

it.runIf(prepared)('本机 WASM 从灰度印刷题读出中文、英文与同一行的两个选项', async () => {
  // Draw 中国 as outlines so the fixture needs no installed CJK fonts.
  const chinese = 'q 1.8 w 31 735 23 13 re S 42.5 727 m 42.5 755 l S 61 729 24 24 re S ' +
    '64 748 m 82 748 l 65 742 m 81 742 l 64 735 m 82 735 l 73 748 m 73 735 l 77 740 m 80 737 l S Q ';
  const english = 'BT /F1 24 Tf 100 730 Td (Choose the correct translation.) Tj 0 -45 Td (A. China) Tj 220 0 Td (B. Japan) Tj ET';
  const lib = await PDFiumLibrary.init();
  const doc = await lib.loadDocument(smallPdf(chinese + english));
  const page = doc.getPage(0);
  const network = vi.fn(() => { throw new Error('unexpected network request'); });
  vi.stubGlobal('fetch', network);
  try {
    const { rapidRead } = await import('../src/ai/rapid-reader.js');
    const { data, width } = await page.render({ scale: 1.5, render: 'bitmap', colorSpace: 'Gray' });
    const png = encode({ width, height: 240, channels: 1, data: data.subarray(0, 240 * width) });
    expect(await rapidRead(png)).toMatch(/^中国\s*Choose the correct translation\.\nA\. China B\. Japan$/);
    expect(network).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    page.close();
    doc.destroy();
    lib.destroy();
  }
}, 20_000);
