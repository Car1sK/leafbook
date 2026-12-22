import { parentPort } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import { croppedRegion, visibleFigures, visibleBands } from './visible-figures.js';
import { createWorker, OEM, PSM, type Worker as Ocr } from 'tesseract.js';
import { elements, presentationSlides, relationships, type Xml } from '../shared/pptx-parts.js';
import { openArchive } from './pptx-parser.js';
import { positionedText, rasterSize } from './figure-layout.js';
import type { PageFigure } from '../types.js';
import type { FigureFile } from '../storage/source-figures.js';
import { DOCUMENT_UPLOAD_MB } from '../source-limits.js';

let reader: Ocr | undefined;
const cache = new Map<string, string>();
async function recognize(bytes: Buffer, cropped?: Xml) {
  const size = rasterSize(bytes);
  if (!size) return '';
  const rectangle = cropped && croppedRegion(cropped, size);
  if (cropped && !rectangle) return '';
  const key = createHash('sha256').update(bytes).digest('hex') + (rectangle ? JSON.stringify(rectangle) : '');
  if (cache.has(key)) return cache.get(key)!;
  reader ??= await createWorker('eng+chi_sim', OEM.LSTM_ONLY, {
    langPath: import.meta.url.endsWith('.ts')
      ? join(import.meta.dirname, '..', '..', 'dist', 'ocr')
      : join(import.meta.dirname, '..', 'ocr'),
    cacheMethod: 'none',
    gzip: true,
    errorHandler: () => {},
  });
  async function decode(mode: PSM) {
    await reader!.setParameters({
      tessedit_pageseg_mode: mode,
      preserve_interword_spaces: '1',
      user_defined_dpi: '200',
    });
    const result = await reader!.recognize(bytes, rectangle ? { rectangle } : {}, { text: true, tsv: true });
    return positionedText(result.data.tsv ?? '', rectangle);
  }
  const rows = await decode(PSM.SINGLE_BLOCK);
  const spatial = rows.table ? rows : await decode(PSM.SPARSE_TEXT);
  const text = (spatial.text.length >= rows.text.length * 0.6 ? spatial.text : rows.text).slice(0, 2600);
  if (cache.size >= 96) cache.delete(cache.keys().next().value!);
  cache.set(key, text);
  return text;
}

function chartText(xml: Xml) {
  const lines: string[] = [];
  for (const series of elements(xml, 'ser')) {
    const values = (root: Xml) => Array.from(elements(root, 'v', 't'), n => n.text.trim()).filter(Boolean);
    const name = elements(series, 'tx').next().value;
    const x = elements(series, 'cat', 'xVal').next().value;
    const y = elements(series, 'val', 'yVal').next().value;
    if (name) lines.push(values(name).join(' '));
    const points = (root: Xml) => new Map([...elements(root, 'pt')].map(p => [p.attrs.idx, values(p).join(' ')]));
    const labels = x ? points(x) : new Map();
    if (y) for (const [k, v] of points(y)) if (v) lines.push((labels.get(k) ?? '') + ' | ' + v);
  }
  return lines.join('\n');
}

