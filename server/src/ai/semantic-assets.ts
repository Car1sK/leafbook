import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const revision = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
export const assets = [
  {
    path: 'onnx/model_quantized.onnx',
    bytes: 118308185,
    sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
  },
  {
    path: 'tokenizer.json',
    bytes: 17082730,
    sha256: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
  },
  {
    path: 'tokenizer_config.json',
    bytes: 443,
    sha256: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
  },
] as const;

// Derived solely from the pinned files above by prepare-semantic-runtime.mjs.
// Keep the fp64 unigram scores and the existing uint8 table exactly as stored.
export const runtimeAssets = [
  { path: 'onnx/encoder.onnx', bytes: 22294264, sha256: '066b2860a22bbd645a398137acec56c6f42d54134018a13fcb4b02e3bae080e3' },
  { path: 'lexicon.bin', bytes: 8380776, sha256: '11df4bfb4cf975ae3b505856d757866c2fc2bffbbf51d5a2f6a72dacb5c855a7' },
] as const;
export const wordOffset = 566447;
export const wordCount = 250037;
export const dimensions = 384;
export const wordInput = '/embeddings/word_embeddings/Gather_output_0_quantized';

export function readAsset(folder: string, asset: (typeof assets | typeof runtimeAssets)[number]) {
  const data = readFileSync(join(folder, asset.path));
  if (data.length !== asset.bytes || createHash('sha256').update(data).digest('hex') !== asset.sha256) {
    // The offline preparation script loads this .ts file directly in Node, outside the HTTP server.
    const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale;
    throw new Error(/^(?:zh|cmn)(?:[-_]|$)/i.test(locale)
      ? '本地语义模型校验失败，请重新获取模型。'
      : 'The local semantic search model failed verification. Download it again.');
  }
  return data;
}
