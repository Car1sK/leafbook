import express, { type Express, type Request, type RequestHandler, type Response } from 'express';
import { parseDocument } from '../ai/document-parser.js';
import { imageFormats, mediaTypes, studyFormats, type UploadFormat as Format } from '../shared/upload-format.js';
import { extractPptxTextWithMeta } from '../ai/pptx-parser.js';
import { decodedSourceName, sourceTitle } from '../ai/source-name.js';
import { cleanPagedText } from '../ai/source-text.js';
import { uiText } from '../languages.js';
import { originalFormats, type OriginalFormat } from '../shared/document-format.js';
import { DOCUMENT_UPLOAD_MB, TEXT_UPLOAD_MB } from '../source-limits.js';
import type { BookStore } from '../storage/book-store.js';
import type { NewSource } from '../storage/source-library.js';
import { MissingOriginalError } from '../storage/source-originals.js';

type SourceParams = { bookId: string; sourceId: string };
const originalPath = (format: OriginalFormat) => '/api/books/:bookId/sources/:sourceId/original.' + format;

function upload(format: Format): RequestHandler {
  const types = ['application/octet-stream'];
  if (format !== 'text') types.push(mediaTypes[format]);
  const limit = ['text','csv','tsv'].includes(format) ? TEXT_UPLOAD_MB : DOCUMENT_UPLOAD_MB;
  const raw = express.raw({ type: types, limit: limit + 'mb', inflate: false });
  return (req, res, next) => raw(req, res, error => {
    if (error) return next(error);
    if (req.body === undefined) {
      const message = uiText('请按所选文件类型上传。', 'Upload a file that matches the selected file type.');
      res.status(415).json({ error: { code: 'unsupported_media_type', message, retryable: false } });
      return;
    }
    next();
  });
}

export async function readLocalPdf(store: BookStore, bytes: Buffer, title: string, signal: AbortSignal, id?: string) {
  const parsed = await parseDocument({format:'pdf',bytes,title,localScan:true},signal);
  if (!parsed.scanPages?.length) return parsed;
  return store.scans.read({
    bytes,title,pages:parsed.scanPages,meta:parsed.meta,content:parsed.content,signal,
    id:id && /^[a-zA-Z0-9_-]{8,80}$/.test(id) ? id : undefined,
  });
}

async function readUpload(req: Request, format: Format, store:BookStore, signal:AbortSignal): Promise<NewSource> {
  const origin = decodedSourceName(req.get('x-file-name'), format === 'text' ? 'document.txt' : 'document.' + format);
  const title = sourceTitle(origin.replace(/\.[^.]+$/, ''), '文档');
  const bytes = req.body;
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error(uiText('文件为空或格式不支持。', 'The file is empty or its format is unsupported.'));
  if (format === 'text') {
    const invalid = () => new Error(uiText('请将文本另存为 UTF-8 编码后上传。', 'Save this text file as UTF-8 before uploading.'));
    if (bytes.includes(0)) throw invalid();
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw invalid(); }
    const content = cleanPagedText(text);
    if (content.length < 10) throw new Error(uiText('文件文字太少，请确认内容。', 'The file contains too little text. Check its contents and try again.'));
    return { title, kind: 'file', origin, content, meta: { lineCount: content.split('\n').length } };
  }
  if (format === 'pdf' || format === 'png' || format === 'jpeg') {
    const photo = format !== 'pdf';
    const pdf = photo ? Buffer.from((await parseDocument({format,bytes,title},signal)).pdf) : bytes;
    req.body=pdf;
    const {content,meta}=await readLocalPdf(store, pdf, title, signal, req.get('x-upload-id'));
    return { title, kind:'file', origin, content, meta };
  }
  const { content, meta } = format==='pptx' ? await extractPptxTextWithMeta(bytes,title)
    : await parseDocument({format,bytes,title},signal);
  if (format!=='pptx') meta.lineCount=content.split('\n').length;
  return { title, kind: 'file', origin, content, meta };
}

export function mountSourceUploads(app: Express, store: BookStore, fail: (res: Response, error: unknown) => void) {
  app.get('/api/source-progress/:id', (req,res)=>{
    res.set('Cache-Control','no-store').json(store.scans.status(req.params.id));
  });
  const read = async (req:Request,res:Response,format:Format) => {
    const controller=new AbortController();
    const abort=()=>controller.abort();
    res.once('close',abort);
    try { return await readUpload(req,format,store,controller.signal); }
    finally { res.off('close',abort); }
  };
  for (const format of [...originalFormats,...studyFormats,...imageFormats, 'text'] as const) {
    const raw = upload(format);
    app.post('/api/source-drafts/' + format, raw, async (req, res) => {
      try {
        const input = await read(req,res,format);
        if (res.destroyed) return;
        const saved=await store.stageSource(req.get('x-source-draft'), input, ['pdf','pptx'].includes(input.meta?.docFormat ?? '') ? req.body : undefined);
        store.scans.committed(input.meta);
        res.status(201).json(saved);
      } catch (error) { fail(res, error); }
    });
    app.post<{ bookId: string }>(`/api/books/:bookId/sources/upload-${format}`, raw, async (req, res) => {
      try {
        const input = await read(req,res,format);
        if (res.destroyed) return;
        const saved=await store.addBookSource(req.params.bookId, input, ['pdf','pptx'].includes(input.meta?.docFormat ?? '') ? req.body : undefined);
        store.scans.committed(input.meta);
        res.status(201).json(saved);
      } catch (error) { fail(res, error); }
    });
    if (format!=='pdf' && format!=='pptx') continue;
    app.post('/api/sources/extract-' + format + '-raw', raw, async (req, res) => {
      try {
        const { title, content, meta } = await read(req,res,format);
        res.json({ title, content, charCount: content.length, meta });
      } catch (error) { fail(res, error); }
    });
    app.post<SourceParams>(originalPath(format), raw, async (req, res) => {
      try {
        if (!Buffer.isBuffer(req.body)) throw new Error(uiText('请选择 ' + format.toUpperCase() + ' 原件。',
          `Select the original ${format.toUpperCase()} file.`));
        res.json(await store.attachOriginalFile(req.params.bookId, req.params.sourceId, format, req.body, req.query.confirmImages === '1'));
      } catch (error) { fail(res, error); }
    });
  }
}

function notFound(res: Response, message: string) {
  res.status(404).json({ error: { code: 'not_found', message, retryable: false } });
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
        if (!original) return notFound(res, uiText('找不到该资料的 ' + format.toUpperCase() + ' 原件。',
          `The original ${format.toUpperCase()} file for this source was not found.`));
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
          notFound(res, uiText('找不到 ' + format.toUpperCase() + ' 原件，请重新补选文件。',
            `The original ${format.toUpperCase()} file was not found. Select it again.`));
        });
      } catch (error) {
        if (error instanceof MissingOriginalError) return notFound(res, error.message);
        fail(res, error);
      }
    });
  }

  app.get('/api/books/:bookId/sources/:sourceId', async (req, res) => {
    try {
      const source = await store.getBookSource(req.params.bookId, req.params.sourceId);
      if (!source) return notFound(res, uiText('找不到该资料，可能已被移除。', 'Source not found. It may have been removed.'));
      res.set('Cache-Control', 'no-store').json({ source });
    } catch (error) { fail(res, error); }
  });
}