async function* pptxFigures(bytes: Buffer) {
  const archive = openArchive(bytes);
  const slides = presentationSlides(archive.entries, archive.read);
  const size = elements(archive.read('ppt/presentation.xml'), 'sldSz').next().value?.attrs ?? {};
  for (const [i, slide] of slides.entries()) {
    const parts: string[] = [];
    const relsPath = posix.join(posix.dirname(slide), '_rels', posix.basename(slide) + '.rels');
    if (archive.entries.has(relsPath)) {
      const rels = relationships(archive.read(relsPath), slide);
      const seen = new Set<string>();
      let templates: [Xml, Xml] | null | undefined;
      const parents = (): [Xml, Xml] | undefined => {
        if (templates !== undefined) return templates ?? undefined;
        templates = null;
        try {
          const layout = [...rels.values()].find(r => r.type.endsWith('/slideLayout'))?.path;
          if (!layout) return;
          const links = posix.join(posix.dirname(layout), '_rels', posix.basename(layout) + '.rels');
          const master = [...relationships(archive.read(links), layout).values()].find(r => r.type.endsWith('/slideMaster'))?.path;
          if (master) return (templates = [archive.read(layout), archive.read(master)]);
        } catch {
          // Unknown placeholder styling must continue to block the picture.
          return;
        }
      };
      for (const node of visibleFigures(archive.read(slide), size, parents)) {
        const crops = [...elements(node, 'srcRect')];
        if (crops.length > 1) continue;
        const crop = crops[0] && Object.values(crops[0].attrs).some(v => v !== '0') ? crops[0] : undefined;
        const prop = elements(node, 'cNvPr').next().value;
        if (prop?.attrs.hidden === '1' || prop?.attrs.hidden === 'true') continue;
        for (const item of elements(node, 'blip', 'chart', 'relIds')) {
          const id = Object.entries(item.attrs).find(([k]) =>
            k.endsWith(item.name === 'chart' ? ':id' : item.name === 'blip' ? ':embed' : ':dm'),
          )?.[1];
          const rel = id && rels.get(id);
          if (!rel || !archive.entries.has(rel.path)) continue;
          if (crop && (item.name !== 'blip' || !rel.type.endsWith('/image'))) continue;
          const key = crop ? JSON.stringify([rel.path, crop.attrs]) : rel.path;
          if (seen.has(key)) continue;
          seen.add(key);
          try {
            if (rel.type.endsWith('/chart')) parts.push(chartText(archive.read(rel.path)));
            else if (rel.type.endsWith('/diagramData'))
              parts.push([...elements(archive.read(rel.path), 't')].map(t => t.text).join(' '));
            else if (rel.type.endsWith('/image') && /\.(png|jpe?g)$/i.test(rel.path))
              parts.push(await recognize(archive.bytesForPart(rel.path), crop ? node : undefined));
          } catch {
            /* a damaged picture need not hide other figures */
          }
          if (seen.size >= 16) break;
        }
        if (seen.size >= 16) break;
      }
    }
    yield { page: i + 1, parts };
  }
}

async function* pdfFigures(bytes: Buffer) {
  const library = await PDFiumLibrary.init();
  try {
    const doc = await library.loadDocument(bytes);
    try {
      for (let i = 0; i < doc.getPageCount(); i++) {
        const page = doc.getPage(i);
        const parts: string[] = [];
        try {
          const { originalWidth: w, originalHeight: h } = page.getOriginalSize();
          const scale = Math.min(5, 4000 / Math.max(w, h), Math.sqrt(11000000 / (w * h)));
          // Render the visible page after clipping/overlays, never recover
          // embedded image bytes from underneath an annotation or cover.
          let image = false,
            form = false;
          if (page.getObjectCount() < 20000)
            for (const object of page.objects()) {
              if (object.type === 'image') {
                image = true;
                break;
              }
              if (object.type === 'form') form = true;
            }
          // A running header, watermark or pagination can be a Form XObject
          // on every page of a long text book. Retain form-only pages where
          // little selectable text exists, but do not OCR the entire book twice.
          if (w > 0 && h > 0 && Number.isFinite(scale) && (image || (form && page.getText().trim().length < 160))) {
            const frame = await page.render({
              render: 'bitmap',
              scale,
              colorSpace: 'Gray',
              renderFormFields: true,
            });
            for (const band of visibleBands(frame.data, frame.width, frame.height))
              parts.push(await recognize(band));
          }
        } catch {
          /* a faulty page must not obscure the rest of the file */
        } finally {
          page.close();
        }
        yield { page: i + 1, parts };
      }
    } finally {
      doc.destroy();
    }
  } finally {
    library.destroy();
  }
}

async function extract(file: FigureFile) {
  if (file.size > DOCUMENT_UPLOAD_MB * 1024 * 1024) throw Error();
  const bytes = await readFile(file.path);
  if (bytes.length !== file.size || createHash('sha256').update(bytes).digest('hex') !== file.digest) throw Error();
  const results: PageFigure[] = [];
  const pages = file.format === 'pptx' ? pptxFigures(bytes) : pdfFigures(bytes);
  let chars = 0;
  for await (const { page, parts } of pages) {
    const text = [...new Set(parts.filter(Boolean))]
      .join('\n')
      .replace(/<!--|【\[|\[S\d+[:\]]/gi, ' ')
      .replace(/\p{Cs}/gu, '')
      .slice(0, 4200);
    if (text.trim()) {
      results.push({ page, text });
      chars += text.length;
    }
    if (chars >= 2_000_000) break;
    parentPort!.postMessage({ progress: page });
  }
  return results;
}
parentPort!.on('message', async (file: FigureFile) => {
  try {
    parentPort!.postMessage({ figures: await extract(file) });
  } catch {
    parentPort!.postMessage({ error: true });
  }
});
