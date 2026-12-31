// Run with the target's Node binary. Only use dependencies from that app.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { smallPdf } from '../server/test/pdf-fixture.ts';

const dist = resolve(process.argv[2] ?? 'server/dist');
const require = createRequire(join(dist, 'index.js'));
const { PDFiumLibrary } = require('@hyzyla/pdfium');
const { rapidRead } = await import(pathToFileURL(join(dist,'ai/rapid-reader.js')));
const { uprightImage } = await import(pathToFileURL(join(dist,'ai/scan-image.js')));
const library = await PDFiumLibrary.init();
const doc = await library.loadDocument(smallPdf(
  'BT /F1 23 Tf 50 660 Td (Question 17) Tj 0 -45 Td (Compare ocean currents.) Tj 0 -48 Td (Find the salinity of water.) Tj ET'));
const page = doc.getPage(0);
try {
  const png = uprightImage(await page.render({scale:2, colorSpace:'Gray'}));
  assert.match(await rapidRead(png), /Question\s*17[\s\S]*salinity/i);
  process.stdout.write(png);
} finally {
  page.close();
  doc.destroy();
  library.destroy();
}
