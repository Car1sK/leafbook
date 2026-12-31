import type { Xml } from '../shared/pptx-parts.js';
import { MAX_SOURCE_CHARS } from './source-text.js';
import { type Archive, child, invalid, plain, tooLarge, type WriteLine } from './study-document-parts.js';

function attr(node: Xml | undefined, key = 'val') {
  if (!node) return;
  const attrs = node.attrs;
  const value = attrs['w:' + key] ?? attrs['m:' + key] ?? attrs[key] ??
    attrs[Object.keys(attrs).find(k => k.endsWith(':' + key)) ?? ''];
  return value?.replaceAll('\n', ' ');
}

function hidden(properties: Xml | undefined) {
  const flag = child(properties, 'vanish') ?? child(properties, 'webHidden') ?? child(properties, 'specVanish');
  if (flag) return !/^(0|false|off)$/i.test(attr(flag) ?? '');
}

function heading(name: string) {
  if (/^(title|标题)$/i.test(name)) return 1;
  return Number(/^(?:heading|标题)\s*([1-9])$/i.exec(name)?.[1]) || undefined;
}

type List = { id?: string; level: number };
function listLevel(properties: Xml | undefined, inherited?: List): List | undefined {
  const num = child(properties, 'numPr');
  if (!num) return inherited;
  const id = attr(child(num, 'numId')) ?? inherited?.id;
  if (id === '0') return;
  const level = Number(attr(child(num, 'ilvl')));
  return { id, level: Number.isInteger(level) && level >= 0 && level < 9 ? level : inherited?.level ?? 0 };
}

function numbering(archive: Archive) {
  const definitions = new Map<string, Xml>();
  const lists = new Map<string, { node: Xml; counts: number[] }>();
  let labelChars = 0;
  if (archive.has('word/numbering.xml')) {
    for (const node of archive.xml('word/numbering.xml', 'numbering').children) {
      const id = attr(node, node.name === 'abstractNum' ? 'abstractNumId' : 'numId');
      if (!id) continue;
      if (node.name === 'abstractNum') definitions.set(id, node);
      if (node.name === 'num') lists.set(id, { node, counts: [] });
    }
  }

  function atLevel(node: Xml | undefined, tag: string, level: number) {
    return node?.children.find(item => item.name === tag && Number(attr(item, 'ilvl') ?? 0) === level);
  }
  return ({ id, level }: List, visible: boolean) => {
    const list = id && lists.get(id);
    if (!list) return;
    const { node, counts } = list;
    const definition = definitions.get(attr(child(node, 'abstractNumId')) ?? '');
    const override = atLevel(node, 'lvlOverride', level);
    const base = atLevel(definition, 'lvl', level);
    const custom = child(override, 'lvl');
    const value = (key: string) => attr(child(custom, key)) ?? attr(child(base, key));
    // A new parent starts its child counters over. Instances sharing the
    // same abstract definition still have independent counters.
    counts.length = level + 1;
    if ((!custom && !base) || (value('numFmt') ?? 'decimal') !== 'decimal') return;
    const start = Number(attr(child(override, 'startOverride')) ?? value('start') ?? 1);
    const previous = counts[level];
    counts[level] = previous === undefined ? (Number.isSafeInteger(start) ? start : 1) : previous + 1;
    if (!visible) return;
    const template = value('lvlText') ?? '%' + (level + 1) + '.';
    const label = template.replace(/%([1-9])/g, (token, index) => counts[Number(index) - 1]?.toString() ?? token);
    if (label === template || /%[1-9]/.test(label)) return;
    // A template can expand many times in one table row before write().
    const text = plain(label);
    labelChars += text.length;
    if (labelChars > MAX_SOURCE_CHARS) throw tooLarge();
    return text;
  };
}

function outline(properties: Xml | undefined) {
  const level = Number(attr(child(properties, 'outlineLvl')));
  if (Number.isInteger(level) && level >= 0) return level < 9 ? level + 1 : 0;
}

type Style = { hidden?: boolean; heading?: number; list?: List };
function styles(archive: Archive) {
  const definitions = new Map<string, Xml>();
  const cache = new Map<string, Style>();
  let defaultParagraph: string | undefined;
  if (archive.has('word/styles.xml')) {
    for (const node of archive.xml('word/styles.xml', 'styles').children) {
      const id = attr(node, 'styleId');
      if (node.name !== 'style' || !id) continue;
      definitions.set(id, node);
      if ((attr(node, 'type') ?? 'paragraph') === 'paragraph' && /^(1|true|on)$/i.test(attr(node, 'default') ?? '')) {
        defaultParagraph = id;
      }
    }
  }
  function get(id?: string, depth = 0): Style {
    if (!id) return {};
    const known = cache.get(id);
    if (known) return known;
    if (depth > 128) throw invalid();
    const definition = definitions.get(id);
    const parent = get(attr(child(definition, 'basedOn')), depth + 1);
    const name = attr(child(definition, 'name')) ?? id;
    const properties = child(definition, 'pPr');
    const style = {
      hidden: hidden(child(definition, 'rPr')) ?? parent.hidden,
      heading: outline(properties) ?? heading(name) ?? heading(id) ?? parent.heading,
      list: listLevel(properties, parent.list ?? (/^(list|列表)/i.test(name) ? { level: 0 } : undefined)),
    };
    cache.set(id, style);
    return style;
  }
  return { get, defaultParagraph };
}

