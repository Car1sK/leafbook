import { encode } from 'fast-png';
import type { PDFiumPage } from '@hyzyla/pdfium';
import { elements, type Xml } from '../shared/pptx-parts.js';
import type { ImageRegion } from './figure-layout.js';

function frame(node: Xml) {
  const transform = elements(node, 'xfrm').next().value;
  if (!transform || Number(transform.attrs.rot ?? 0) !== 0) return;
  const offset = elements(transform, 'off').next().value?.attrs;
  const size = elements(transform, 'ext').next().value?.attrs;
  const x = Number(offset?.x),
    y = Number(offset?.y),
    w = Number(size?.cx),
    h = Number(size?.cy);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return;
  return { x, y, right: x + w, bottom: y + h };
}

// An unused placeholder has no visible prompt in slide show mode. Do not
// disregard it if its layout or master could still paint a cover.
function emptyPlaceholder(node: Xml, parents?: () => [Xml, Xml] | undefined) {
  if (!parents || node.name !== 'sp' || node.children.some(c => !['nvSpPr', 'spPr', 'txBody'].includes(c.name)))
    return false;
  const ph = elements(node, 'ph').next().value;
  if (!ph || !['title', 'body', 'obj'].includes(ph.attrs.type ?? 'obj')) return false;
  if (node.children.find(c => c.name === 'spPr')?.children.length) return false;
  if (elements(node, 't', 'r', 'fld', 'blip', 'buChar', 'buAutoNum', 'AlternateContent').next().value) return false;
  const templates = parents();
  if (!templates) return false;
  const idx = ph.attrs.idx ?? '0';
  const title = ph.attrs.type === 'title';
  return templates.every(root => {
    const matches = [...elements(root, 'sp')].filter(shape => {
      const slot = elements(shape, 'ph').next().value;
      return slot && (slot.attrs.idx ?? '0') === idx &&
        (title ? slot.attrs.type === 'title' : ['obj', 'body'].includes(slot.attrs.type ?? 'obj'));
    });
    if (matches.length !== 1 || elements(matches[0]!, 'style').next().value) return false;
    const props = matches[0]!.children.find(c => c.name === 'spPr');
    return !!props && props.children.every(c => ['xfrm', 'prstGeom', 'noFill'].includes(c.name));
  });
}

function hasUnknownFill(node: Xml) {
  return [...elements(node, 'tile', 'fillRect')].some(c =>
    c.name === 'tile' || Object.values(c.attrs).some(v => v !== '0'));
}

// Only unambiguously visible top-level figures are eligible.
// A hidden group, partial overlap, mask, unknown geometry or later cover
// must not expose the underlying image as searchable text.
export function visibleFigures(slide: Xml, size: { cx?: string; cy?: string }, parents?: () => [Xml, Xml] | undefined) {
  if (slide.attrs.show === '0' || slide.attrs.show === 'false') return [];
  const tree: Xml | undefined = elements(slide, 'spTree').next().value;
  const width = Number(size.cx),
    height = Number(size.cy);
  if (!tree || !width || !height) return [];
  const nodes = tree.children.filter(n => !['nvGrpSpPr', 'grpSpPr', 'extLst'].includes(n.name) && !emptyPlaceholder(n, parents));
  const boxes = nodes.map(frame);
  return nodes.filter((node, i) => {
    if (!['pic', 'graphicFrame'].includes(node.name) || hasUnknownFill(node)) return false;
    const box = boxes[i];
    if (!box || box.x < 0 || box.y < 0 || box.right > width + 1 || box.bottom > height + 1) return false;
    if (
      elements(
        node,
        'custGeom',
        'alphaModFix',
        'alphaMod',
        'alphaBiLevel',
        'alphaRepl',
        'alphaInv',
        'alphaOff',
      ).next().value
    )
      return false;
    const geometry = elements(node, 'prstGeom').next().value;
    if (geometry && geometry.attrs.prst !== 'rect') return false;
    for (let j = i + 1; j < boxes.length; j++) {
      const later = boxes[j];
      if (
        !later ||
        !(later.right <= box.x || later.x >= box.right || later.bottom <= box.y || later.y >= box.bottom)
      )
        return false;
    }
    return true;
  });
}

