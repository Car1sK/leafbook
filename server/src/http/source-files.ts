import express, { type Express, type Request, type RequestHandler, type Response } from 'express';
import { extractPdfTextWithMeta } from '../ai/pdf-parser.js';
import { extractPptxTextWithMeta } from '../ai/pptx-parser.js';
import { decodedSourceName, sourceTitle } from '../ai/source-name.js';
import { cleanPagedText } from '../ai/source-text.js';
import { originalFormats, type OriginalFormat } from '../shared/document-format.js';
import { DOCUMENT_UPLOAD_MB, TEXT_UPLOAD_MB } from '../source-limits.js';
import type { BookStore } from '../storage/book-store.js';
import type { NewSource } from '../storage/source-library.js';

type Format = OriginalFormat | 'text';
type SourceParams = { bookId: string; sourceId: string };
const originalPath = (format: OriginalFormat) => '/api/books/:bookId/sources/:sourceId/original.' + format;
const mediaTypes = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function upload(format: Format): RequestHandler {
  const types = ['application/octet-stream'];
  if (format !== 'text') types.push(mediaTypes[format]);
  const limit = format === 'text' ? TEXT_UPLOAD_MB : DOCUMENT_UPLOAD_MB;
  const raw = express.raw({ type: types, limit: limit + 'mb', inflate: false });
  return (req, res, next) => raw(req, res, error => {
    if (error) return next(error);
    if (req.body === undefined) {
      res.status(415).json({ error: { code: 'unsupported_media_type', message: '请按所选文件类型上传。', retryable: false } });
      return;
    }
    next();
  });
}

async function readUpload(req: Request, format: Format): Promise<NewSource> {
  const origin = decodedSourceName(req.get('x-file-name'), format === 'text' ? 'document.txt' : 'document.' + format);
  const title = sourceTitle(origin.replace(/\.[^.]+$/, ''), '文档');
  const bytes = req.body;
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('文件为空或格式不支持。');
  if (format === 'text') {
    if (bytes.includes(0)) throw new Error('请用 UTF-8 文本、PDF 或 PPTX 格式导入。');
    const content = cleanPagedText(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (content.length < 10) throw new Error('文件文字太少，请确认内容。');
    return { title, kind: 'file', origin, content, meta: { lineCount: content.split('\n').length } };
  }
  const parse = format === 'pdf' ? extractPdfTextWithMeta : extractPptxTextWithMeta;
  const { content, meta } = await parse(bytes, title);
  return { title, kind: 'file', origin, content, meta };
}

export function mountSourceUploads(app: Express, store: BookStore, fail: (res: Response, error: unknown) => void) {
  for (const format of [...originalFormats, 'text'] as const) {
    const raw = upload(format);
    app.post('/api/source-drafts/' + format, raw, async (req, res) => {
      try {
        const input = await readUpload(req, format);
        if (res.destroyed) return;
        res.status(201).json(await store.stageSource(req.get('x-source-draft'), input, format === 'text' ? undefined : req.body));
      } catch (error) { fail(res, error); }
    });
    app.post<{ bookId: string }>(`/api/books/:bookId/sources/upload-${format}`, raw, async (req, res) => {
      try {
        const input = await readUpload(req, format);
        if (res.destroyed) return;
        res.status(201).json(await store.addBookSource(req.params.bookId, input, format === 'text' ? undefined : req.body));
      } catch (error) { fail(res, error); }
    });
    if (format === 'text') continue;
    app.post('/api/sources/extract-' + format + '-raw', raw, async (req, res) => {
      try {
        const { title, content, meta } = await readUpload(req, format);
        res.json({ title, content, charCount: content.length, meta });
      } catch (error) { fail(res, error); }
    });
    app.post<SourceParams>(originalPath(format), raw, async (req, res) => {
      try {
        if (!Buffer.isBuffer(req.body)) throw new Error('请选择 ' + format.toUpperCase() + ' 原件。');
        res.json(await store.attachOriginalFile(req.params.bookId, req.params.sourceId, format, req.body, req.query.confirmImages === '1'));
      } catch (error) { fail(res, error); }
    });
  }
}

export function mountSourceFiles(app: Express, store: BookStore, fail: (res: Response, error: unknown) => void) {
  app.get('/api/books/:bookId/source-index', (req,res) => {
    try {
      res.set('Cache-Control','no-store').json({ sources:store.sourceIndex(req.params.bookId) });
    } catch (error) { fail(res,error); }
  });

  app.get('/api/source-drafts/:draftId', (req, res) => {
    try {
      res.set('Cache-Control', 'no-store').json({ sources: store.listDraft(req.params.draftId) });
    } catch (error) { fail(res, error); }
  });

  app.delete('/api/source-drafts/:draftId/:sourceId', async (req, res) => {
    try {
      await store.removeDraftSource(req.params.draftId, req.params.sourceId);
      res.json({ ok: true });
    } catch (error) { fail(res, error); }
  });

  for (const format of originalFormats) {
    app.get<SourceParams>(originalPath(format), (req, res) => {
      try {
        const original = store.getOriginalFile(req.params.bookId, req.params.sourceId, format);
        if (!original) throw new Error('找不到该资料的 ' + format.toUpperCase() + ' 原件。');
        res.set({
          'Content-Type': mediaTypes[format],
          'Content-Disposition': format === 'pdf' ? 'attachment; filename="source.pdf"' : 'attachment',
          'Cache-Control': 'private, no-store',
        });
        res.sendFile(original.path, { acceptRanges:true, cacheControl:false, dotfiles:'allow' }, error => {
          if (!error || res.destroyed) return;
          if (res.headersSent) return res.destroy();
          if ('status' in error && error.status === 416) {
            res.set('Content-Range', 'bytes */' + original.size).status(416).end();
            return;
          }
          res.removeHeader('Content-Disposition');
          res.removeHeader('Content-Type');
          fail(res, new Error('找不到 ' + format.toUpperCase() + ' 原件，请重新补选文件。'));
        });
      } catch (error) { fail(res, error); }
    });
  }

  app.get('/api/books/:bookId/sources/:sourceId', async (req, res) => {
    try {
      const source = await store.getBookSource(req.params.bookId, req.params.sourceId);
      if (!source) throw new Error('找不到该资料，可能已被移除。');
      res.set('Cache-Control', 'no-store').json({ source });
    } catch (error) { fail(res, error); }
  });
}
