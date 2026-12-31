import { t, useLanguage } from '../lib/language';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Minus, Plus, Upload } from 'lucide-react';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { api } from '../lib/api';
import { uploadFormat } from '../lib/sourceFiles';
import type { BookSource, NodeCitation } from '../types';

import { uploadedDocumentFormat } from '../../../server/src/shared/document-format';
import { PptxSlide } from './PptxSlide';

export function hasOriginal(source: BookSource) {
  return !!(source.originalPdfBytes || source.originalPptxBytes);
}

interface OriginalProps {
  bookId: string;
  source: BookSource;
  onAttached: (source: BookSource) => void;
  onToast: (text: string) => void;
}

export function AttachOriginal({ bookId, source, onAttached, onToast }: OriginalProps) {
  useLanguage();
  const format = uploadedDocumentFormat(source);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  if (!format) return null;
  const kind = format;
  const scan = kind === 'pdf' && !!source.meta?.scanDigest;
  const label = scan ? t('PDF 或照片', 'PDF or photo') : kind.toUpperCase();
  const accept = kind === 'pptx' ? '.pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation'
    : scan ? '.pdf,application/pdf,.png,.jpg,.jpeg,image/png,image/jpeg' : '.pdf,application/pdf';
  async function attach(file: File) {
    setBusy(true);
    try {
      const selected = uploadFormat(file);
      if (selected !== kind && !(scan && (selected === 'png' || selected === 'jpeg'))) {
        throw new Error(t(`请选择原来的 ${label}。`, `Choose the original ${label}.`));
      }
      let result = await api.attachOriginal(bookId, source.id, kind, file);
      if ('confirmImageSlides' in result) {
        const message = t(
          `这份旧课件没有可核对的文字，只能确认张数相同（${result.confirmImageSlides} 张）。\n请确认「${file.name}」就是「${source.title}」的原件。`,
          `This older presentation has no text to compare. Only the slide count matches (${result.confirmImageSlides}).\nIs “${file.name}” the original file for “${source.title}”?`,
        );
        if (!window.confirm(message)) return;
        result = await api.attachOriginal(bookId, source.id, kind, file, true);
        if ('confirmImageSlides' in result) throw new Error(t('资料已变化，请刷新后再补选原件。', 'The source has changed. Refresh and select the original file again.'));
      }
      onAttached(result.source);
      onToast(t(`${kind.toUpperCase()} 原件已保存在本机，原有引用已保留。`, `Original ${kind.toUpperCase()} saved locally. Existing citations are intact.`));
    } catch (error) {
      onToast(error instanceof Error ? error.message : t('无法保存原件，请重新选择。', 'Couldn’t save the original. Select the file again.'));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <input hidden ref={input} type="file" accept={accept} onChange={e => {
      const file = e.currentTarget.files?.[0];
      e.currentTarget.value = '';
      if (file) void attach(file);
    }} />
    <button type="button" className="link-btn pdf-attach" disabled={busy}
      title={t(`选择当时上传的同一份 ${label}。保留原有编号和引用。`, `Select the same ${label} you uploaded before. Numbering and citations will stay intact.`)}
      onClick={() => input.current?.click()}>
      <Upload size={12} />{busy ? t('正在核对…', 'Checking…') : scan ? t('补选 PDF 或照片', 'Attach PDF or photo') : t(`补选 ${label} 原件`, `Attach original ${label}`)}
    </button>
  </>;
}

const zoomSteps = [1, 1.25, 1.5, 2, 2.5, 3, 4];

function OriginalPage({ pdf, number, zoom }: { pdf: PDFDocumentProxy; number: number; zoom: number }) {
  const language = useLanguage();
  const scroll = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const position = useRef({ x:0.5, y:0 });
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);

  useLayoutEffect(() => {
    const el = scroll.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const viewport = scroll.current;
    const host = surface.current;
    if (!viewport || !host || width < 1) return;
    const view = viewport;
    const surfaceNode = host;
    let cancelled = false;
    let page: PDFPageProxy | undefined;
    let render: RenderTask | undefined;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', t(`PDF 原件第 ${number} 页`, `Original PDF, page ${number}`));
    setStatus('loading');

    async function paint() {
      const current = await pdf.getPage(number);
      if (cancelled) return;
      page = current;
      const pageBox = current.getViewport({ scale:1 });
      const cssWidth = Math.round(Math.max(1, width - 16) * zoom);
      const cssHeight = Math.round(cssWidth * pageBox.height / pageBox.width);
      // A single high-resolution page, bounded even for posters and high-DPI screens.
      const density = Math.min(Math.max(1.6, window.devicePixelRatio), 2.5,
        Math.sqrt(5_000_000 / (cssWidth * cssHeight)), 8192 / Math.max(cssWidth, cssHeight));
      const box = current.getViewport({ scale:cssWidth * density / pageBox.width });
      canvas.width = Math.ceil(box.width);
      canvas.height = Math.ceil(box.height);
      canvas.style.width = cssWidth + 'px';
      canvas.style.height = cssHeight + 'px';
      surfaceNode.replaceChildren(canvas);
      view.scrollLeft = position.current.x * (view.scrollWidth - view.clientWidth);
      view.scrollTop = position.current.y * (view.scrollHeight - view.clientHeight);
      render = current.render({ canvas, viewport:box, background:'#fff' });
      await render.promise;
      if (!cancelled) setStatus('ready');
    }
    void paint().catch(() => {
      if (!cancelled) setStatus('failed');
    });
    return () => {
      if (canvas.isConnected) {
        const maxX = view.scrollWidth - view.clientWidth;
        const maxY = view.scrollHeight - view.clientHeight;
        position.current = {
          x:maxX > 0 ? view.scrollLeft / maxX : 0.5,
          y:maxY > 0 ? view.scrollTop / maxY : 0,
        };
      }
      cancelled = true;
      render?.cancel();
      page?.cleanup();
      canvas.remove();
      canvas.width = canvas.height = 0;
    };
  }, [pdf, number, width, zoom, attempt, language]);

  return <div className="pdf-sheet" ref={scroll} aria-busy={status === 'loading'}>
    {status === 'loading' && <div className="pdf-notice" role="status">{t('正在显示原页…', 'Rendering page…')}</div>}
    {status === 'failed' && <div className="pdf-notice" role="alert">
      {t('此页暂时无法显示。', 'Couldn’t display this page.')}
      <button type="button" className="link-btn" onClick={() => setAttempt(n => n + 1)}>{t('重试', 'Retry')}</button>
    </div>}
    <div className="pdf-surface" ref={surface} hidden={status === 'failed'} />
  </div>;
}

export function DocumentOriginal({ citation, ...props }: OriginalProps & { citation?: NodeCitation | null }) {
  useLanguage();
  const { bookId, source } = props;
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [zoom, setZoom] = useState(0);
  const [page, setPage] = useState(citation?.pageNum ?? 1);
  const [entry, setEntry] = useState(String(page));
  const pptx = !!source.originalPptxBytes;
  const label = pptx ? 'PPTX' : 'PDF';
  const size = pptx ? source.originalPptxBytes : source.originalPdfBytes;
  const url = api.originalUrl(bookId, source.id, pptx ? 'pptx' : 'pdf');
  const pageCount = (pptx ? source.meta?.slideCount ?? source.meta?.pageCount : pdf?.numPages) ?? 0;
  const onFileError = useCallback(() => setFailed(true), []);
  const id = source.id;
  const [visit, setVisit] = useState(0);
  useLayoutEffect(() => {
    setPage(citation?.pageNum ?? 1);
    setVisit(n => n + 1);
  }, [citation, id]);
  useLayoutEffect(() => setEntry(String(page)), [page, visit]);

  useEffect(() => {
    if (pptx || !size) return;
    const controller = new AbortController();
    setFailed(false);
    setPdf(undefined);
    const fail = () => { if (!controller.signal.aborted) setFailed(true); };
    void import('../lib/pdfDocument').then(async ({ loadOriginalPdf }) => {
      if (controller.signal.aborted) return;
      const doc = await loadOriginalPdf(url,size,controller.signal,fail);
      if (!controller.signal.aborted) setPdf(doc);
    }).catch(fail);
    return () => controller.abort();
  }, [url, size, attempt, pptx]);

  const name = (source.origin || source.title).split(/[\\/]/).pop() || t('课件', 'Presentation');
  const download = pptx && <a className="icon-btn" href={url} download={/\.pptx$/i.test(name) ? name : name + '.pptx'}
    title={t('下载 PPTX 原件', 'Download original PPTX')} aria-label={t('下载 PPTX 原件', 'Download original PPTX')}><Download size={14}/></a>;
  if (failed || !size || (pptx && !pageCount)) return <div className="pdf-notice" role="alert">
    <span>{t('暂时无法打开原件。可以重试或查看提取文字。', 'Couldn’t open the original. Try again or view the extracted text.')}</span>
    <button type="button" className="link-btn" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>{t('重试', 'Retry')}</button>
    <AttachOriginal {...props} onAttached={updated => { props.onAttached(updated); setFailed(false); setAttempt(n => n + 1); }} />
    {download}
  </div>;
  if (!pageCount) return <div className="pdf-notice" role="status">{t(`正在打开 ${label} 原件…`, `Opening original ${label}…`)}</div>;

  function jump(value: number) {
    if (Number.isInteger(value) && value >= 1 && value <= pageCount) {
      setPage(value);
      setEntry(String(value));
    } else setEntry(String(page));
  }
  const actualZoom = zoomSteps[zoom]!;
  const targetPage = citation?.pageNum;
  return <div className="pdf-original">
    <div className="pdf-tools" aria-label={t(`${label} 原件阅读工具`, `${label} viewer controls`)}>
      <div>
        <button type="button" className="icon-btn" aria-label={pptx ? t('上一张', 'Previous slide') : t('上一页', 'Previous page')} disabled={page <= 1} onClick={() => jump(page-1)}><ChevronLeft size={16}/></button>
        <input aria-label={t(`${label} 页码`, pptx ? 'PPTX slide number' : 'PDF page number')} inputMode="numeric" value={entry} onChange={e => setEntry(e.target.value)}
          onFocus={e => e.currentTarget.select()} onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); jump(Number(entry)); e.currentTarget.blur(); }
          }} onBlur={() => jump(Number(entry))}/>
        <span> / {pageCount}</span>
        <button type="button" className="icon-btn" aria-label={pptx ? t('下一张', 'Next slide') : t('下一页', 'Next page')} disabled={page >= pageCount} onClick={() => jump(page+1)}><ChevronRight size={16}/></button>
      </div>
      {targetPage && page !== targetPage && targetPage <= pageCount &&
        <button type="button" className="link-btn" onClick={() => jump(targetPage)}>{t('回引用页', pptx ? 'Cited slide' : 'Cited page')}</button>}
      <div>
        <button type="button" className="icon-btn" aria-label={t('缩小原页', 'Zoom out')} disabled={zoom === 0} onClick={() => setZoom(zoom-1)}><Minus size={14}/></button>
        <button type="button" className="pdf-fit" title={t('适合栏宽', 'Fit to width')} aria-label={t('适合栏宽', 'Fit to width')} onClick={() => setZoom(0)}>{Math.round(actualZoom * 100)}%</button>
        <button type="button" className="icon-btn" aria-label={t('放大原页', 'Zoom in')} disabled={zoom === zoomSteps.length-1} onClick={() => setZoom(zoom+1)}><Plus size={14}/></button>
        {download}
      </div>
    </div>
    {page > pageCount || page < 1
      ? <div className="pdf-notice" role="alert">{t('该引用的页码超出了原件范围。', pptx ? 'The cited slide is out of range.' : 'The cited page is out of range.')}<button type="button" className="link-btn" onClick={() => jump(1)}>{t('查看首页', pptx ? 'First slide' : 'First page')}</button></div>
      : pptx ? <PptxSlide url={url} size={size} count={pageCount} page={page} zoom={actualZoom} onFileError={onFileError} />
      : pdf && <OriginalPage key={visit + ':' + page} pdf={pdf} number={page} zoom={actualZoom} />}
  </div>;
}
