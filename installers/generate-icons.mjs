// Regenerate with the same offline Chromium used by the UI checks.
import { chromium } from 'playwright-core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BookMarked } from 'lucide-react';
import { mkdirSync, writeFileSync } from 'node:fs';

const icon = renderToStaticMarkup(createElement(BookMarked, {
  x: 49, y: 48, width: 158, height: 160, color: '#fffaf0', strokeWidth: 1.65,
}));
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="1024" height="1024">' +
  '<rect width="256" height="256" rx="56" fill="#1d5f63"/>' + icon + '</svg>';
const browser = await chromium.launch({ headless: true, executablePath: process.env.STUDY_BOOK_BROWSER_EXECUTABLE });
const sizes = [16, 32, 48, 64, 128, 256, 512, 1024];
const images = new Map();
try {
  const page = await browser.newPage({ offline: true });
  await page.setContent('<body style="margin:0">' + svg + '</body>');
  for (const size of sizes) {
    await page.setViewportSize({width:size,height:size});
    await page.locator('svg').first().evaluate((node,s) => {
      node.setAttribute('width',s);
      node.setAttribute('height',s);
    },String(size));
    images.set(size, await page.screenshot({ omitBackground: true }));
  }
} finally {
  await browser.close();
}
const out = new URL('art/', import.meta.url);
mkdirSync(out, {recursive:true});
writeFileSync(new URL('leafbook.png', out), images.get(512));

const entries = sizes.filter(n => n <= 256);
const table = Buffer.alloc(6 + entries.length * 16);
table.writeUInt16LE(1, 2);
table.writeUInt16LE(entries.length, 4);
let offset = table.length;
for (const [i,n] of entries.entries()) {
  const pos = 6 + i * 16;
  table[pos] = table[pos+1] = n % 256;
  table.writeUInt16LE(1, pos+4);
  table.writeUInt16LE(32, pos+6);
  table.writeUInt32LE(images.get(n).length, pos+8);
  table.writeUInt32LE(offset, pos+12);
  offset += images.get(n).length;
}
writeFileSync(new URL('LeafBook.ico', out), Buffer.concat([table, ...entries.map(n => images.get(n))]));

function icns(code, data) {
  const header = Buffer.alloc(8);
  header.write(code);
  header.writeUInt32BE(8 + data.length, 4);
  return Buffer.concat([header, data]);
}
const formats = {icp4:16,icp5:32,icp6:64,ic07:128,ic08:256,ic09:512,ic10:1024,ic11:32,ic12:64,ic13:256,ic14:512};
writeFileSync(new URL('LeafBook.icns', out), icns('icns', Buffer.concat(
  Object.entries(formats).map(([code,size]) => icns(code, images.get(size))),
)));
