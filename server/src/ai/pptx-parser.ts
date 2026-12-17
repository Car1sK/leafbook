import { posix } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import type { BookSourceMeta } from '../types.js';
import { parseDocument } from './document-parser.js';
import { sourceMetaWithSkeleton } from './source-skeleton.js';
import { cleanPagedText, MAX_SOURCE_CHARS } from './source-text.js';

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_XML_BYTES = 8 * 1024 * 1024;
const MAX_XML_ELEMENTS = 200_000;
const MAX_XML_DEPTH = 128;
const invalid = () => new Error('PPTX 文件损坏或缺少必要的课件内容，请重新导出后上传。');
const tooLarge = () => new Error('PPTX 解压后的内容超过 50 MiB 上限，请压缩媒体或拆分课件后上传。');

function openArchive(buffer: Buffer) {
  if (buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    throw new Error('检测到旧版 .ppt 二进制格式，暂不支持直接解析；请在 PowerPoint 或 WPS 中「另存为 .pptx」或导出 PDF 后上传。');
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
  function read(name: string) {
    const entry = entries.get(name);
    if (!entry) throw invalid();
    if (entry.size > MAX_XML_BYTES) throw new Error('课件中单个 XML 文件超过 8 MiB，请简化复杂页面或拆分课件后上传。');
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
    return parseXml(decoded.toString('utf8'));
  }
  return { entries, read };
}

function decodeXml(text: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (_, entity: string) => {
    if (entity in named) return named[entity]!;
    const cp = entity.startsWith('#x') ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
  });
}
type Xml = { name: string; attrs: Record<string, string>; children: Xml[]; text: string };

function element(name: string): Xml {
  return { name, attrs: Object.create(null), children: [], text: '' };
}

// Read each part once. Sticky matches never rescan a malformed suffix for
// another closing tag. DTDs and external entities are not part of OOXML.
function parseXml(xml: string): Xml {
  const root = element('');
  const stack = [{ qualified: '', node: root }];
  const startTag = /<([\w.:-]+)/y;
  const endTag = /<\/([\w.:-]+)\s*>/y;
  const attribute = /\s+([\w.:-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
  const finish = /\s*(\/?)>/y;
  let count = 0;
  for (let pos = 0; pos < xml.length;) {
    const { node, qualified } = stack.at(-1)!;
    if (xml[pos] !== '<') {
      const next = xml.indexOf('<', pos);
      const stop = next === -1 ? xml.length : next;
      if (node.name === 't') node.text += decodeXml(xml.slice(pos, stop));
      else if (node === root && xml.slice(pos, stop).trim()) throw invalid();
      pos = stop;
      continue;
    }
    if (xml.startsWith('<!', pos) || xml.startsWith('<?', pos)) {
      const cdata = xml.startsWith('<![CDATA[', pos);
      const delimiter = cdata ? ']]>' : xml.startsWith('<!--', pos) ? '-->' : xml.startsWith('<?', pos) ? '?>' : '';
      if (!delimiter) throw invalid();
      const next = xml.indexOf(delimiter, pos + (cdata ? 9 : delimiter === '-->' ? 4 : 2));
      if (next < 0) throw invalid();
      if (cdata && node.name === 't') node.text += xml.slice(pos + 9, next);
      pos = next + delimiter.length;
      continue;
    }
    if (xml.startsWith('</', pos)) {
      endTag.lastIndex = pos;
      const close = endTag.exec(xml);
      if (!close || close[1] !== qualified) throw invalid();
      stack.pop();
      pos = endTag.lastIndex;
      continue;
    }
    if (++count > MAX_XML_ELEMENTS || stack.length > MAX_XML_DEPTH) {
      throw new Error('课件单个 XML 文件的内容过于复杂，请简化页面、拆分课件或转为 PDF 后上传。');
    }
    startTag.lastIndex = pos;
    const name = startTag.exec(xml)?.[1];
    if (!name) throw invalid();
    const child = element(name.slice(name.lastIndexOf(':') + 1));
    pos = startTag.lastIndex;
    while (true) {
      attribute.lastIndex = pos;
      const match = attribute.exec(xml);
      if (!match) break;
      child.attrs[match[1]!] = decodeXml(match[2] ?? match[3]!);
      pos = attribute.lastIndex;
    }
    finish.lastIndex = pos;
    const end = finish.exec(xml);
    if (!end) throw invalid();
    node.children.push(child);
    if (!end[1]) stack.push({ node: child, qualified: name });
    pos = finish.lastIndex;
  }
  if (stack.length !== 1 || root.children.length !== 1) throw invalid();
  return root.children[0]!;
}

function* elements(node: Xml, ...names: string[]): Generator<Xml> {
  for (const child of node.children) {
    if (names.includes(child.name)) yield child;
    else if (child.children.length) yield* elements(child, ...names);
  }
}

function relationships(xml: Xml, owner: string) {
  const rels = new Map<string, { path: string; type: string }>();
  for (const { attrs } of elements(xml, 'Relationship')) {
    const { Id: id, Target: target, Type: type, TargetMode } = attrs;
    if (!id || !target || !type || TargetMode === 'External') continue;
    const path = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(owner), target));
    if (path.startsWith('../') || path.includes('\\')) throw invalid();
    rels.set(id, { path, type });
  }
  return rels;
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
  const archive = openArchive(buffer);
  const owner = 'ppt/presentation.xml';
  const presentation = archive.read(owner);
  const relFile = 'ppt/_rels/presentation.xml.rels';
  let slides: string[];
  if (archive.entries.has(relFile)) {
    const rels = relationships(archive.read(relFile), owner);
    const ns = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const prefix = Object.keys(presentation.attrs).find(key => key.startsWith('xmlns:') && presentation.attrs[key] === ns);
    const relIdKey = prefix ? prefix.slice(6) + ':id' : 'r:id';
    const list = elements(presentation, 'sldIdLst').next().value;
    if (!list) throw invalid();
    slides = Array.from(elements(list, 'sldId'), ({ attrs }) => {
      const relId = attrs[relIdKey] ?? attrs['r:id'] ?? '';
      const slide = rels.get(relId);
      if (!slide?.type.endsWith('/slide')) throw invalid();
      return slide.path;
    });
  } else {
    slides = [...archive.entries.keys()].filter(s => /^ppt\/slides\/slide\d+\.xml$/.test(s))
      .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  }
  if (!slides.length || new Set(slides).size !== slides.length) throw invalid();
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
    const page = '<!-- page:' + (i + 1) + ' -->\n' + (body || '（本页主要为图片或公式截图，未提取到可选中文字）');
    length += page.length;
    if (length > MAX_SOURCE_CHARS) throw new Error('课件文字超过单份 200 万字上限，请分成多份课件后上传。');
    pages.push(page);
  }
  const slideCount = slides.length;
  const content = cleanPagedText(pages.join('\n\n'));
  const meta: BookSourceMeta = { docFormat: 'pptx', pageCount: slideCount, slideCount };
  return { content, slideCount, meta: sourceMetaWithSkeleton({ title, content, meta }) };
}
