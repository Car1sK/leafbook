/// <reference types="vite/client" />
import { t } from './language';
import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

// An initial whole-file fetch can already buffer megabytes before range support is detected.
// Give the worker the known size so even the first request is bounded.
export function loadOriginalPdf(url: string, size: number, signal: AbortSignal, failed: () => void) {
  const controller = new AbortController();
  const stream = new PDFDataRangeTransport(size, null, true);
  stream.abort = () => controller.abort();
  stream.requestDataRange = (begin, end) => {
    void fetch(url, {
      headers: { Range: `bytes=${begin}-${end - 1}` },
      signal: controller.signal,
    }).then(async res => {
      if (res.status !== 206 || res.headers.get('content-range') !== `bytes ${begin}-${end - 1}/${size}`) {
        throw new Error(t('原件读取范围不匹配。', 'The original file returned an unexpected byte range.'));
      }
      const chunk = new Uint8Array(await res.arrayBuffer());
      if (chunk.length !== end - begin) throw new Error(t('原件不完整。', 'The original file is incomplete.'));
      if (!controller.signal.aborted) stream.onDataRange(begin, chunk);
    }).catch(() => {
      if (controller.signal.aborted) return;
      failed();
      dispose();
    });
  };

  const assets = new URL('/pdf-assets/', location.origin).href;
  const task = getDocument({
    range: stream, rangeChunkSize: 128 * 1024, disableAutoFetch: true, disableStream: true,
    cMapUrl: assets + 'cmaps/', cMapPacked: true, wasmUrl: assets + 'wasm/',
    standardFontDataUrl: assets + 'standard_fonts/', iccUrl: assets + 'iccs/',
    useWorkerFetch: true, enableXfa: false, disableWorkerRendering: true,
    canvasMaxAreaInBytes: 24 * 1024 * 1024,
  });
  function dispose() {
    signal.removeEventListener('abort', dispose);
    controller.abort();
    void task.destroy().catch(() => { /* The worker may already have terminated. */ });
  }
  signal.addEventListener('abort', dispose, { once: true });
  return task.promise;
}
