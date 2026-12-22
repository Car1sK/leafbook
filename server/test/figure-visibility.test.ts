import { expect, it } from 'vitest';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import { smallPdf } from './pdf-fixture.js';
import { croppedRegion, visibleBands, visibleFigures } from '../src/ai/visible-figures.js';
import { parseXml } from '../src/shared/pptx-parts.js';
import { positionedText, rasterSize } from '../src/ai/figure-layout.js';

it('图片位于不透明遮盖层下方时最终页面没有可识别文字，不能读取底图', async () => {
  const drawing = 'q 400 0 0 600 60 60 cm BI /W 1 /H 1 /BPC 8 /CS /RGB ID abc EI Q';
  const lib = await PDFiumLibrary.init();
  try {
    const pdf = await lib.loadDocument(smallPdf(drawing, drawing + ' 1 1 1 rg 0 0 600 800 re f'));
    try {
      for (const n of [0, 1]) {
        const page = pdf.getPage(n);
        try {
          const { data, width, height } = await page.render({ scale: 1, colorSpace: 'Gray', render: 'bitmap' });
          expect(visibleBands(data, width, height).length).toBe(n === 0 ? 1 : 0);
        } finally {
          page.close();
        }
      }
    } finally {
      pdf.destroy();
    }
  } finally {
    lib.destroy();
  }
});

it('隐藏组、部分挡住和越界的图片都不作为可见图表读取', () => {
  const rect = (x: number) => '<xfrm><off x="' + x + '" y="60"/><ext cx="100" cy="70"/></xfrm>';
  const tree = parseXml(
    '<sld><spTree><grpSp><pic>' +
      rect(2) +
      '</pic></grpSp><pic>' +
      rect(10) +
      '</pic><sp>' +
      rect(80) +
      '</sp><pic>' +
      rect(225) +
      '</pic><pic>' +
      rect(400) +
      '</pic></spTree></sld>',
  );
  const hits = visibleFigures(tree, { cx: '450', cy: '230' });
  expect(hits).toHaveLength(1);
  expect(hits[0]?.children[0]?.children[0]?.attrs.x).toBe('225');
});

it('图片上方的空标题和内容占位框不挡图，含文字、填充或版式不明时仍按遮挡处理', () => {
  const pic = '<pic><xfrm><off x="0" y="0"/><ext cx="300" cy="200"/></xfrm></pic>';
  const shape = (ph: string, props = '', text = '') =>
    `<sp><nvSpPr><nvPr><ph ${ph}/></nvPr></nvSpPr><spPr>${props}</spPr><txBody><p>${text}</p></txBody></sp>`;
  const title = shape('type="title"');
  const body = shape('idx="1"');
  const layout = parseXml('<spTree>' + title + body + '</spTree>');
  const master = parseXml('<spTree>' + title + shape('type="body" idx="1"', '<prstGeom prst="rect"/>') + '</spTree>');
  const filled = parseXml('<spTree>' + shape('type="title"', '<solidFill/>') + '</spTree>');
  const hits = (after: string, parent = layout, base = master) =>
    visibleFigures(parseXml('<sld><spTree>' + pic + after + '</spTree></sld>'), { cx: '300', cy: '200' }, () => [parent, base]);
  expect(hits(title + body)).toHaveLength(1);
  expect(hits(shape('type="title"', '', '<r><t>文字</t></r>'))).toHaveLength(0);
  expect(hits(shape('type="title"', '<solidFill/>'))).toHaveLength(0);
  expect(hits(title, filled)).toHaveLength(0);
  expect(hits(title, layout, filled)).toHaveLength(0);
  expect(hits(shape('idx="3"'))).toHaveLength(0);
  expect(hits('<sp><spPr/></sp>')).toHaveLength(0);
});

it('没有裁剪标记或标记为零时，也不能把平铺或偏移填充的底图交给识别', () => {
  const hits = (fill: string) => visibleFigures(parseXml(
    '<sld><spTree><pic><blipFill><blip/>' + fill + '</blipFill>' +
    '<xfrm><off x="0" y="0"/><ext cx="100" cy="100"/></xfrm></pic></spTree></sld>',
  ), { cx: '100', cy: '100' });
  expect(hits('<stretch><fillRect/></stretch>')).toHaveLength(1);
  expect(hits('<tile/>')).toHaveLength(0);
  expect(hits('<srcRect l="0"/><tile/>')).toHaveLength(0);
  expect(hits('<stretch><fillRect l="-40000"/></stretch>')).toHaveLength(0);
});

it('课件裁剪范围逐边向内取整，空窗口、平铺和不明确的裁剪不读原图', () => {
  const region = (attrs: string, mode = '<stretch/>') =>
    croppedRegion(parseXml(`<pic><blipFill><blip/><srcRect ${attrs}/>${mode}</blipFill></pic>`), { width: 1001, height: 501 });
  expect(region('l="60000" t="10000" r="10000" b="20000"')).toEqual({ left: 601, top: 51, width: 299, height: 349 });
  expect(region('r="50000"')).toEqual({ left: 0, top: 0, width: 500, height: 501 });
  expect(region('l="100000"')).toBeUndefined();
  expect(region('t="50000" b="60000"')).toBeUndefined();
  expect(region('r="100%"')).toBeUndefined();
  expect(region('l="10000"', '<tile/>')).toBeUndefined();
  expect(region('l="10000"', '<stretch><fillRect r="4000"/></stretch>')).toBeUndefined();
  expect(region('l="10000"', '<srcRect t="10000"/><stretch/>')).toBeUndefined();
});

it('一侧留白不能取消另一侧的裁剪，也不会被当成原图的一部分', () => {
  const node = parseXml('<pic><blipFill><blip/><srcRect l="-1000" t="25000" r="5000" b="-2000"/><stretch/></blipFill></pic>');
  expect(croppedRegion(node, { width: 1000, height: 600 })).toEqual({ left: 0, top: 150, width: 950, height: 450 });
});

it('裁剪后的文字按可见区排版，裁掉或跨过边界的词一律不进入索引', () => {
  const word = (x: number, y: number, s: string) => [5, 1, 1, 1, 1, 1, x, y, 32, 12, 96, s].join('\t');
  const tsv = [
    word(10, 100, 'hidden'), word(385, 120, 'partial'), word(460, 18, 'top'),
    word(400, 20, 'North'), word(400, 64, 'South'), word(580, 75, 'right'), word(450, 85, 'bottom'),
  ].join('\n');
  expect(positionedText(tsv, { left: 400, top: 20, width: 200, height: 70 }).text).toBe('North\nSouth');
});

it('表格根据位置重排，低置信度数字不进检索', () => {
  const word = (x: number, y: number, s: string, c = 96) => [5, 1, 1, 1, 1, 1, x, y, 20, 12, c, s].join('\t');
  const rows = [
    word(20, 30, 'Ada'),
    word(20, 60, 'Bo'),
    word(220, 30, '62'),
    word(220, 60, '48'),
    word(220, 90, '999', 18),
    word(330, 30, '12'),
    word(330, 60, '13'),
    word(20, 90, 'Ci'),
    word(220, 90, '14'),
    word(330, 90, '22'),
  ];
  const r = positionedText(rows.join('\n'));
  expect(r.table).toBe(true);
  expect(r.text).toBe('Ada | 62 | 12\nBo | 48 | 13\nCi | 14 | 22');
  const bad = Buffer.alloc(32);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bad);
  bad.write('IHDR', 12);
  bad.writeUInt32BE(30000, 16);
  bad.writeUInt32BE(30000, 20);
  expect(rasterSize(bad)).toBeUndefined();
});
