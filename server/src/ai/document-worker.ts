import { parentPort } from 'node:worker_threads';
import type { WorkerJob } from './document-parser.js';

// Source checkouts run via tsx. The built server loads plain JavaScript.
if (import.meta.url.endsWith('.ts')) (await import('tsx/esm/api')).register();
const { cleanExtractedText, SourceError } = await import('./source-text.js');

async function parse(job: WorkerJob) {
  if (job.format === 'pdf') {
    const { parsePdf } = await import('./pdf-parser.js');
    return parsePdf(job.bytes, job.title, job.original, job.localScan);
  }
  if (job.format === 'pptx') {
    const { parsePptx } = await import('./pptx-parser.js');
    const { bytes } = job;
    return parsePptx(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), job.title);
  }
  if (job.format === 'png' || job.format === 'jpeg') {
    const {imagePdf} = await import('./image-pdf.js');
    return {pdf:imagePdf(job.format, Buffer.from(job.bytes.buffer, job.bytes.byteOffset, job.bytes.byteLength))};
  }
  if ('title' in job) {
    const {parseStudyDocument} = await import('./study-document.js');
    return parseStudyDocument(job.format, Buffer.from(job.bytes.buffer, job.bytes.byteOffset, job.bytes.byteLength), job.title);
  }
  const text = new TextDecoder().decode(job.bytes);
  if (job.format === 'html') {
    const { extractTextFromHtml } = await import('./html-parser.js');
    return extractTextFromHtml(text);
  }
  return { content: cleanExtractedText(text) };
}

parentPort!.on('message', async (job: WorkerJob) => {
  try {
    parentPort!.postMessage({ result: await parse(job) });
  } catch (error) {
    // Parser exceptions may contain file contents or local paths.
    if (error instanceof SourceError) {
      parentPort!.postMessage({ error: error.zh, en: error.en });
    } else if (job.format === 'html' || job.format === 'text') {
      parentPort!.postMessage({ error: '网页解析失败，请复制正文后粘贴。', en: 'Could not read the page. Copy and paste the text instead.' });
    } else if (job.format === 'pdf' && error instanceof Error && error.name === 'PasswordException') {
      parentPort!.postMessage({ error: 'PDF 受密码保护，请先解除保护后再上传。', en: 'This PDF is password protected. Upload a copy without a password.' });
    } else {
      parentPort!.postMessage({ error: '文档解析失败，请重新导出后上传。', en: 'Could not read the document. Export it again and upload the new file.' });
    }
  }
});
