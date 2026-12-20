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
  const format = uploadedDocumentFormat(source);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  if (!format) return null;
  const kind = format;
  const label = kind.toUpperCase();
  async function attach(file: File) {
    setBusy(true);
    try {
      if (uploadFormat(file) !== kind) throw new Error('请选择原来的 ' + label + ' 文件。');
      let result = await api.attachOriginal(bookId, source.id, kind, file);
      if ('confirmImageSlides' in result) {
        const message = '这份旧课件没有可核对的文字，只能确认张数相同（' + result.confirmImageSlides + ' 张）。' +
          '\n请确认「' + file.name + '」就是「' + source.title + '」的原件。';
        if (!window.confirm(message)) return;
        result = await api.attachOriginal(bookId, source.id, kind, file, true);
        if ('confirmImageSlides' in result) throw new Error('资料已变化，请刷新后再补选原件。');
      }
      onAttached(result.source);
      onToast(label + ' 原件已保存在本机，原有引用已保留。');
    } catch (error) {
      onToast(error instanceof Error ? error.message : '无法保存原件，请重新选择。');
    } finally {
      setBusy(false);
    }
  }
  return <>
    <input hidden ref={input} type="file" accept={kind === 'pdf' ? '.pdf,application/pdf' : '.pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation'} onChange={e => {
      const file = e.currentTarget.files?.[0];
      e.currentTarget.value = '';
      if (file) void attach(file);
    }} />
    <button type="button" className="link-btn pdf-attach" disabled={busy}
      title={'选择当时上传的同一份 ' + label + '。保留原有编号和引用。'}
      onClick={() => input.current?.click()}>
      <Upload size={12} />{busy ? '正在核对…' : '补选 ' + label + ' 原件'}
    </button>
  </>;
}

const zoomSteps = [1, 1.25, 1.5, 2, 2.5, 3, 4];

function OriginalPage({ pdf, number, zoom }: { pdf: PDFDocumentProxy; number: number; zoom: number }) {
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
    canvas.setAttribute('aria-label', 'PDF 原件第 ' + number + ' 页');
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
  }, [pdf, number, width, zoom, attempt]);

  return <div className="pdf-sheet" ref={scroll} aria-busy={status === 'loading'}>
    {status === 'loading' && <div className="pdf-notice" role="status">正在显示原页…</div>}
    {status === 'failed' && <div className="pdf-notice" role="alert">
      此页暂时无法显示。
      <button type="button" className="link-btn" onClick={() => setAttempt(n => n + 1)}>重试</button>
    </div>}
    <div className="pdf-surface" ref={surface} hidden={status === 'failed'} />
  </div>;
}

export function DocumentOriginal({ citation, ...props }: OriginalProps & { citation?: NodeCitation | null }) {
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

  const name = (source.origin || source.title).split(/[\\/]/).pop() || '课件';
  const download = pptx && <a className="icon-btn" href={url} download={/\.pptx$/i.test(name) ? name : name + '.pptx'}
    title="下载 PPTX 原件" aria-label="下载 PPTX 原件"><Download size={14}/></a>;
  if (failed || !size || (pptx && !pageCount)) return <div className="pdf-notice" role="alert">
    <span>暂时无法打开原件。可以重试或查看提取文字。</span>
    <button type="button" className="link-btn" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>重试</button>
    <AttachOriginal {...props} onAttached={updated => { props.onAttached(updated); setFailed(false); setAttempt(n => n + 1); }} />
    {download}
  </div>;
  if (!pageCount) return <div className="pdf-notice" role="status">正在打开 {label} 原件…</div>;

  function jump(value: number) {
    if (Number.isInteger(value) && value >= 1 && value <= pageCount) {
      setPage(value);
      setEntry(String(value));
    } else setEntry(String(page));
  }
  const actualZoom = zoomSteps[zoom]!;
  const targetPage = citation?.pageNum;
  return <div className="pdf-original">
    <div className="pdf-tools" aria-label={label + ' 原件阅读工具'}>
      <div>
        <button type="button" className="icon-btn" aria-label={pptx ? '上一张' : '上一页'} disabled={page <= 1} onClick={() => jump(page-1)}><ChevronLeft size={16}/></button>
        <input aria-label={label + ' 页码'} inputMode="numeric" value={entry} onChange={e => setEntry(e.target.value)}
          onFocus={e => e.currentTarget.select()} onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); jump(Number(entry)); e.currentTarget.blur(); }
          }} onBlur={() => jump(Number(entry))}/>
        <span> / {pageCount}</span>
        <button type="button" className="icon-btn" aria-label={pptx ? '下一张' : '下一页'} disabled={page >= pageCount} onClick={() => jump(page+1)}><ChevronRight size={16}/></button>
      </div>
      {targetPage && page !== targetPage && targetPage <= pageCount &&
        <button type="button" className="link-btn" onClick={() => jump(targetPage)}>回引用页</button>}
      <div>
        <button type="button" className="icon-btn" aria-label="缩小原页" disabled={zoom === 0} onClick={() => setZoom(zoom-1)}><Minus size={14}/></button>
        <button type="button" className="pdf-fit" title="适合栏宽" aria-label="适合栏宽" onClick={() => setZoom(0)}>{Math.round(actualZoom * 100)}%</button>
        <button type="button" className="icon-btn" aria-label="放大原页" disabled={zoom === zoomSteps.length-1} onClick={() => setZoom(zoom+1)}><Plus size={14}/></button>
        {download}
      </div>
    </div>
    {page > pageCount || page < 1
      ? <div className="pdf-notice" role="alert">该引用的页码超出了原件范围。<button type="button" className="link-btn" onClick={() => jump(1)}>查看首页</button></div>
      : pptx ? <PptxSlide url={url} size={size} count={pageCount} page={page} zoom={actualZoom} onFileError={onFileError} />
      : pdf && <OriginalPage key={visit + ':' + page} pdf={pdf} number={page} zoom={actualZoom} />}
  </div>;
}
