import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { createWorker, OEM } from 'tesseract.js';

export async function createLocalOcr() {
  const langPath = import.meta.url.endsWith('.ts')
    ? join(import.meta.dirname, '..', '..', 'dist', 'ocr')
    : join(import.meta.dirname, '..', 'ocr');
  const languages = ['eng', 'chi_sim'];
  // A missing language file can leave Tesseract's initialization pending.
  await Promise.all(languages.map(lang => access(join(langPath, lang + '.traineddata.gz'))));
  return createWorker(languages.join('+'), OEM.LSTM_ONLY, {
    langPath,
    cacheMethod: 'none',
    gzip: true,
    errorHandler: () => {}, // Recognition errors are handled by the caller's rejected promise.
  });
}
