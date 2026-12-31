import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { cleanPagedText, MAX_SOURCE_CHARS, SourceError } from '../ai/source-text.js';
import { sourceMetaWithSkeleton } from '../ai/source-skeleton.js';
import { DOCUMENT_UPLOAD_MB } from '../source-limits.js';
import type { BookSourceMeta } from '../types.js';

const unavailable = () => new SourceError(
  '扫描识别中断，请重新选择同一份文件，已读页可在一天内接着使用。',
  'Scan interrupted. Re-select the same file within a day to reuse completed pages.');
type Progress = { completed:number; total:number };
type Job = {
  bytes: Buffer;
  title:string;
  pages:number[];
  meta:BookSourceMeta;
  content:string;
  signal: AbortSignal;
  id?:string;
};

export class ScanImports {
  private tail: Promise<void> = Promise.resolve();
  private pendingBytes = 0;
  private running = new Map<string,Progress>();
  private stop?: () => void;
  private closed = false;
  constructor(private db:DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS scan_parts (digest TEXT, page INTEGER, body TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(digest,page)) WITHOUT ROWID');
    this.expire();
  }
  expire() {
    this.db.prepare('DELETE FROM scan_parts WHERE expires<=?').run(Date.now());
  }
  close() {
    this.closed=true;
    this.stop?.();
  }
  status(id:string) {
    return this.running.get(id) ?? {completed:0,total:0};
  }
  async read(job:Job) {
    if (this.closed || this.pendingBytes+job.bytes.length>4*DOCUMENT_UPLOAD_MB*1024*1024 || (job.id && this.running.has(job.id)))
      throw new SourceError('正在处理其他扫描件，请稍后再试。','More scans are in progress. Please try again shortly.');
    const progress={completed:0,total:job.pages.length};
    if (job.id) this.running.set(job.id, progress);
    this.pendingBytes+=job.bytes.length;
    const scheduled = this.tail.then(()=>this.process(job, progress));
    this.tail=scheduled.then(()=>{},()=>{});
    try { return await scheduled; }
    finally {
      if (job.id) this.running.delete(job.id);
      this.pendingBytes-=job.bytes.length;
    }
  }
  private async process(job:Job, progress:Progress) {
    const {bytes,pages,signal}=job;
    if (this.closed || signal.aborted) throw unavailable();
    const scanDigest=createHash('sha256').update(bytes).digest('hex');
    const digest='scan-v1:'+scanDigest;
    const texts=new Map<number,string>();
    let length=job.content.length;
    this.expire();
    const read=this.db.prepare('SELECT body FROM scan_parts WHERE digest=? AND page=?');
    const insert=this.db.prepare('INSERT OR REPLACE INTO scan_parts VALUES(?,?,?,?)');
    const remaining=pages.filter(page=>{
      const stored=read.get(digest,page);
      if (!stored) return true;
      const text=String(stored.body);
      length+=text.length;
      texts.set(page,text);
      progress.completed++;
      return false;
    });
    if (remaining.length) await new Promise<void>((resolve,reject)=>{
      const entry=import.meta.url.endsWith('.ts')?'../ai/scan-worker.ts':'../ai/scan-worker.js';
      const worker=new Worker(new URL(entry,import.meta.url),{
        workerData:{format:'pdf',bytes,pages:remaining},
        env:{TSX_DISABLE_CACHE:'1',TEMP:tmpdir(),TMP:tmpdir(),TMPDIR:tmpdir()},
        execArgv:[],stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:512},
      });
      worker.stdout.resume();
      worker.stderr.resume();
      const timeout=setTimeout(()=>finish(unavailable()),90_000);
      let ended=false;
      const abort=()=>finish(unavailable());
      const finish=(error?:Error)=>{
        if (ended) return;
        ended=true;
        this.stop=undefined;
        clearTimeout(timeout);
        signal.removeEventListener('abort',abort);
        void worker.terminate();
        if (error) reject(error); else resolve();
      };
      this.stop=abort;
      signal.addEventListener('abort',abort,{once:true});
      worker.once('error',abort);
      worker.once('exit',abort);
      worker.on('message',({page,text,done}:{page:number;text:string;done?:boolean})=>{
        if (ended) return;
        if (done) return finish(texts.size===pages.length ? undefined : unavailable());
        if (page!==remaining[progress.completed-(pages.length-remaining.length)] || typeof text!=='string') return abort();
        timeout.refresh();
        length+=text.length;
        if (length>MAX_SOURCE_CHARS) return finish(new SourceError('识别文字超过 200 万字符，请拆分后导入。','Split scans exceeding two million characters.'));
        try {
          if (text) insert.run(digest,page,text,Date.now()+86_400_000);
          texts.set(page,text);
          progress.completed++;
        } catch { abort(); }
      });
    });
    const recognized:number[]=[];
    const content=cleanPagedText(job.content.split(/(?=^<!-- page:\d+ -->)/m).map(block=>{
      const match=/^<!-- page:(\d+) -->/.exec(block);
      const n=Number(match?.[1]);
      const text=texts.get(n)?.trim();
      if (!match || !texts.has(n)) return block;
      // The visible rendering includes page numbers and native labels.
      // Don't duplicate the PDF text layer or expose obscured text.
      if (!text || !/[\p{L}\p{N}]{2}/u.test(text.replace(/\s+/g,'')) ||
          /^(?:page\s*|第\s*)?\d{1,5}(?:\s*页|\s*\/\s*\d+)?$/i.test(text)) return match[0]+'\n';
      recognized.push(n);
      return match[0]+'\n'+text+'\n';
    }).join(''));
    if (content.replace(/<!--.*?-->|\s/g,'').length < 10) throw new SourceError(
      '没有识别出正文，请换用更清晰的扫描件。','No readable text found. Try a clearer scan.');
    const meta=sourceMetaWithSkeleton({title:job.title,content,meta:{...job.meta,scanPages:recognized,scanDigest}});
    return {content,meta};
  }
  committed(meta?:BookSourceMeta) {
    if (meta?.scanDigest) this.db.prepare('DELETE FROM scan_parts WHERE digest=?').run('scan-v1:'+meta.scanDigest);
  }
}
