import type { StudyFormat, ImageFormat } from '../shared/upload-format.js';
import { Worker } from 'node:worker_threads';
import type { BookSourceMeta, SourceDocument } from '../types.js';
import { DOCUMENT_UPLOAD_MB, MAX_SOURCES_PER_BOOK } from '../source-limits.js';
import { SourceError } from './source-text.js';

export type ParseJob = {
  format: 'pdf' | 'pptx';
  bytes: Uint8Array;
  title: string;
  localScan?: boolean;
  original?: Pick<SourceDocument, 'content' | 'meta'>;
};
type WebJob = { format: 'html' | 'text'; bytes: ArrayBuffer };
type StudyJob = { format: StudyFormat; bytes: Uint8Array; title: string };
type ImageJob = { format: ImageFormat; bytes: Uint8Array; title: string };
export type WorkerJob = ParseJob | WebJob | StudyJob | ImageJob;
type Result = { content: string; meta: BookSourceMeta };
type PdfResult = Result & { pageCount: number; scanPages?: number[] };
type PptxResult = Result & { slideCount: number; hasText: boolean };
type WebResult = { title?: string; content: string };
type Parsed = PdfResult | PptxResult | WebResult | Result | {pdf:Uint8Array};
type Reply = { result: Parsed } | { error: string; en: string };
type Entry = {
  job: WorkerJob;
  finish: (reply: Reply) => void;
  timer?: NodeJS.Timeout;
};

// One reusable worker per queue. Slow uploads must not consume the website's
// deadline, and a cancelled website must never terminate an unrelated upload.
function parserQueue(web: boolean) {
  const maxCount = web ? 16 : MAX_SOURCES_PER_BOOK;
  const maxBytes = (web ? 32 : 4 * DOCUMENT_UPLOAD_MB) * 1024 * 1024;
  const queue: Entry[] = [];
  let bytes = 0;
  let worker: Worker | undefined;
  let idle: NodeJS.Timeout | undefined;

  function discard() {
    clearTimeout(idle);
    const old = worker;
    worker = undefined;
    void old?.terminate();
  }

  function startWorker() {
    const entry = import.meta.url.endsWith('.ts') ? './document-worker.ts' : './document-worker.js';
    const current = new Worker(new URL(entry, import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: web ? 256 : 512 },
    });
    // Ignore late messages and exit events from a cancelled worker.
    current.on('message', (reply: Reply) => {
      if (worker !== current) return;
      current.unref();
      idle = setTimeout(discard, 10_000).unref();
      queue[0]!.finish(reply);
    });
    const failed = () => {
      if (worker !== current) return;
      discard();
      queue[0]?.finish(web
        ? { error: '网页解析中断，请复制正文后粘贴。', en: 'Page processing was interrupted. Copy and paste the text instead.' }
        : { error: '文档解析中断，请将复杂内容拆分或重新导出后上传。', en: 'Document processing was interrupted. Split the file or export it again, then upload it.' });
    };
    current.on('error', failed);
    current.once('exit', failed);
    return current;
  }

  function start(entry: Entry) {
    clearTimeout(idle);
    clearTimeout(entry.timer);
    entry.timer = setTimeout(
      () => {
        discard();
        entry.finish(web
          ? { error: '解析网页超过 5 秒，请复制正文后粘贴。', en: 'Processing the page took more than 5 seconds. Copy and paste the text instead.' }
          : { error: '解析这份资料超过 90 秒，请按章节拆分或重新导出后上传。', en: 'Processing took more than 90 seconds. Split the file by chapter or export it again, then upload it.' });
      },
      web ? 5_000 : 90_000,
    );
    try {
      worker ??= startWorker();
      worker.ref();
      // Only a downloaded page gives up its buffer. Uploaded PDFs retain their originals for archiving.
      const { job } = entry;
      if (job.bytes instanceof ArrayBuffer) worker.postMessage(job, [job.bytes]);
      else {
        const copy = new Uint8Array(job.bytes);
        worker.postMessage({ ...job, bytes: copy }, [copy.buffer]);
      }
    } catch {
      discard();
      entry.finish(web
        ? { error: '无法开始解析网页，请复制正文后粘贴。', en: 'Could not start processing the page. Copy and paste the text instead.' }
        : { error: '无法开始解析文档，请稍后重试。', en: 'Could not start processing the document. Try again later.' });
    }
  }

  return async (job: WorkerJob, signal?: AbortSignal) => {
    if (signal?.aborted) throw new SourceError('已取消抓取网页。', 'Page download canceled.');
    const size = job.bytes.byteLength;
    if (queue.length >= maxCount || bytes + size > maxBytes) {
      throw web
        ? new SourceError('同时处理的网页过多，请稍后重试。', 'Too many pages are being processed. Try again later.')
        : new SourceError('同时处理的资料过多，请等当前文件处理完再分批上传。', 'Too many files are being processed. Wait for them to finish, then upload smaller batches.');
    }
    const reply = await new Promise<Reply>(resolve => {
      const cancel = () => {
        if (queue[0] === entry) discard();
        entry.finish({ error: '已取消抓取网页。', en: 'Page download canceled.' });
      };
      const entry: Entry = {
        job,
        finish(reply) {
          clearTimeout(entry.timer);
          signal?.removeEventListener('abort', cancel);
          const index = queue.indexOf(entry);
          if (index < 0) return;
          queue.splice(index, 1);
          bytes -= size;
          resolve(reply);
          if (index === 0 && queue.length) start(queue[0]!);
        },
      };
      signal?.addEventListener('abort', cancel, { once: true });
      bytes += size;
      queue.push(entry);
      if (queue.length === 1) start(entry);
      else if (web) {
        entry.timer = setTimeout(() => entry.finish({
          error: '网页等待解析超过 10 秒，请稍后重试。', en: 'The page waited more than 10 seconds for processing. Try again later.',
        }), 10_000);
      }
    });
    // The reused worker and its event handlers can belong to an earlier request.
    // Select the message only after resuming in this caller's async context.
    if ('error' in reply) throw new SourceError(reply.error, reply.en);
    return reply.result;
  };
}

const documents = parserQueue(false);
const pages = parserQueue(true);

export function parseDocument(job: ParseJob & { format: 'pdf' }, signal?: AbortSignal): Promise<PdfResult>;
export function parseDocument(job: ParseJob & { format: 'pptx' }): Promise<PptxResult>;
export function parseDocument(job: WebJob, signal?: AbortSignal): Promise<WebResult>;
export function parseDocument(job: StudyJob, signal?: AbortSignal): Promise<Result>;
export function parseDocument(job: ImageJob, signal?: AbortSignal): Promise<{pdf:Uint8Array}>;
export function parseDocument(job: WorkerJob, signal?: AbortSignal) {
  const enqueue = job.format === 'html' || job.format === 'text' ? pages : documents;
  return enqueue(job, signal);
}
