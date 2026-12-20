import { BASE_CSS, PptxPackage, listSlides, renderPresentation } from '@meshesha/pptxjs';
import { parseXml, presentationSlides } from '../../../server/src/shared/pptx-parts';
import { DOCUMENT_UPLOAD_MB, PPTX_EXPANDED_BYTES } from '../../../server/src/source-limits';

export type SlideRequest = { url: string; size: number; count: number; page: number };
export type SlideReply = { page: number; width: number; height: number; html: string; css: string }
  | { page: number; failure: 'file' | 'slide' };

type SlideNode = NonNullable<ReturnType<PptxPackage['xmlFresh']>>;

// PPTXjs reads character styles on each run but skips paragraph defaults.
// Resolve those defaults on fresh render trees only, keeping the original intact.
function inheritParagraphStyles(node: SlideNode) {
  const defaults = node['a:pPr']?.['a:defRPr'];
  if (defaults && node['a:r']) {
    const runs = Array.isArray(node['a:r']) ? node['a:r'] : [node['a:r']];
    for (const run of runs) {
      if (!run || typeof run !== 'object') continue;
      const own = run['a:rPr'];
      run['a:rPr'] = { ...defaults, ...own, attrs: { ...defaults.attrs, ...own?.attrs } };
    }
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    if (key !== 'attrs' && child && typeof child === 'object') inheritParagraphStyles(child);
  }
}

// A worker is owned by a single open source. Closing it cancels the download,
// releases the inflated package and prevents late pages replacing another deck.
async function openDeck({ url, size, count }: SlideRequest) {
  if (size < 1 || size > DOCUMENT_UPLOAD_MB * 1024 * 1024) throw Error();
  const response = await fetch(url, { mode: 'same-origin', redirect: 'error', cache: 'no-store' });
  if (!response.ok) throw Error();
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== size) throw Error();
  const pkg = PptxPackage.fromBytes(bytes, { maxUncompressedSize: PPTX_EXPANDED_BYTES });
  const order = presentationSlides(pkg.entries(), file => parseXml(pkg.text(file) ?? ''));
  if (order.length !== count) throw Error();
  const byFile = new Map(listSlides(pkg).map(slide => [slide.file, slide.number]));
  const renderPkg: PptxPackage = Object.create(pkg);
  renderPkg.xmlFresh = file => {
    const tree = pkg.xmlFresh(file);
    if (tree && byFile.has(file)) inheritParagraphStyles(tree);
    return tree;
  };
  return { renderPkg, order, byFile };
}

let deck: ReturnType<typeof openDeck> | undefined;
let latest: SlideRequest;
self.onmessage = async ({ data }: MessageEvent<SlideRequest>) => {
  latest = data;
  const { page } = data;
  let failure: 'file' | 'slide' = 'file';
  let reply: SlideReply;
  try {
    const { renderPkg, order, byFile } = await (deck ??= openDeck(data));
    if (data !== latest) return;
    failure = 'slide';
    // Keep hidden slides in the same sequence used for citations and notes.
    const file = order[page - 1];
    const number = file && byFile.get(file);
    if (!number) throw Error();
    const { slides, width, height, css } = renderPresentation(renderPkg, {
      slides: [number], skipHiddenSlides: false, mediaProcess: false, externalMedia: false,
    });
    const slide = slides[0];
    if (!slide || slide.error || slide.file !== file || !slide.html ||
        !Number.isFinite(width + height) || width <= 0 || height <= 0) throw Error();
    reply = { page, width, height, html: slide.html, css: BASE_CSS + '\n' + css };
  } catch {
    reply = { page, failure };
  }
  if (data === latest) self.postMessage(reply);
};
