import { isUtf8 } from 'node:buffer';
import { Readable } from 'node:stream';
import express, { type Express, type Response } from 'express';
import { MissingItemError, uiText } from '../languages.js';
import { BackupTooLarge, MAX_BACKUP_BYTES, type BookBackup } from '../storage/backup-schema.js';
import { bookForReader } from '../storage/source-library.js';
import type { BookStore } from '../storage/book-store.js';

// 先逐份计量同一份快照，再随下载进度编码，避免在内存中额外缓存整本备份。
function* encodeBackup({ sources = [], ...book }: BookBackup) {
  yield JSON.stringify(book, null, 2).slice(0, -2) + ',\n  "sources": [\n';
  for (const [index, source] of sources.entries()) {
    if (index) yield ',\n';
    yield JSON.stringify(source, null, 2);
  }
  yield '\n]}\n';
}

export function mountBookBackup(app: Express, store: BookStore, sendHttpError: (res: Response, error: unknown) => void) {
  function fail(res: Response, error: unknown) {
    if (error instanceof BackupTooLarge) {
      res.status(413).json({ error: { code: 'backup_too_large', message: error.message, retryable: false } });
    } else {
      sendHttpError(res, error);
    }
  }

  app.get('/api/books/:bookId/export.json', async (req, res) => {
    try {
      const backup = await store.exportBackup(req.params.bookId);
      if (!backup) return sendHttpError(res, new MissingItemError('找不到对应的书本。', 'Book not found.'));
      let length = 0;
      for (const chunk of encodeBackup(backup)) {
        length += Buffer.byteLength(chunk);
        if (length > MAX_BACKUP_BYTES) throw new BackupTooLarge();
      }
      const name = encodeURIComponent(backup.title + '.json');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="book.json"; filename*=UTF-8''${name}`);
      res.setHeader('Content-Length', length);
      res.setHeader('Cache-Control', 'no-store');
      Readable.from(encodeBackup(backup), { objectMode: false }).pipe(res);
    } catch (error) {
      fail(res, error);
    }
  });

  const parse = express.json({
    limit: MAX_BACKUP_BYTES, inflate: false,
    verify(_req, _res, buffer) {
      if (!isUtf8(buffer)) throw new Error(uiText('备份不是有效的 UTF-8 文本。', 'The backup is not valid UTF-8 text.'));
    },
  });
  app.post('/api/books/restore', (req, res, next) => {
    if (Number(req.headers['content-length']) > MAX_BACKUP_BYTES) return fail(res, new BackupTooLarge());
    parse(req, res, (error?: unknown) => {
      if (!error) return next();
      const tooLarge = typeof error === 'object' && 'status' in error && error.status === 413;
      fail(res, tooLarge ? new BackupTooLarge() : new Error(uiText('无法读取备份，请选择完整的 UTF-8 JSON 文件。', 'Could not read the backup. Choose a complete JSON file encoded in UTF-8.')));
    });
  }, async (req, res) => {
    try {
      const book = await store.restoreBackup(req.body);
      res.status(201).json({ book: bookForReader(book) });
    } catch (error) {
      fail(res, error);
    }
  });
}
