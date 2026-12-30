import { Worker } from 'node:worker_threads';

export interface Encoder {
  prepare?(): void;
  embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]>;
  close?(): void;
}

// Only run the model in a dedicated CPU worker. No model hub client, network,
// personal settings, database connection or document paths in the worker.
export class LocalEncoder implements Encoder {
  private worker?: Worker;
  private serial = 0;
  private pending = new Map<number, { resolve: (vectors: Float32Array[]) => void; reject: (e: Error) => void }>();
  private idle?: NodeJS.Timeout;

  constructor(private folder: string) {}

  private start() {
    const worker = new Worker(new URL('./semantic-worker.js', import.meta.url), {
      workerData: this.folder,
      execArgv: [],
      env: {},
      // Also close the read-only word table if a busy worker is terminated.
      trackUnmanagedFds: true,
    });
    worker.on('message', ({ id, vectors }) => {
      if (this.worker !== worker) return;
      this.pending.get(id)?.resolve(vectors);
      this.pending.delete(id);
      if (!this.pending.size) this.releaseWhenIdle();
    });
    worker.on('error', () => {
      if (this.worker === worker) this.close();
    });
    worker.on('exit', () => {
      if (this.worker === worker) this.close();
    });
    return worker;
  }

  private releaseWhenIdle() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), 30_000).unref();
  }

  prepare() {
    this.worker ??= this.start();
    if (!this.pending.size) this.releaseWhenIdle();
  }

  embed(texts: string[], kind: 'query' | 'passage') {
    clearTimeout(this.idle);
    this.worker ??= this.start();
    const id = ++this.serial;
    return new Promise<Float32Array[]>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ id, texts, kind });
    });
  }

  close() {
    clearTimeout(this.idle);
    void this.worker?.terminate();
    this.worker = undefined;
    for (const task of this.pending.values()) task.reject(new Error('本地语义检索已停止。'));
    this.pending.clear();
  }
}
