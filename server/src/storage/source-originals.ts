import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { originalFormats, uploadedDocumentFormat, type OriginalFormat } from '../shared/document-format.js';
import { DOCUMENT_UPLOAD_MB } from '../source-limits.js';
import type { BookSource } from '../types.js';

type FileInfo = { format: OriginalFormat; digest: string; size: number };

export function originalBytes(format: OriginalFormat, size: number) {
  return format === 'pdf' ? { originalPdfBytes: size } : { originalPptxBytes: size };
}

// Only local uploads reach this store. Original bytes never enter book objects,
// full-text indexes, cloud prompts, or the single-book JSON export.
export class SourceOriginals {
  constructor(private readonly db: DatabaseSync, private readonly dataDir: string, private readonly linked?: (id:string)=>void) {
    // A crash between rename and commit can leave a complete but unreferenced
    // file, or a partially written upload.
    for (const format of originalFormats) {
      const dir = this.#directory(format);
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        if (/^[a-f0-9]{64}\./.test(name) && name.slice(65) === format) this.#discardIfUnused(format, name.slice(0,64));
        if (/^upload-[a-f0-9-]{36}\.tmp$/.test(name)) this.#unlink(join(dir, name));
      }
    }
  }

  #directory(format: OriginalFormat) {
    return join(this.dataDir, format + '-originals');
  }

  pathForIndex(format: OriginalFormat, digest: string) {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('原件记录异常，请重新补选文件。');
    return join(this.#directory(format), digest + '.' + format);
  }

  #unlink(path: string) {
    try { unlinkSync(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('原件仍在使用，下次启动时再清理。');
    }
  }

  #discardIfUnused(format: OriginalFormat, digest: string) {
    if (!this.db.prepare('SELECT 1 FROM source_pdf_links WHERE format=? AND digest=? LIMIT 1').get(format, digest)) {
      this.#unlink(this.pathForIndex(format, digest));
    }
  }

  // Read only committed cascades. A rolled back deletion never loses its file.
  collect() {
    for (const row of this.db.prepare('DELETE FROM unused_originals RETURNING format,digest').all()) {
      this.#discardIfUnused(row.format as OriginalFormat, String(row.digest));
    }
  }

  // Complete the asynchronous write before taking the SQLite write lock. The
  // final rename, linking transaction and last-link cleanup are synchronous.
  async save<T>(source: BookSource, bytes: Buffer | undefined, commit: (file?: FileInfo) => T | Promise<T>): Promise<T> {
    if (!bytes) return commit();
    const format = uploadedDocumentFormat(source);
    if (!format) throw new Error('只能保存本机上传的 PDF 或 PPTX 原件。');
    const validHeader = format === 'pdf' ? bytes.subarray(0, 1024).includes('%PDF-')
      : bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50;
    if (!validHeader || bytes.length > DOCUMENT_UPLOAD_MB * 1024 * 1024) {
      throw new Error('请提供有效的 ' + format.toUpperCase() + ' 原件。');
    }
    const digest = createHash('sha256').update(bytes).digest('hex');
    const file = { format, digest, size: bytes.length };
    const path = this.pathForIndex(format, digest);
    const stored = () => statSync(path, {throwIfNoEntry:false})?.size === file.size;
    if (stored()) return commit(file);

    const dir = this.#directory(format);
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, 'upload-' + randomUUID() + '.tmp');
    try {
      await writeFile(tmp, bytes, { flag:'wx', flush:true });
      if (stored()) this.#unlink(tmp);
      else renameSync(tmp, path);
      return await commit(file);
    } catch (error) {
      this.#unlink(tmp);
      this.#discardIfUnused(format, digest);
      throw error;
    }
  }

  link(bookId: string, source: BookSource, file: FileInfo) {
    // A batched save may have yielded while another book dropped its last reference.
    if (statSync(this.pathForIndex(file.format, file.digest), { throwIfNoEntry: false })?.size !== file.size) {
      throw new Error('原件写入未完成，请重试。');
    }
    const existing = this.db.prepare('SELECT format,digest FROM source_pdf_links WHERE book_id=? AND source_id=?')
      .get(bookId, source.id);
    if (existing) {
      if (existing.format !== file.format || existing.digest !== file.digest) {
        throw new Error('这份资料已关联其他 ' + file.format.toUpperCase() + '，请选择原文件。');
      }
    } else {
      this.db.prepare('INSERT INTO source_pdf_links(book_id,source_id,format,digest,size) VALUES(?,?,?,?,?)')
        .run(bookId, source.id, file.format, file.digest, file.size);
    }
    Object.assign(source, originalBytes(file.format, file.size));
    this.linked?.(bookId);
  }

  original(bookId: string, sourceId: string, format: OriginalFormat) {
    const row = this.db.prepare(`SELECT digest,size FROM source_pdf_links
      JOIN books ON books.id=source_pdf_links.book_id
      WHERE book_id=? AND source_id=? AND format=? AND draft_expires_at IS NULL`).get(bookId, sourceId, format);
    if (!row) return;
    const path = this.pathForIndex(format, String(row.digest));
    const size = Number(row.size);
    if (statSync(path, { throwIfNoEntry: false })?.size !== size) throw new Error('找不到完整原件，请重新补选文件。');
    return { path, size };
  }
}
