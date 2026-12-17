import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { DOCUMENT_UPLOAD_MB } from '../source-limits.js';

type FileInfo = { digest: string; size: number };

export function initializePdfLinks(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS source_pdf_links (
      book_id TEXT NOT NULL, source_id TEXT NOT NULL,
      digest TEXT NOT NULL, size INTEGER NOT NULL CHECK(size > 0),
      PRIMARY KEY(book_id, source_id),
      FOREIGN KEY(book_id, source_id) REFERENCES sources(book_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_source_pdf_digest ON source_pdf_links(digest);

    CREATE TEMP TABLE IF NOT EXISTS unused_pdf_files (digest TEXT PRIMARY KEY);
    CREATE TEMP TRIGGER IF NOT EXISTS track_unused_pdf AFTER DELETE ON source_pdf_links
    BEGIN
      INSERT OR IGNORE INTO unused_pdf_files (digest) VALUES (OLD.digest);
    END;
  `);
}

// Only local uploads reach this store. Original bytes never enter book objects,
// full-text indexes, cloud prompts, or the single-book JSON export.
export class PdfOriginals {
  readonly #directory: string;
  constructor(private readonly db: DatabaseSync, dataDir: string) {
    this.#directory = join(dataDir, 'pdf-originals');
    // One service owns this directory. A crash between rename and commit can
    // leave a complete but unreferenced file, or a partially written upload.
    if (existsSync(this.#directory)) {
      for (const name of readdirSync(this.#directory)) {
        if (/^[a-f0-9]{64}\.pdf$/.test(name)) this.#discardIfUnused(name.slice(0,64));
        if (/^upload-[a-f0-9-]{36}\.tmp$/.test(name)) this.#unlink(join(this.#directory, name));
      }
    }
  }

  #path(digest: string) {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('原件记录异常，请重新补选 PDF。');
    return join(this.#directory, digest + '.pdf');
  }

  #unlink(path: string) {
    try { unlinkSync(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('PDF 文件仍在使用，下次启动时再清理。');
    }
  }

  #discardIfUnused(digest: string) {
    if (!this.db.prepare('SELECT 1 FROM source_pdf_links WHERE digest=? LIMIT 1').get(digest)) {
      this.#unlink(this.#path(digest));
    }
  }

  // Read only committed cascades. A rolled back deletion never loses its PDF.
  collect() {
    for (const row of this.db.prepare('DELETE FROM unused_pdf_files RETURNING digest').all()) {
      this.#discardIfUnused(String(row.digest));
    }
  }

  // Complete the asynchronous write before taking the SQLite write lock. The
  // final rename, linking transaction and last-link cleanup are synchronous.
  async save<T>(bytes: Buffer | undefined, commit: (file?: FileInfo) => T | Promise<T>): Promise<T> {
    if (!bytes) return commit();
    if (!bytes.length || bytes.length > DOCUMENT_UPLOAD_MB * 1024 * 1024 ||
        !bytes.subarray(0, 1024).includes('%PDF-')) throw new Error('请提供有效的 PDF 原件。');
    const digest = createHash('sha256').update(bytes).digest('hex');
    const file = { digest, size: bytes.length };
    const path = this.#path(digest);
    const stored = () => statSync(path, {throwIfNoEntry:false})?.size === file.size;
    if (stored()) return commit(file);

    await mkdir(this.#directory, { recursive: true });
    const tmp = join(this.#directory, 'upload-' + randomUUID() + '.tmp');
    try {
      await writeFile(tmp, bytes, { flag:'wx', flush:true });
      if (stored()) this.#unlink(tmp);
      else renameSync(tmp, path);
      return await commit(file);
    } catch (error) {
      this.#unlink(tmp);
      this.#discardIfUnused(digest);
      throw error;
    }
  }

  link(bookId: string, sourceId: string, file: FileInfo) {
    // A batched save may have yielded while another book dropped its last reference.
    if (statSync(this.#path(file.digest), { throwIfNoEntry: false })?.size !== file.size) {
      throw new Error('原件写入未完成，请重试。');
    }
    const existing = this.db.prepare('SELECT digest FROM source_pdf_links WHERE book_id=? AND source_id=?').get(bookId, sourceId);
    if (existing) {
      if (existing.digest !== file.digest) throw new Error('这份资料已关联其他 PDF，请选择原文件。');
      return;
    }
    this.db.prepare('INSERT INTO source_pdf_links(book_id,source_id,digest,size) VALUES(?,?,?,?)')
      .run(bookId, sourceId, file.digest, file.size);
  }

  original(bookId: string, sourceId: string) {
    const row = this.db.prepare(`SELECT digest,size FROM source_pdf_links
      JOIN books ON books.id=source_pdf_links.book_id
      WHERE book_id=? AND source_id=? AND draft_expires_at IS NULL`).get(bookId, sourceId);
    if (!row) return;
    return { path:this.#path(String(row.digest)), size:Number(row.size) };
  }
}
