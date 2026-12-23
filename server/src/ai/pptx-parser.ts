import { posix } from 'node:path';
import { emptySlideText } from '../shared/page-text.js';
import { elements, invalid as invalidParts, parseXml, presentationSlides, relationships, type Xml } from '../shared/pptx-parts.js';
import { crc32, inflateRawSync } from 'node:zlib';
import type { BookSourceMeta } from '../types.js';
import { parseDocument } from './document-parser.js';
import { sourceMetaWithSkeleton } from './source-skeleton.js';
import { cleanPagedText, MAX_SOURCE_CHARS, SourceError } from './source-text.js';
import { PPTX_EXPANDED_BYTES as MAX_BYTES } from '../source-limits.js';

const MAX_XML_BYTES = 8 * 1024 * 1024;
const invalid = () => new SourceError(invalidParts().message,
  'The PPTX file is damaged or missing required content. Export it again and upload the new file.');
const tooLarge = () => new SourceError('PPTX 解压后的内容超过 50 MiB 上限，请压缩媒体或拆分课件后上传。',
  'The uncompressed PPTX exceeds the 50 MiB limit. Compress the media or split the presentation before uploading.');

export function openArchive(buffer: Buffer) {
  if (buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    throw new SourceError('检测到旧版 .ppt 二进制格式，暂不支持直接解析；请在 PowerPoint 或 WPS 中「另存为 .pptx」或导出 PDF 后上传。',
      'This file uses the older .ppt format. Open it in PowerPoint or WPS and save it as .pptx or export it as PDF before uploading.');
  }
  let end = buffer.length - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (buffer.readUInt32LE(end) !== 0x06054b50 || end + 22 + buffer.readUInt16LE(end + 20) !== buffer.length)) end--;
  if (end < min || buffer.readUInt32LE(end + 4) !== 0) throw invalid();
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const start = offset;
  if (offset + buffer.readUInt32LE(end + 12) !== end || buffer.readUInt16LE(end + 8) !== count) throw invalid();
  let total = 0;
  const entries = new Map<string, { offset: number; compressed: number; size: number; method: number; crc: number }>();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || buffer.readUInt32LE(offset) !== 0x02014b50) throw invalid();
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const next = offset + 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    if (next > end || !name || /\\|^\x2f|^[a-z]:|\x00/i.test(name) || name.split('/').includes('..')) throw invalid();
    if (entries.has(name) || (buffer.readUInt16LE(offset + 8) & 1) || ![0, 8].includes(method)) throw invalid();
    total += size;
    if (size > MAX_BYTES || total > MAX_BYTES) throw tooLarge();
    entries.set(name, { offset: buffer.readUInt32LE(offset + 42), compressed, size, method, crc: buffer.readUInt32LE(offset + 16) });
    offset = next;
  }
  if (offset !== end) throw invalid();
  function bytesForPart(name: string) {
    const entry = entries.get(name);
    if (!entry) throw invalid();
    if (entry.size > MAX_XML_BYTES) throw new SourceError('课件中单个 XML 文件超过 8 MiB，请简化复杂页面或拆分课件后上传。',
      'An XML file in this presentation exceeds 8 MiB. Simplify complex slides or split the presentation before uploading.');
    const off = entry.offset;
    if (off + 30 > start || buffer.readUInt32LE(off) !== 0x04034b50 || buffer.readUInt16LE(off + 8) !== entry.method) throw invalid();
    const localNameEnd = off + 30 + buffer.readUInt16LE(off + 26);
    const data = localNameEnd + buffer.readUInt16LE(off + 28);
    if (data + entry.compressed > start || buffer.toString('utf8', off + 30, localNameEnd) !== name) throw invalid();
    const bytes = buffer.subarray(data, data + entry.compressed);
    let decoded: Buffer;
    try {
      decoded = entry.method === 0 ? bytes : inflateRawSync(bytes, { maxOutputLength: Math.max(1, entry.size) });
    } catch { throw invalid(); }
    if (decoded.length !== entry.size || crc32(decoded) !== entry.crc) throw invalid();
    return decoded;
  }
  function read(name: string) { return parseXml(bytesForPart(name).toString('utf8')); }
  return { entries, read, bytesForPart };
}

function baselineText(text: string, baseline: number): string {
  if (!baseline || !text.trim()) return text;
  const glyphs = baseline > 0 ? '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾' : '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎';
  if (/^[\d+−=()\s-]+$/.test(text)) {
    return text.replace(/−/g, '-').replace(/\S/g, c => glyphs['0123456789+-=()'.indexOf(c)]!);
  }
  return (baseline > 0 ? '^{' : '_{') + text + '}';
}

