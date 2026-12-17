import { parentPort } from 'node:worker_threads';
import type { WorkerJob } from './document-parser.js';

// Source checkouts run via tsx. The built server loads plain JavaScript.
if (import.meta.url.endsWith('.ts')) (await import('tsx/esm/api')).register();

async function parse(job: WorkerJob) {
  if (job.format === 'pdf') {
    const { parsePdf } = await import('./pdf-parser.js');
    return parsePdf(job.bytes, job.title, job.original);
  }
  if (job.format === 'pptx') {
    const { parsePptx } = await import('./pptx-parser.js');
    const { bytes } = job;
    return parsePptx(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), job.title);
  }
  const text = new TextDecoder().decode(job.bytes);
  if (job.format === 'html') {
    const { extractTextFromHtml } = await import('./html-parser.js');
    return extractTextFromHtml(text);
  }
  const { cleanExtractedText } = await import('./source-text.js');
  return { content: cleanExtractedText(text) };
}

parentPort!.on('message', async (job: WorkerJob) => {
  try {
    parentPort!.postMessage({ result: await parse(job) });
  } catch (error) {
    parentPort!.postMessage({ error: error instanceof Error ? error.message : '文档解析失败，请重新导出后上传。' });
  }
});
