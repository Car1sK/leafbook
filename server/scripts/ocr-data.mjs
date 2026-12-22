import { createRequire } from 'node:module';
import { mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
const resolve = createRequire(import.meta.url).resolve;
const target = join(import.meta.dirname, '..', 'dist', 'ocr');
mkdirSync(target, { recursive: true });
copyFileSync(join(dirname(resolve('tesseract.js-core')), 'LICENSE'), join(target, 'LICENSE'));
for (const lang of ['eng', 'chi_sim']) {
  const file = lang + '.traineddata.gz';
  copyFileSync(join(dirname(resolve('@tesseract.js-data/' + lang)), '4.0.0_best_int', file), join(target, file));
}