function paragraphText(paragraph: Xml): string {
  function inline(node: Xml): string {
    let text = '', baseline = 0;
    for (const child of elements(node, 'r', 'fld', 'rPr', 't', 'br', 'tab')) {
      if (child.name === 'rPr') baseline = Number(child.attrs.baseline?.replace(/%$/, '') ?? 0);
      else if (child.name === 't') text += baselineText(child.text, baseline);
      else if (child.name === 'br' || child.name === 'tab') text += ' ';
      else text += inline(child);
    }
    return text;
  }
  return inline(paragraph).trim();
}

function slideBody(xml: Xml, isNotes: boolean): string {
  const blocks: string[] = [];
  for (const element of elements(xml, 'sp', 'tbl')) {
    if (element.name === 'tbl') {
      const rows = Array.from(elements(element, 'tr'), row =>
        Array.from(elements(row, 'tc'), cell =>
          Array.from(elements(cell, 'p'), paragraphText).join('<br>').replace(/\|/g, '\\|')));
      if (!rows.length || !rows.some(row => row.some(Boolean))) continue;
      const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
      while (rows[0]!.length < columns) rows[0]!.push('');
      rows.splice(1, 0, Array<string>(columns).fill('---'));
      blocks.push(rows.map(row => '| ' + row.join(' | ') + ' |').join('\n'));
      continue;
    }
    const ph = elements(element, 'ph').next().value?.attrs.type;
    if (ph === 'sldNum' || (isNotes && ['dt', 'hdr', 'ftr', 'sldImg'].includes(ph ?? ''))) continue;
    const paragraphs: string[] = [];
    for (const p of elements(element, 'p')) {
      const t = paragraphText(p);
      if (!t) continue;
      const level = elements(p, 'pPr').next().value?.attrs.lvl;
      paragraphs.push(level !== undefined && /^\d+$/.test(level) ? '  '.repeat(Math.min(8, Number(level))) + '- ' + t : t);
    }
    if (paragraphs.length) blocks.push(!isNotes && ['title', 'ctrTitle', 'subTitle'].includes(ph ?? '')
      ? '## ' + paragraphs.join(' ') : paragraphs.join('\n'));
  }
  return blocks.join('\n\n');
}

export function extractPptxTextWithMeta(buffer: Buffer, title = '') {
  return parseDocument({ format: 'pptx', bytes: buffer, title });
}

export function parsePptx(buffer: Buffer, title: string) {
  try {
    return parseSlides(buffer, title);
  } catch (error) {
    // The shared XML reader also runs in the browser and has no server request context.
    if (error instanceof SourceError || !(error instanceof Error)) throw error;
    if (error.message === invalidParts().message) throw invalid();
    const xmlLimit = '课件单个 XML 文件的内容过于复杂，请简化页面、拆分课件或转为 PDF 后上传。';
    if (error.message === xmlLimit) throw new SourceError(xmlLimit,
      'An XML file in this presentation is too complex. Simplify the slides, split the presentation or export it as PDF before uploading.');
    throw error;
  }
}

function parseSlides(buffer: Buffer, title: string) {
  const archive = openArchive(buffer);
  const slides = presentationSlides(archive.entries, archive.read);
  let hasText = false;
  const notesCache = new Map<string, string>();
  const pages: string[] = [];
  let length = 0;
  for (const [i, path] of slides.entries()) {
    const text = slideBody(archive.read(path), false);
    let notes = '';
    const relPath = posix.join(posix.dirname(path), '_rels', posix.basename(path) + '.rels');
    if (archive.entries.has(relPath)) {
      const rel = [...relationships(archive.read(relPath), path).values()].find(r => r.type.endsWith('/notesSlide'));
      if (rel) {
        if (!notesCache.has(rel.path)) notesCache.set(rel.path, slideBody(archive.read(rel.path), true));
        notes = notesCache.get(rel.path)!;
      }
    }
    const body = [text, notes && '> **讲师备注**\n' + notes.split('\n').map(line => '> ' + line).join('\n')].filter(Boolean).join('\n\n');
    if (body) hasText = true;
    const page = '<!-- page:' + (i + 1) + ' -->\n' + (body || emptySlideText);
    length += page.length;
    if (length > MAX_SOURCE_CHARS) throw new SourceError('课件文字超过单份 200 万字上限，请分成多份课件后上传。',
      'This presentation exceeds the 2 million character limit. Split it into smaller files before uploading.');
    pages.push(page);
  }
  const slideCount = slides.length;
  const content = cleanPagedText(pages.join('\n\n'));
  const meta: BookSourceMeta = { docFormat: 'pptx', pageCount: slideCount, slideCount };
  return { content, slideCount, hasText, meta: sourceMetaWithSkeleton({ title, content, meta }) };
}
