const MAX_XML_ELEMENTS = 200_000;
const MAX_XML_DEPTH = 128;
export const invalid = () => new Error('PPTX 文件损坏或缺少必要的课件内容，请重新导出后上传。');

function decodeXml(text: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (_, entity: string) => {
    if (entity in named) return named[entity]!;
    const cp = entity.startsWith('#x') ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
  });
}
export type Xml = { name: string; attrs: Record<string, string>; children: Xml[]; text: string };

function element(name: string): Xml {
  return { name, attrs: Object.create(null), children: [], text: '' };
}

// Read each part once. Sticky matches never rescan a malformed suffix for
// another closing tag. DTDs and external entities are not part of OOXML.
export function parseXml(xml: string): Xml {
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

export function* elements(node: Xml, ...names: string[]): Generator<Xml> {
  for (const child of node.children) {
    if (names.includes(child.name)) yield child;
    else if (child.children.length) yield* elements(child, ...names);
  }
}

export function relationships(xml: Xml, owner: string) {
  const rels = new Map<string, { path: string; type: string }>();
  for (const { attrs } of elements(xml, 'Relationship')) {
    const { Id: id, Target: target, Type: type, TargetMode } = attrs;
    if (!id || !target || !type || TargetMode === 'External') continue;
    const segments = target.startsWith('/') ? [] : owner.split('/').slice(0, -1);
    if (target.includes('\\')) throw invalid();
    for (const part of target.split('/')) {
      if (part === '..') {
        if (!segments.length) throw invalid();
        segments.pop();
      } else if (part && part !== '.') segments.push(part);
    }
    rels.set(id, { path: segments.join('/'), type });
  }
  return rels;
}

// Text extraction and the sidebar must address the same slide, even for renamed
// namespace prefixes, non-consecutive file numbers and hidden slides.
export function presentationSlides(parts: Pick<ReadonlyMap<string, unknown>, 'keys' | 'has'>, read: (file: string) => Xml) {
  const owner = 'ppt/presentation.xml';
  const presentation = read(owner);
  const relFile = 'ppt/_rels/presentation.xml.rels';
  let slides: string[];
  if (parts.has(relFile)) {
    const rels = relationships(read(relFile), owner);
    const ns = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const strict = 'http://purl.oclc.org/ooxml/officeDocument/relationships';
    const prefix = Object.keys(presentation.attrs).find(key => key.startsWith('xmlns:') &&
      (presentation.attrs[key] === ns || presentation.attrs[key] === strict));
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
    slides = [...parts.keys()].filter(s => /^ppt\/slides\/slide\d+\.xml$/.test(s))
      .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  }
  if (!slides.length || new Set(slides).size !== slides.length) throw invalid();
  return slides;
}
