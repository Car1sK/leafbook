import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus, Upload } from 'lucide-react';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { api } from '../lib/api';
import { uploadFormat } from '../lib/sourceFiles';
import type { BookSource, NodeCitation } from '../types';

export { isUploadedPdf } from '../../../server/src/shared/pdf-source';

interface OriginalProps {
  bookId: string;
  source: BookSource;
  onAttached: (source: BookSource) => void;
  onToast: (text: string) => void;
}

export function AttachPdf({ bookId, source, onAttached, onToast }: OriginalProps) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function attach(file: File) {
    setBusy(true);
    try {
      if (uploadFormat(file) !== 'pdf') throw new Error('请选择原来的 PDF 文件。');
      const result = await api.attachOriginalPdf(bookId, source.id, file);
      onAttached(result.source);
      onToast('页数和正文已核对，PDF 原件已保存在本机。');
    } catch (error) {
      onToast(error instanceof Error ? error.message : '无法保存原件，请重新选择。');
    } finally {
      setBusy(false);
    }
  }
  return <>
    <input hidden ref={input} type="file" accept=".pdf,application/pdf" onChange={e => {
      const file = e.currentTarget.files?.[0];
      e.currentTarget.value = '';
      if (file) void attach(file);
    }} />
    <button type="button" className="link-btn pdf-attach" disabled={busy}
      title="选择当时上传的同一份 PDF。核对页数和文字后保留原有引用。"
      onClick={() => input.current?.click()}>
      <Upload size={12} />{busy ? '正在核对…' : '补选 PDF 原件'}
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

export function PdfOriginal({ citation, ...props }: OriginalProps & { citation?: NodeCitation | null }) {
  const { bookId, source } = props;
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [zoom, setZoom] = useState(0);
  const [page, setPage] = useState(citation?.pageNum ?? 1);
  const [entry, setEntry] = useState(String(page));
  const size = source.originalPdfBytes;
  const id = source.id;
  const [visit, setVisit] = useState(0);
  useLayoutEffect(() => {
    setPage(citation?.pageNum ?? 1);
    setVisit(n => n + 1);
  }, [citation, id]);
  useLayoutEffect(() => setEntry(String(page)), [page, visit]);

  useEffect(() => {
    if (!size) return;
    const controller = new AbortController();
    setFailed(false);
    setPdf(undefined);
    const fail = () => { if (!controller.signal.aborted) setFailed(true); };
    void import('../lib/pdfDocument').then(async ({ loadOriginalPdf }) => {
      if (controller.signal.aborted) return;
      const doc = await loadOriginalPdf(api.originalPdfUrl(bookId,id),size,controller.signal,fail);
      if (!controller.signal.aborted) setPdf(doc);
    }).catch(fail);
    return () => controller.abort();
  }, [bookId, id, size, attempt]);

  if (failed) return <div className="pdf-notice" role="alert">
    <span>暂时无法打开原件。可以重试或查看提取文字。</span>
    <button type="button" className="link-btn" onClick={() => setAttempt(n => n + 1)}>重试</button>
    <AttachPdf {...props} onAttached={source => { props.onAttached(source); setAttempt(n => n + 1); }} />
  </div>;
  if (!pdf) return <div className="pdf-notice" role="status">正在打开 PDF 原件…</div>;

  function jump(value: number) {
    if (pdf && Number.isInteger(value) && value >= 1 && value <= pdf.numPages) {
      setPage(value);
      setEntry(String(value));
    } else setEntry(String(page));
  }
  const actualZoom = zoomSteps[zoom]!;
  const targetPage = citation?.pageNum;
  return <div className="pdf-original">
    <div className="pdf-tools" aria-label="PDF 原件阅读工具">
      <div>
        <button type="button" className="icon-btn" aria-label="上一页" disabled={page <= 1} onClick={() => jump(page-1)}><ChevronLeft size={16}/></button>
        <input aria-label="PDF 页码" inputMode="numeric" value={entry} onChange={e => setEntry(e.target.value)}
          onFocus={e => e.currentTarget.select()} onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); jump(Number(entry)); e.currentTarget.blur(); }
          }} onBlur={() => jump(Number(entry))}/>
        <span> / {pdf.numPages}</span>
        <button type="button" className="icon-btn" aria-label="下一页" disabled={page >= pdf.numPages} onClick={() => jump(page+1)}><ChevronRight size={16}/></button>
      </div>
      {targetPage && page !== targetPage && targetPage <= pdf.numPages &&
        <button type="button" className="link-btn" onClick={() => jump(targetPage)}>回引用页</button>}
      <div>
        <button type="button" className="icon-btn" aria-label="缩小原页" disabled={zoom === 0} onClick={() => setZoom(zoom-1)}><Minus size={14}/></button>
        <button type="button" className="pdf-fit" title="适合栏宽" aria-label="适合栏宽" onClick={() => setZoom(0)}>{Math.round(actualZoom * 100)}%</button>
        <button type="button" className="icon-btn" aria-label="放大原页" disabled={zoom === zoomSteps.length-1} onClick={() => setZoom(zoom+1)}><Plus size={14}/></button>
      </div>
    </div>
    {page > pdf.numPages || page < 1
      ? <div className="pdf-notice" role="alert">该引用的页码超出了原件范围。<button type="button" className="link-btn" onClick={() => jump(1)}>查看首页</button></div>
      : <OriginalPage key={visit + ':' + page} pdf={pdf} number={page} zoom={actualZoom} />}
  </div>;
}
