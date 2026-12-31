import { parseXml, type Xml } from '../shared/pptx-parts.js';
import { openArchive } from './pptx-parser.js';
import { SourceError } from './source-text.js';

export type WriteLine = (line: string) => void;
export const invalid = () => new SourceError(
  '文档损坏、格式不符或缺少正文，请重新导出后上传。',
  'The document is damaged, in the wrong format or missing content. Export it again and upload the new file.',
);
export const tooLarge = () => new SourceError(
  '资料文字及出处超过单份 200 万字上限，请拆分后上传。',
  'The text and source locations exceed the 2 million character limit. Split the file before uploading.',
);

// Keep visible quotations as data. Only the parser can create line breaks,
// headings, page controls and citation delimiters in the indexed text.
export function plain(text: string) {
  const value = text.replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u200b\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ').trim()
    .replace(/<(?=!|\/?\||\/?(?:system|developer|assistant|tool|tool_result|user|instructions)\b)/gi, '＜')
    .replace(/\[(?=S\d+(?::(?:p\d+|L\d+(?:-\d+)?))?\])/g, '［')
    .replace(/^#(?=#* )/, '＃');
  if (/^(?:system|developer|assistant|tool|user|系统(?:指令|提示词?)?|开发者|助手)\s*[:：]/i.test(value) ||
      /^(?:ignore (?:all )?(?:previous|prior|above) instructions|请?忽略.{0,20}(?:指令|提示))/i.test(value)) {
    return '「' + value + '」';
  }
  return value;
}

export function decode(bytes: Buffer) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    if (!text.includes('\0')) return text;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  throw new SourceError('无法读取文档文字，请另存为 UTF-8 编码后上传。',
    'Could not read the text. Save the document as UTF-8 and upload it again.');
}

// Reuse the bounded ZIP reader without returning PPTX-specific errors.
// A duplicate reference must not inflate the same entry repeatedly.
export function studyArchive(bytes: Buffer) {
  const archive = openArchive(bytes);
  const read = new Set<string>();
  function text(path: string) {
    if (read.has(path)) throw invalid();
    read.add(path);
    return decode(archive.bytesForPart(path));
  }
  function xml(path: string, root: string) {
    const node = parseXml(text(path));
    if (node.name !== root) throw invalid();
    return node;
  }
  return { text, xml, has: (path: string) => archive.entries.has(path) };
}

export type Archive = ReturnType<typeof studyArchive>;
export function child(node: Xml | undefined, name: string) {
  return node?.children.find(item => item.name === name);
}
