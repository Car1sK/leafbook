import { Worker } from 'node:worker_threads';
import { tmpdir } from 'node:os';
import type { PageFigure } from '../types.js';
import type { FigureFile, FigureReader } from '../storage/source-figures.js';
import { uiText } from '../languages.js';

// One document at a time off the server thread. Release both the PDF
// decoder and the nested OCR worker when the queue becomes idle.
export class LocalFigureReader implements FigureReader {
  private worker?: Worker;
  private idle?: NodeJS.Timeout;
  private abort?: () => void;
  async read(file: FigureFile): Promise<PageFigure[]> {
    if (this.abort) throw Error(uiText('正在识别其他课件。', 'LeafBook is already reading figures in another document.'));
    clearTimeout(this.idle);
    if (!this.worker) {
      const entry = import.meta.url.endsWith('.ts') ? './figure-dev.ts' : './figures-worker.js';
      this.worker = new Worker(new URL(entry, import.meta.url), {
        env: { TSX_DISABLE_CACHE: '1', TEMP: tmpdir(), TMP: tmpdir(), TMPDIR: tmpdir() },
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 512 },
        stdout: true,
        stderr: true,
      });
      this.worker.stdout.resume();
      this.worker.stderr.resume();
      this.worker.on('error', () => {
        if (this.worker === worker) this.close();
      });
      this.worker.on('exit', () => {
        if (this.worker === worker) this.close();
      });
    }
    const worker = this.worker;
    const interrupted = uiText('本机图表识别中断。', 'Figure recognition on this device was interrupted.');
    return new Promise<PageFigure[]>((resolve, reject) => {
      const timeout = setTimeout(() => this.close(), 60_000);
      const finish = (figures?: PageFigure[]) => {
        this.abort = undefined;
        worker.off('message', receive);
        clearTimeout(timeout);
        if (figures) resolve(figures);
        else reject(new Error(interrupted));
        this.idle = setTimeout(() => this.close(), 15_000).unref();
      };
      const receive = (reply: { progress?: number; figures?: PageFigure[] }) => {
        if (reply.progress) timeout.refresh();
        else finish(reply.figures);
      };
      this.abort = () => finish();
      worker.on('message', receive);
      worker.postMessage(file);
    });
  }
  close() {
    this.abort?.();
    clearTimeout(this.idle);
    void this.worker?.terminate();
    this.worker = undefined;
  }
}