// DrawingML srcRect uses thousandths of one percent. Include only pixels
// wholly inside a single rectangular crop, never the hidden sides.
export function croppedRegion(node: Xml, size: { width: number; height: number }): ImageRegion | undefined {
  const fill = node.children.find(c => c.name === 'blipFill');
  if (node.name !== 'pic' || !fill || fill.children.map(c => c.name).join() !== 'blip,srcRect,stretch') return;
  if ([...elements(node, 'blip')].length !== 1 || [...elements(node, 'srcRect')].length !== 1) return;
  const crop = fill.children[1]!.attrs;
  if (Object.entries(crop).some(([k, v]) => !['l', 'r', 't', 'b'].includes(k) || !/^-?\d{1,5}$/.test(v))) return;
  if (hasUnknownFill(fill) || fill.children[2]!.children.some(c => c.name !== 'fillRect')) return;
  // A negative edge adds space outside the bitmap, independently of the opposite edge.
  const inset = (side: string, span: number) => Math.max(0, Math.ceil((Number(crop[side] ?? 0) * span) / 100000));
  const left = inset('l', size.width), top = inset('t', size.height);
  const width = size.width - left - inset('r', size.width);
  const height = size.height - top - inset('b', size.height);
  if (width >= 150 && height >= 48) return { left, top, width, height };
}

// Only the composed page includes clipping, covers, annotations and form fields.
// Never recover the underlying image objects or invisible text for OCR.
export function renderVisiblePage(page: PDFiumPage, maxScale = 5) {
  const { originalWidth: w, originalHeight: h } = page.getOriginalSize();
  const scale = Math.min(maxScale, 4000 / Math.max(w, h), Math.sqrt(11_000_000 / (w * h)));
  if (!(scale > 0 && Math.floor(Math.min(w, h)) * scale >= 1)) throw Error('Invalid PDF page size');
  return page.render({ render: 'bitmap', scale, colorSpace: 'Gray', renderFormFields: true });
}

// White gutters between a slide title, graph and table give the OCR engine
// separate layouts. These pixels always come from the final rendered page.
export function visibleBands(data: Uint8Array, width: number, height: number) {
  const blocks: Array<[number, number]> = [];
  let start = -1,
    last = -1;
  for (let y = 0; y < height; y++) {
    let ink = 0;
    for (let x = 0; x < width; x++) if (data[y * width + x]! < 230 && ++ink >= 4) break;
    if (ink < 4) continue;
    if (last >= 0 && y - last > Math.max(60, height / 15)) {
      blocks.push([start, last + 1]);
      start = -1;
    }
    if (start < 0) start = y;
    last = y;
  }
  if (start >= 0) blocks.push([start, last + 1]);
  const images: Buffer[] = [];
  for (const [top, bottom] of blocks) {
    if (bottom - top < Math.max(24, height / 16)) continue;
    const begin = Math.max(0, top - 20),
      end = Math.min(height, bottom + 20);
    const h = end - begin;
    let pixels = data.subarray(begin * width, end * width);
    let w = width,
      rows = h;
    if (h * width > 6_000_000) {
      w = Math.floor(width / 2);
      rows = Math.floor(h / 2);
      const small = new Uint8Array(w * rows);
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < w; x++) {
          const pos = 2 * (y * width + x);
          small[y * w + x] =
            (pixels[pos]! + pixels[pos + 1]! + pixels[pos + width]! + pixels[pos + width + 1]!) / 4;
        }
      pixels = small;
    }
    images.push(Buffer.from(encode({ width: w, height: rows, data: pixels, channels: 1 })));
  }
  return images;
}
