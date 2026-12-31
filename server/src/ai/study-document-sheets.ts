import { parseXml, relationships, type Xml } from '../shared/pptx-parts.js';
import { MAX_SOURCE_CHARS } from './source-text.js';
import { type Archive, child, decode, invalid, plain, tooLarge, type WriteLine } from './study-document-parts.js';

function columnName(index: number) {
  let name = '';
  while (index > 0) {
    index--;
    name = String.fromCharCode(65 + index % 26) + name;
    index = Math.floor(index / 26);
  }
  return name;
}

// The first populated visible row supplies context even when retrieval
// returns a later row in isolation. Never compact gaps left by empty cells.
function table(name: string, write: WriteLine) {
  let header: number | undefined;
  const labels = new Map<number, string>();
  let row = '', index = 0;
  function flush() {
    if (row) write(row);
    row = '';
  }
  function cell(r: number, c: number, value: string, formula = false) {
    if (!value) return;
    header ??= r;
    if (r === header) labels.set(c, value);
    const label = r === header ? undefined : labels.get(c);
    const address = columnName(c) + r;
    const part = address + (label ? '（' + label + '）' : '') + '=' + value + (formula ? '（公式缓存）' : '');
    if (index !== r || row.length + part.length > 900) flush();
    if (!row) {
      row = (index === 0 ? '## ' : '') + name + ' · 第 ' + r + ' 行 | ';
      index = r;
    } else row += ' | ';
    row += part;
    if (row.length > MAX_SOURCE_CHARS) throw tooLarge();
  }
  return { cell, flush };
}

export function readDelimited(format: 'csv' | 'tsv', bytes: Buffer, write: WriteLine) {
  const text = decode(bytes);
  const separator = format === 'csv' ? ',' : '\t';
  const stop = format === 'csv' ? /[,"\r\n]/g : /[\t\r\n]/g;
  const output = table(format.toUpperCase(), write);
  let row = 1, column = 1;
  for (let pos = 0; pos < text.length;) {
    let value: string;
    if (text[pos] === '"') {
      const first = ++pos;
      for (;;) {
        const quote = text.indexOf('"', pos);
        if (quote < 0) throw invalid();
        pos = quote + 1;
        if (text[pos] !== '"') break;
        pos++;
      }
      value = text.slice(first, pos - 1).replace(/""/g, '"');
    } else {
      stop.lastIndex = pos;
      const end = stop.exec(text)?.index ?? text.length;
      value = text.slice(pos, end);
      pos = end;
    }
    if (value) output.cell(row, column, plain(value));
    if (pos === text.length) break;
    const delimiter = text[pos++];
    if (delimiter === separator) column++;
    else if (delimiter === '\n' || delimiter === '\r') {
      if (delimiter === '\r' && text[pos] === '\n') pos++;
      row++;
      column = 1;
    } else throw invalid();
  }
  output.flush();
}

function richText(node: Xml | undefined) {
  return plain(node?.children.map(item =>
    item.name === 't' ? item.text : item.name === 'r' ? child(item, 't')?.text : '',
  ).join('') ?? '');
}

const enabled = (value?: string) => value === '1' || value === 'true';
const maxColumn = 16_384, maxRow = 1_048_576;
function coordinate(text: string, max: number) {
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > max) throw invalid();
  return n;
}

function columnIndex(letters: string) {
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  if (index > maxColumn) throw invalid();
  return index;
}

// Merged cells display only the top left value. Process row boundaries,
// never expand a range into a potentially enormous grid of cells.
function mergedCells(sheet: Xml) {
  const changes: {row:number; from:number; until:number; hide:number}[]=[];
  for (const node of child(sheet,'mergeCells')?.children ?? []) {
    const match = /^([A-Z]{1,3})(\d{1,7}):([A-Z]{1,3})(\d{1,7})$/.exec(node.attrs.ref ?? '');
    if (!match) throw invalid();
    const first = coordinate(match[2]!,maxRow), last = coordinate(match[4]!,maxRow);
    const from = columnIndex(match[1]!), until = columnIndex(match[3]!)+1;
    if (first>last || from>=until) throw invalid();
    changes.push({row:first, from:from+1, until, hide:1});
    if (last>first) changes.push({row:first+1, from, until:from+1, hide:1});
    changes.push({row:last+1, from, until, hide:0});
  }
  changes.sort((a,b)=>a.row-b.row || a.hide-b.hide);
  const mask = new Uint8Array(maxColumn+1);
  let pos=0;
  return (row:number) => {
    while (pos < changes.length && changes[pos]!.row<=row) {
      const {hide,from,until}=changes[pos++]!;
      mask.fill(hide,from,until);
    }
    return mask;
  };
}

