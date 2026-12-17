import { crc32, deflateRawSync } from 'node:zlib';

export function zipFiles(files: Record<string, string>): Buffer {
  const contents: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of Object.entries(files)) {
    const filename = Buffer.from(name);
    const bytes = Buffer.from(value);
    const method = directory.length % 2 === 0 ? 8 : 0;
    const packed = method === 8 ? deflateRawSync(bytes) : bytes;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 28);
    central.writeUInt32LE(offset, 42);
    contents.push(local, filename, packed);
    directory.push(Buffer.concat([central, filename]));
    offset += local.length + filename.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length, 8);
  end.writeUInt16LE(directory.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...contents, central, end]);
}

const ns = 'http://schemas.openxmlformats.org/';
const relNs = ns + 'officeDocument/2006/relationships';
const namespaces = 'xmlns:p="' + ns + 'presentationml/2006/main" xmlns:a="' + ns + 'drawingml/2006/main" xmlns:r="' + relNs + '"';
function rels(entries: Array<[string, string, string]>) {
  return '<Relationships xmlns="' + ns + 'package/2006/relationships">' + entries.map(([id, type, path]) =>
    '<Relationship Id="' + id + '" Type="' + relNs + '/' + type + '" Target="' + path + '"/>').join('') + '</Relationships>';
}
const paragraph = (text: string, level?: number) => '<a:p>' + (level === undefined ? '' : '<a:pPr lvl="' + level + '"/>') +
  '<a:r><a:t>' + text + '</a:t></a:r></a:p>';
function shape(id: number, text: string, type?: string, level?: number) {
  return '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="text"/><p:cNvSpPr/><p:nvPr>' +
    (type ? '<p:ph type="' + type + '"/>' : '') + '</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>' +
    paragraph(text, level) + '</p:txBody></p:sp>';
}

export function pptxFixtureFiles(): Record<string, string> {
  const contentTypes = 'application/vnd.openxmlformats-officedocument.presentationml.';
  const overrides = [['/ppt/presentation.xml', 'presentation.main'], ['/ppt/slides/slide2.xml', 'slide'],
    ['/ppt/slides/slide8.xml', 'slide'], ['/ppt/notesSlides/notesSlide3.xml', 'notesSlide']];
  const table = '<a:tbl>' + [['符号', '单位'], ['v', 'm/s']].map(row => '<a:tr>' + row.map(t =>
    '<a:tc><a:txBody><a:bodyPr/>' + paragraph(t) + '</a:txBody></a:tc>').join('') + '</a:tr>').join('') + '</a:tbl>';
  const slide = (elements: string) => '<p:sld ' + namespaces + '><p:cSld><p:spTree>' + elements + '</p:spTree></p:cSld></p:sld>';
  return {
    '[Content_Types].xml': '<Types xmlns="' + ns + 'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      overrides.map(([part, type]) => '<Override PartName="' + part + '" ContentType="' + contentTypes + type + '+xml"/>').join('') + '</Types>',
    '_rels/.rels': rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]),
    'ppt/presentation.xml': '<p:presentation ' + namespaces + '><p:sldIdLst><p:sldId id="256" r:id="first"/><p:sldId id="257" r:id="next"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': rels([['next', 'slide', 'slides/slide2.xml'], ['first', 'slide', 'slides/slide8.xml']]),
    'ppt/slides/slide2.xml': slide('<p:pic/>'),
    'ppt/slides/slide8.xml': slide(shape(2, '速度 &amp; 位移', 'ctrTitle') + '<p:grpSp>' + shape(3, '例题 1', undefined, 2) + '</p:grpSp><p:graphicFrame><a:graphic><a:graphicData>' + table + '</a:graphicData></a:graphic></p:graphicFrame>'),
    'ppt/slides/_rels/slide8.xml.rels': rels([['note', 'notesSlide', '../notesSlides/notesSlide3.xml']]),
    'ppt/notesSlides/notesSlide3.xml': '<p:notes ' + namespaces + '><p:cSld><p:spTree>' + shape(4, '先验证单位', 'body') + shape(5, '123456', 'sldNum') + '</p:spTree></p:cSld></p:notes>',
  };
}