// Deleted revisions and previous property sets may contain ordinary text
// runs. Do not descend into them, field instructions, or drawing fallbacks.
const skipped = new Set(['del', 'delText', 'moveFrom', 'instrText', 'delInstrText', 'comment', 'comments',
  'commentReference', 'sdtPr', 'sdtEndPr', 'drawing', 'pict', 'object', 'Fallback', 'phant']);
function visible(node: Xml) {
  return !skipped.has(node.name) && !node.name.endsWith('Pr') && !node.name.endsWith('PrChange');
}

function* blocks(node: Xml, ...names: string[]): Generator<Xml> {
  for (const part of node.children) {
    if (!visible(part)) continue;
    if (names.includes(part.name)) yield part;
    else if (part.children.length) yield* blocks(part, ...names);
  }
}

export function readWord(archive: Archive, write: WriteLine) {
  const body = child(archive.xml('word/document.xml', 'document'), 'body');
  if (!body) throw invalid();
  const style = styles(archive);
  const marker = numbering(archive);

  function inline(node: Xml, inherited: boolean): string {
    const tag = node.name;
    if (!visible(node)) return '';
    // Only explicit Word breaks may start another source line.
    if (tag === 't') return inherited ? '' : node.text.replaceAll('\n', ' ');
    if (tag === 'tab') return ' ';
    if (tag === 'br' || tag === 'cr') return /^(page|column)$/.test(attr(node, 'type') ?? '') ? ' ' : '\n';
    if (tag === 'r') {
      const properties = child(node, 'rPr');
      const run = style.get(attr(child(properties, 'rStyle')));
      if (hidden(properties) ?? run.hidden ?? inherited) return '';
      const text = node.children.map(item => inline(item, false)).join('');
      const align = attr(child(properties, 'vertAlign'));
      if (text && (align === 'superscript' || align === 'subscript')) {
        return (align === 'superscript' ? '^{' : '_{') + text + '}';
      }
      return text;
    }

    // OMML uses separate containers for arguments. Concatenating them
    // without operators turns e.g. a fraction into a different number.
    function part(name: string) {
      const value = child(node, name);
      return value ? inline(value, inherited) : '';
    }
    if (tag === 'm') {
      const rows = node.children.filter(row => row.name === 'mr').map(row =>
        row.children.filter(cell => cell.name === 'e').map(cell => inline(cell, inherited)));
      if (!rows.some(row => row.some(Boolean))) return '';
      return '\\begin{matrix}' + rows.map(row => row.join(' & ')).join(' \\\\ ') + '\\end{matrix}';
    }
    if (tag === 'f') {
      const num = part('num'), den = part('den');
      if (!num && !den) return '';
      const type = attr(child(child(node, 'fPr'), 'type'));
      const op = type === 'noBar' ? '\\genfrac{}{}{0pt}{}' : '\\frac';
      return op + '{' + num + '}{' + den + '}';
    }
    if (tag === 'rad') {
      const degree = part('deg'), value = part('e');
      return value ? '\\sqrt' + (degree ? '[' + degree + ']' : '') + '{' + value + '}' : '';
    }
    if (tag === 'sSup' || tag === 'sSub' || tag === 'sSubSup' || tag === 'nary') {
      const sub = part('sub'), sup = part('sup'), base = part('e');
      if (!base && !sub && !sup) return '';
      const scripts = (sub && '_{' + sub + '}') + (sup && '^{' + sup + '}');
      if (tag === 'nary') return (attr(child(child(node, 'naryPr'), 'chr')) ?? '∫') + scripts + ' ' + base;
      return (base.length > 1 ? '{' + base + '}' : base) + scripts;
    }
    if (tag === 'd') {
      const properties = child(node, 'dPr');
      const pieces = node.children.filter(item => item.name === 'e').map(item => inline(item, inherited));
      if (!pieces.some(Boolean)) return '';
      const separator = attr(child(properties, 'sepChr')) ?? '|';
      if (separator.length > 2) throw invalid();
      return (attr(child(properties, 'begChr')) ?? '(') + pieces.join(separator) +
        (attr(child(properties, 'endChr')) ?? ')');
    }
    return node.children.map(item => inline(item, inherited)).join('');
  }

  let paragraph = 0, table = 0;
  function paragraphLines(node: Xml) {
    paragraph++;
    const properties = child(node, 'pPr');
    const base = style.get(attr(child(properties, 'pStyle')) ?? style.defaultParagraph);
    const lines = inline(node, base.hidden ?? false).split('\n').map(plain).filter(Boolean);
    const level = outline(properties) ?? base.heading;
    const list = listLevel(properties, base.list);
    const number = list && marker(list, lines.length > 0);
    if (!lines.length) return lines;
    const label = number ?? (list && !level ? '-' : '');
    const prefix = level ? '#'.repeat(Math.min(level, 6)) + ' ' : '  '.repeat(list?.level ?? 0);
    lines[0] = prefix + (label ? label + ' ' : '') + lines[0];
    return lines;
  }

  for (const block of blocks(body, 'p', 'tbl')) {
    if (block.name === 'p') {
      for (const text of paragraphLines(block)) write(text + '〔第 ' + paragraph + ' 段〕');
      continue;
    }
    table++;
    let row = 0;
    for (const line of blocks(block, 'tr')) {
      row++;
      if (child(child(line, 'trPr'), 'del')) continue;
      const cells = Array.from(blocks(line, 'tc'), cell =>
        Array.from(blocks(cell, 'p'), paragraphLines).flat().join(' / ').replaceAll('|', '\\|'));
      if (cells.some(Boolean)) write('表 ' + table + ' · 第 ' + row + ' 行 | ' + cells.join(' | ') + ' |');
    }
  }
}