function readSheet(xml: string, shared: string[], hiddenFormats: Set<number>, name: string, write: WriteLine) {
  // The shared parser collects character data only in elements named t.
  // Map just the v tags to text nodes, leaving formula bodies and CDATA alone.
  const sheet = parseXml(xml.replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<(\/?(?:[\w.-]+:)?)v(?=[\s/>])/g,
    (tag, prefix) => prefix === undefined ? tag : '<' + prefix + 't'));
  const data = child(sheet, 'sheetData');
  if (sheet.name !== 'worksheet' || !data) throw invalid();
  const output = table(name, write);
  const hidden = new Uint8Array(maxColumn + 1);
  for (const cols of sheet.children) {
    if (cols.name !== 'cols') continue;
    for (const { attrs } of cols.children) {
      if (!enabled(attrs.hidden) && Number(attrs.width) !== 0) continue;
      hidden.fill(1, coordinate(attrs.min!, maxColumn), coordinate(attrs.max!, maxColumn) + 1);
    }
  }

  const merged = mergedCells(sheet);
  const defaultHidden = enabled(child(sheet, 'sheetFormatPr')?.attrs.zeroHeight);
  let row = 0;
  for (const line of data.children) {
    if (line.name !== 'row') continue;
    const firstAddress = child(line, 'c')?.attrs.r;
    const number = line.attrs.r ?? firstAddress?.match(/\d+$/)?.[0];
    const next = number ? coordinate(number, maxRow) : row + 1;
    if (next<=row) throw invalid();
    row = next;
    const covered = merged(row);
    if (enabled(line.attrs.hidden) || Number(line.attrs.ht) === 0 ||
        (defaultHidden && line.attrs.hidden === undefined && line.attrs.ht === undefined)) continue;
    let column = 0;
    for (const cell of line.children) {
      if (cell.name !== 'c') continue;
      const { r, t, s } = cell.attrs;
      if (r) {
        const address = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(r);
        if (!address || Number(address[2]) !== row) throw invalid();
        column = columnIndex(address[1]!);
      } else column++;
      if (column > maxColumn || row > maxRow) throw invalid();
      if (hidden[column] || covered[column] || enabled(cell.attrs.hidden) || hiddenFormats.has(Number(s ?? 0))) continue;
      const formula = !!child(cell, 'f');
      let value = t === 'inlineStr' && !formula ? richText(child(cell, 'is')) : plain(child(cell, 't')?.text ?? '');
      if (!value) continue;
      if (t === 's') {
        if (!/^\d+$/.test(value) || shared[Number(value)] === undefined) throw invalid();
        value = shared[Number(value)]!;
      } else if (t === 'b') value = enabled(value) ? 'TRUE' : 'FALSE';
      output.cell(row, column, value, formula);
    }
  }
  output.flush();
}

export function readWorkbook(archive: Archive, write: WriteLine) {
  const owner = 'xl/workbook.xml';
  const book = archive.xml(owner, 'workbook');
  const rels = relationships(archive.xml('xl/_rels/workbook.xml.rels', 'Relationships'), owner);
  const parts = [...rels.values()];
  const strings = parts.find(rel => rel.type.endsWith('/sharedStrings'))?.path ?? 'xl/sharedStrings.xml';
  const shared = archive.has(strings)
    ? archive.xml(strings, 'sst').children.filter(node => node.name === 'si').map(richText) : [];
  const styles = parts.find(rel => rel.type.endsWith('/styles'))?.path ?? 'xl/styles.xml';
  const hiddenFormats = new Set<number>();
  if (archive.has(styles)) {
    const style = archive.xml(styles, 'styleSheet');
    const hidden = new Set(child(style, 'numFmts')?.children
      .filter(node => node.attrs.formatCode?.trim() === ';;;').map(node => node.attrs.numFmtId));
    child(style, 'cellXfs')?.children.forEach((xf, index) => {
      if (hidden.has(xf.attrs.numFmtId)) hiddenFormats.add(index);
    });
  }
  for (const sheet of child(book, 'sheets')?.children ?? []) {
    const { attrs } = sheet;
    if (sheet.name !== 'sheet' || (attrs.state && attrs.state !== 'visible')) continue;
    const idKey = Object.keys(attrs).find(key => key.endsWith(':id')) ?? 'r:id';
    const rel = rels.get(attrs[idKey] ?? '');
    if (!rel) throw invalid();
    if (!rel.type.endsWith('/worksheet')) continue;
    const name = plain(attrs.name ?? '');
    if (!name) throw invalid();
    readSheet(archive.text(rel.path), shared, hiddenFormats, name, write);
  }
}
