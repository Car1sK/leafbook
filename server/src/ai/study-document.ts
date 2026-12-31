import type { BookSourceMeta } from '../types.js';
import { sourceMetaWithSkeleton } from './source-skeleton.js';
import { MAX_SOURCE_CHARS, SourceError } from './source-text.js';
import { readEpub } from './study-document-epub.js';
import { invalid, plain, studyArchive, tooLarge } from './study-document-parts.js';
import { readDelimited, readWorkbook } from './study-document-sheets.js';
import { readWord } from './study-document-word.js';

export async function parseStudyDocument(
  format: 'docx' | 'epub' | 'xlsx' | 'csv' | 'tsv', bytes: Buffer, title: string,
): Promise<{ content: string; meta: BookSourceMeta }> {
  const lines: string[] = [];
  let length = 0;
  function write(line: string) {
    length += line.length + (lines.length ? 1 : 0);
    if (length > MAX_SOURCE_CHARS) throw tooLarge();
    lines.push(line);
  }
  try {
    if (format === 'csv' || format === 'tsv') readDelimited(format, bytes, write);
    else {
      const archive = studyArchive(bytes);
      if (format === 'docx') readWord(archive, write);
      else if (format === 'epub') readEpub(archive, write);
      else readWorkbook(archive, write);
    }
  } catch (error) {
    // The shared ZIP/XML readers use presentation-specific messages.
    if (error instanceof SourceError) {
      if (/MiB/.test(error.zh)) throw new SourceError(
        '文档解压后超过 50 MiB，或单个正文文件超过 8 MiB，请拆分后上传。',
        'The document exceeds 50 MiB uncompressed or a single text part exceeds 8 MiB. Split it before uploading.',
      );
      if (!/PPTX|\.ppt|课件/.test(error.zh)) throw error;
    }
    throw invalid();
  }
  if (!lines.length) throw new SourceError(
    '文档没有可读取的正文文字或单元格内容，请检查原件后重新导出。',
    'No readable text or cell values were found. Check the original and export it again.',
  );
  const content = lines.join('\n');
  return { content, meta: sourceMetaWithSkeleton({ title: plain(title), content, meta: { docFormat: 'text' } }) };
}
