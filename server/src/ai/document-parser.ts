import { Worker } from 'node:worker_threads';
import type { BookSourceMeta, SourceDocument } from '../types.js';
import { DOCUMENT_UPLOAD_MB, MAX_SOURCES_PER_BOOK } from '../source-limits.js';

export type ParseJob = {
  format: 'pdf' | 'pptx';
  bytes: Uint8Array;
  title: string;
  original?: Pick<SourceDocument, 'content' | 'meta'>;
};
type WebJob = { format: 'html' | 'text'; bytes: ArrayBuffer };
export type WorkerJob = ParseJob | WebJob;
type Result = { content: string; meta: BookSourceMeta };
type PdfResult = Result & { pageCount: number };
type PptxResult = Result & { slideCount: number; hasText: boolean };
type WebResult = { title?: string; content: string };
type Parsed = PdfResult | PptxResult | WebResult;
type Reply = { result: Parsed } | { error: string };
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
      queue[0]?.finish({
        error: web ? '网页解析中断，请复制正文后粘贴。' : '文档解析中断，请将复杂内容拆分或重新导出后上传。',
      });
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
        entry.finish({
          error: web
            ? '解析网页超过 5 秒，请复制正文后粘贴。'
            : '解析这份资料超过 90 秒，请按章节拆分或重新导出后上传。',
        });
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
      entry.finish({ error: web ? '无法开始解析网页，请复制正文后粘贴。' : '无法开始解析文档，请稍后重试。' });
    }
  }

  return async (job: WorkerJob, signal?: AbortSignal) => {
    if (signal?.aborted) throw new Error('已取消抓取网页。');
    const size = job.bytes.byteLength;
    if (queue.length >= maxCount || bytes + size > maxBytes) {
      throw new Error(
        web ? '同时处理的网页过多，请稍后重试。' : '同时处理的资料过多，请等当前文件处理完再分批上传。',
      );
    }
    return new Promise<Parsed>((resolve, reject) => {
      const cancel = () => {
        if (queue[0] === entry) discard();
        entry.finish({ error: '已取消抓取网页。' });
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
          if ('error' in reply) reject(new Error(reply.error));
          else resolve(reply.result);
          if (index === 0 && queue.length) start(queue[0]!);
        },
      };
      signal?.addEventListener('abort', cancel, { once: true });
      bytes += size;
      queue.push(entry);
      if (queue.length === 1) start(entry);
      else if (web) {
        entry.timer = setTimeout(() => entry.finish({ error: '网页等待解析超过 10 秒，请稍后重试。' }), 10_000);
      }
    });
  };
}

const documents = parserQueue(false);
const pages = parserQueue(true);

export function parseDocument(job: ParseJob & { format: 'pdf' }, signal?: AbortSignal): Promise<PdfResult>;
export function parseDocument(job: ParseJob & { format: 'pptx' }): Promise<PptxResult>;
export function parseDocument(job: WebJob, signal?: AbortSignal): Promise<WebResult>;
export function parseDocument(job: WorkerJob, signal?: AbortSignal) {
  const enqueue = job.format === 'html' || job.format === 'text' ? pages : documents;
  return enqueue(job, signal);
}
