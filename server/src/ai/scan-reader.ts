import { PDFiumLibrary, type PDFiumDocument } from '@hyzyla/pdfium';
import { PSM, type Worker } from 'tesseract.js';
import { fitsScanImage, imageFrame, uprightImage } from './scan-image.js';
import { createLocalOcr } from './scan-ocr.js';
import { rapidRead } from './rapid-reader.js';
import { renderVisiblePage } from './visible-figures.js';

async function pdfFrame(doc: PDFiumDocument, page: number) {
  const sheet = doc.getPage(page - 1);
  try {
    return await renderVisiblePage(sheet, 3.5);
  } finally {
    sheet.close();
  }
}

async function scanText(reader: Worker, bytes: Buffer | undefined) {
  if (!bytes) return '';
  // Read a whole block in line order. Figure-specific row grouping,
  // confidence filters and caption limits can all lose part of a question.
  let { data } = await reader.recognize(bytes, { rotateAuto: true });
  // The bundled LSTM models have no orientation detector. A sideways or
  // upside-down photograph may still be inverted after straightening.
  if (data.confidence < 55 && !/^\s*(?:\d+[.、)）]|第\s*\d+\s*题)/m.test(data.text)) {
    const flipped = await reader.recognize(bytes, { rotateRadians: Math.PI + (data.rotateRadians ?? 0) });
    if (flipped.data.confidence > data.confidence) data = flipped.data;
  }
  return data.text;
}

function clean(text: string) {
  return text
    .replace(/<!--|【\[|\[S\d+[:\]]/gi, ' ')
    .replace(/\p{Cs}/gu, '')
    .replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '')
    .trim();
}

export async function readScanPages(
  input: { bytes: Uint8Array; format: 'pdf' | 'png' | 'jpeg'; pages?: number[] },
  onPage: (page: number, text: string) => Promise<void> | void,
): Promise<void> {
  const selected = input.pages && new Set(input.pages);
  if (selected?.size === 0) return;
  let library: PDFiumLibrary | undefined, doc: PDFiumDocument | undefined, reader: Worker | undefined;
  try {
    let photo: Buffer | undefined;
    if (input.format === 'pdf') {
      library = await PDFiumLibrary.init();
      doc = await library.loadDocument(input.bytes);
    } else {
      if (selected && !selected.has(1)) return;
      photo = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength);
      if (!fitsScanImage(photo, input.format)) return onPage(1, '');
    }
    const fallback = async () => {
      if (!reader) {
        reader = await createLocalOcr();
        await reader.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, user_defined_dpi: '250' });
      }
      return reader;
    };
    const count = doc?.getPageCount() ?? 1;
    for (let page = 1; page <= count; page++) {
      if (selected && !selected.has(page)) continue;
      const frame = await (doc ? pdfFrame(doc, page) : imageFrame(await fallback(), photo!)).catch(() => undefined);
      const png = frame && uprightImage(frame, photo);
      const recognized = png && await rapidRead(png).catch(() => undefined);
      const text = png ? clean(recognized || await scanText(await fallback(), png)) : '';
      // Consumer errors (including cancellation) must not trigger a second callback.
      await onPage(page, text);
    }
  } finally {
    doc?.destroy();
    library?.destroy();
    await reader?.terminate();
  }
}
