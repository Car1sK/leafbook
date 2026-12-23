import { t, useLanguage } from '../lib/language';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SlideReply, SlideRequest } from '../lib/pptx.worker';

type Frame = { page: number; width: number; height: number; srcDoc: string };

// Keep all deck markup out of the reader DOM. The inert template never loads
// embedded URLs. The resulting frame has no script, network or origin privileges.
function slideFrame({ page, width, height, html, css }: Extract<SlideReply, { html: string }>): Frame {
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('script,style,link,base,meta,iframe,object,embed,form,video,audio,source').forEach(el => el.remove());
  for (const el of template.content.querySelectorAll('[src],[srcset],[href],[*|href]')) {
    for (const attr of [...el.attributes]) {
      if (attr.localName === 'srcset' || attr.localName === 'src' && !attr.value.startsWith('data:image/') ||
          attr.localName === 'href' && !/^(?:#|data:image\/)/i.test(attr.value)) el.removeAttributeNode(attr);
    }
  }
  const srcDoc = `<!doctype html><html><head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'">
    <style>${css.replaceAll('<', '\\3c ')}
      html, body { margin:0; padding:0; overflow:hidden; background:white; color-scheme:light; }
      .pptxjs .slide { margin:0; }
    </style></head><body inert><div class="pptxjs">${template.innerHTML}</div></body></html>`;
  return { page, width, height, srcDoc };
}

export function PptxSlide({ url, size, count, page, zoom, onFileError }: SlideRequest & {
  zoom: number; onFileError: () => void;
}) {
  useLanguage();
  const sheet = useRef<HTMLDivElement>(null);
  const worker = useRef<Worker | null>(null);
  const [frame, setFrame] = useState<Frame>();
  const [width, setWidth] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useLayoutEffect(() => {
    const host = sheet.current!;
    const measure = () => setWidth(host.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    try {
      worker.current = new Worker(new URL('../lib/pptx.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      onFileError();
    }
    return () => {
      worker.current?.terminate();
      worker.current = null;
    };
  }, [url, size, count, attempt, onFileError]);

  useEffect(() => {
    const task = worker.current;
    if (!task) return;
    setFrame(undefined);
    setFailed(false);
    sheet.current?.scrollTo(0, 0);
    const timeout = window.setTimeout(() => {
      task.terminate();
      onFileError();
    }, 30_000);
    task.onerror = () => {
      window.clearTimeout(timeout);
      onFileError();
    };
    task.onmessage = ({ data }: MessageEvent<SlideReply>) => {
      if (data.page !== page) return;
      window.clearTimeout(timeout);
      if ('failure' in data) {
        if (data.failure === 'file') onFileError();
        else setFailed(true);
      } else {
        setFrame(slideFrame(data));
      }
    };
    task.postMessage({ url, size, count, page } satisfies SlideRequest);
    return () => {
      window.clearTimeout(timeout);
      task.onmessage = task.onerror = null;
    };
  }, [url, size, count, page, attempt, onFileError]);

  const current = frame?.page === page && width > 0 ? frame : undefined;
  const scaled = Math.max(1, width - 16) * zoom;
  return <div className="pdf-sheet" ref={sheet} aria-busy={!current && !failed}>
    {failed ? <div className="pdf-notice" role="alert">
      {t('本张幻灯片暂时无法预览，可查看提取文字或下载原件。', 'Couldn’t preview this slide. View the extracted text or download the original.')}
      <button type="button" className="link-btn" onClick={() => setAttempt(n => n + 1)}>{t('重试', 'Retry')}</button>
    </div> : current ? (
      <div className="pdf-surface">
        <div className="pptx-slide" style={{ width: scaled, height: scaled * current.height / current.width }}>
          <iframe title={t(`PPTX 原件第 ${page} 张`, `Original PPTX, slide ${page}`)} sandbox="" referrerPolicy="no-referrer" tabIndex={-1}
            width={current.width} height={current.height} srcDoc={current.srcDoc}
            style={{ transform: 'scale(' + scaled / current.width + ')' }} />
        </div>
      </div>
    ) : <div className="pdf-notice" role="status">{t(`正在显示第 ${page} 张幻灯片…`, `Rendering slide ${page}…`)}</div>}
  </div>;
}
