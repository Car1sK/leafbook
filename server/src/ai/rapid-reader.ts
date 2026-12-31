import { existsSync, readFileSync } from 'node:fs';
import type { InferenceSession } from 'onnxruntime-web';
import { modelPixels, readPage, type Line, type Page } from './rapid-image.js';
import { decodeLine, textRows } from './rapid-layout.js';

async function loadModels() {
  // Same directory for src/ai under tsx and dist/ai in the offline package.
  const folder = new URL('../../dist/models/rapidocr/', import.meta.url);
  const detector = new URL('PP-OCRv6_det_small.onnx', folder);
  const recognizer = new URL('PP-OCRv6_rec_small.onnx', folder);
  const keys = new URL('keys.txt', folder);
  if (![detector, recognizer, keys].every(file => existsSync(file))) return;

  // The wheel's character metadata omits both CTC blank and trailing space.
  // Preserve the full-width space inside the dictionary.
  const characters = readFileSync(keys, 'utf8').replace(/\r?\n$/, '').split(/\r?\n/);
  const alphabet = ['', ...characters, ' '];
  const ort = await import('onnxruntime-web');
  ort.env.wasm.numThreads = 1;
  const open = (file: URL) => ort.InferenceSession.create(readFileSync(file), { executionProviders: ['wasm'] });
  const rec = await open(recognizer);
  const output = rec.outputMetadata[0];
  if (!output?.isTensor || output.shape[2] !== alphabet.length) {
    await rec.release();
    return;
  }
  const det = await open(detector);
  async function run(model: InferenceSession, page: Page, box: Line, width: number, height: number, stride = width) {
    const data = modelPixels(page, box, width, height, stride);
    const input = new ort.Tensor('float32', data, [1, 3, height, stride]);
    const result = await model.run({ [model.inputNames[0]!]: input });
    return result[model.outputNames[0]!]!;
  }
  return { det, rec, alphabet, run };
}

// The scan worker reuses both WASM sessions across the pages of a document.
let models: ReturnType<typeof loadModels> | undefined;

export async function rapidRead(png: Uint8Array): Promise<string | undefined> {
  const reader = await (models ??= loadModels());
  if (!reader) return;
  const page = readPage(png);
  if (!page) return;

  // Limit detection memory on a full page. Read every crop from the original
  // pixels so small print is not reduced a second time.
  const { width, height } = page;
  const scale = Math.min(1280 / Math.max(width, height), Math.sqrt(1_200_000 / (width * height)),
    Math.max(1, 736 / Math.min(width, height)));
  const aligned = (n: number) => Math.max(1, Math.round(n * scale / 32)) * 32;
  const frame = { width, height, x: width / 2, y: height / 2, slope: 0 };
  const map = await reader.run(reader.det, page, frame, aligned(width), aligned(height));
  const rows = textRows(map.data as Float32Array, map.dims[3]!, map.dims[2]!, page);
  map.dispose();

  const lines = [];
  for (const row of rows) {
    const parts = [];
    for (const box of row) {
      // The 18,710-class output is large. Process one line at a time and
      // compress only exceptionally long lines, preserving their ends.
      const w = Math.min(2048, Math.ceil(48 * box.width / box.height));
      const scores = await reader.run(reader.rec, page, box, w, 48, Math.max(320, w));
      const text = decodeLine(scores.data as Float32Array, reader.alphabet);
      scores.dispose();
      if (text) parts.push(text);
    }
    if (parts.length) lines.push(parts.join(' '));
  }
  return lines.join('\n') || undefined;
}
