import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MarkdownArticle } from '../../web/src/components/MarkdownArticle.js';
import { browserTest } from './browser-fixture.js';

const plot = {
  title: '市场均衡',
  xLabel: '数量',
  yLabel: '价格',
  series: [
    {
      name: '需求',
      points: [
        [0, 10],
        [10, 0],
      ],
    },
    {
      name: '供给',
      points: [
        [0, 0],
        [10, 10],
      ],
    },
  ],
  marks: [{ label: '均衡', x: 5, y: 5 }],
};
const raw = JSON.stringify(plot);
const fence = (data: string) => ['```plot', data, '```'].join('\n');
function render(markdown: string, isStreaming = false) {
  return renderToStaticMarkup(
    createElement(MarkdownArticle, {
      markdown,
      isStreaming,
      childNodes: [],
      onTermClick() {},
      onHighlightClick() {},
      onTextSelect() {},
    }),
  );
}

it('正文直接显示本地图解，带图例、坐标、标记和可展开的数据表', () => {
  const html = render(fence(raw));
  expect(html).toContain('<svg');
  for (const label of ['市场均衡', '数量', '价格', '需求', '供给', '均衡', '查看原始数据']) {
    expect(html).toContain(label);
  }
  expect(html.match(/<polyline /g)).toHaveLength(2);
  expect(html).toContain('<table');
  expect(html).not.toContain('code-block');
  expect(render(fence(raw).replace('plot', 'json'))).not.toContain('<polyline');
  expect(render(fence(raw).replace('plot', 'plot.txt'))).not.toContain('<polyline');
});

it('零跨度、极小差值和正负边界也生成有效数值坐标', () => {
  for (const [a, b] of [
    [0, 0],
    [-3, -3],
    [1, 1 + Number.EPSILON],
    [-1e9, 1e9],
    [0, Number.MIN_VALUE],
  ]) {
    const series = [
      {
        name: '变化',
        points: [
          [a, b],
          [b, a],
        ],
      },
    ];
    const html = render(fence(JSON.stringify({ ...plot, series, marks: [] })));
    expect(html).toContain('<polyline');
    expect(html).not.toMatch(/NaN|Infinity/);
  }
});

it('未闭合的图解只显示稳定占位，后续代码块不影响已完整的图', () => {
  for (const marker of ['```', '~~~', '````']) {
    const start = marker + 'plot\n';
    const pending = render(start + '{', true);
    expect(pending).toContain('正在绘制图解');
    expect(pending).not.toContain('<details');
    expect(render(start + raw, true)).toBe(pending);
    const done = start + raw + '\n' + marker;
    expect(render(done, true)).toContain('<polyline');
    const next = render(done + '\n' + start + '{', true);
    expect(next).toContain('<polyline');
    expect(next).toContain('正在绘制图解');
  }
});

it('错误数据保留可查看的纯文本，图解文字不会生成外部资源或可执行元素', () => {
  const text = '<svg onload="alert(1)"><image href="https://invalid.example"/></svg>';
  const broken = render(fence(text));
  expect(broken).toContain('图解数据格式有误');
  expect(broken).toContain('查看原始内容');
  expect(broken).toContain('&lt;svg');
  expect(broken).not.toContain('<svg');
  const safe = render(fence(JSON.stringify({ ...plot, title: text, marks: [{ label: text, x: 1, y: 1 }] })));
  expect(safe).toContain('&lt;svg');
  expect(safe.match(/<svg /g)).toHaveLength(1);
  expect(safe).not.toMatch(/<image|<script|<img|<foreignObject|<a /);
});

const fixture = `
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { MarkdownArticle } from './components/MarkdownArticle';
  import './styles/themes.css';
  import './styles/app.css';
  document.documentElement.dataset.theme = 'folio';
  const root = createRoot(document.getElementById('root'));
  window.show = (data, width) => flushSync(() => root.render(
    <main style={{width}}>
      <MarkdownArticle markdown={'~~~plot\\n' + JSON.stringify(data) + '\\n~~~'} childNodes={[]} />
    </main>
  ));
  window.show(${raw}, 480);
`;

browserTest('交点和投影对准数值，能点线或用键盘切换图例，数据表按给定顺序显示', fixture, async (page) => {
  const svg = page.getByRole('img', { name: /横轴为数量，纵轴为价格/ });
  const check = await svg.evaluate((el: SVGSVGElement) => {
    const [a, b] = el.querySelector('polyline')!.points;
    const dot = el.querySelector<SVGCircleElement>('.lesson-plot__mark')!;
    const path = el.querySelector<SVGPathElement>('[stroke-dasharray]')!;
    const from = path.getPointAtLength(0),
      to = path.getPointAtLength(path.getTotalLength());
    const click = new DOMPoint((3 * a.x + b.x) / 4, (3 * a.y + b.y) / 4).matrixTransform(el.getScreenCTM()!);
    return {
      center: [dot.cx.baseVal.value, dot.cy.baseVal.value],
      middle: [(a.x + b.x) / 2, (a.y + b.y) / 2],
      projection: [from.x, from.y, to.x, to.y],
      origin: [a.x, b.y],
      click: [click.x, click.y],
    };
  });
  expect(check.center).toEqual(check.middle);
  expect(check.projection).toEqual([check.origin[0], check.center[1], check.center[0], check.origin[1]]);
  await page.mouse.click(...check.click);
  const demand = page.getByRole('button', { name: '需求' });
  expect(await demand.getAttribute('aria-pressed')).toBe('true');
  const widths = await svg
    .locator('polyline')
    .evaluateAll((lines: SVGPolylineElement[]) =>
      lines.map((line) => parseFloat(getComputedStyle(line).strokeWidth)),
    );
  expect(widths[0]).toBeGreaterThan(widths[1]);
  const supply = page.getByRole('button', { name: '供给' });
  await supply.press('Enter');
  expect(await demand.getAttribute('aria-pressed')).toBe('false');
  expect(await supply.getAttribute('aria-pressed')).toBe('true');
  await supply.press('Space');
  expect(await supply.getAttribute('aria-pressed')).toBe('false');
  await page.getByText('查看原始数据').click();
  expect(await page.getByRole('table', { name: '需求' }).getByRole('cell').allTextContents()).toEqual([
    '0',
    '10',
    '10',
    '0',
  ]);

  const multiple = {
    ...plot,
    series: [
      ...plot.series,
      {
        name: '调价',
        points: [
          [0, 1],
          [10, 11],
        ],
      },
    ],
    marks: [...plot.marks, { label: '交点', x: 4.5, y: 5.5 }, { label: '参考点', x: 6, y: 6 }],
  };
  await page.evaluate((data: unknown) => (window as any).show(data, 500), multiple);
  const clear = await svg.evaluate((el: SVGSVGElement) => {
    const labels = el.querySelectorAll<SVGGElement>('.lesson-plot__badge');
    const hits = el.querySelectorAll<SVGPathElement>('.lesson-plot__line path');
    return Array.from(labels).every((g) => {
      const center = new DOMPoint().matrixTransform(g.transform.baseVal.getItem(0).matrix);
      return Array.from(hits).every((hit) => !hit.isPointInStroke(center));
    });
  });
  expect(clear).toBe(true);
});

browserTest('三主题窄栏中的正负刻度和密集标记各自可辨，长文字与原数据不撑宽正文', fixture, async (page) => {
  const narrow = {
    ...plot,
    title: '供需'.repeat(30),
    xLabel: 'x'.repeat(40),
    series: [
      {
        name: '需求'.repeat(20),
        points: [
          [-0.001, -0.001],
          [0.001, 0.001],
        ],
      },
    ],
    marks: Array.from({ length: 6 }, (_, i) => ({ label: '均衡点' + i, x: i * 0.000001, y: 0 })),
  };
  await page.evaluate((data: unknown) => (window as any).show(data, 230), narrow);
  await page.getByText('查看原始数据').click();
  for (const theme of ['folio', 'obsidian', 'swiss']) {
    const metrics = await page.evaluate((theme: string) => {
      document.documentElement.dataset.theme = theme;
      const figure = document.querySelector('figure')!;
      const svg = figure.querySelector('svg')!;
      const bounds = svg.getBoundingClientRect();
      const boxes = Array.from(svg.querySelectorAll('text'), (el) => el.getBoundingClientRect());
      const overlap = boxes.some((a, i) =>
        boxes.slice(i + 1).some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom),
      );
      return {
        overlap,
        clipped: boxes.some(
          (box) =>
            box.left < bounds.left || box.right > bounds.right || box.top < bounds.top || box.bottom > bounds.bottom,
        ),
        overflow: figure.scrollWidth > figure.clientWidth,
        badges: svg.querySelectorAll('.lesson-plot__badge').length,
      };
    }, theme);
    expect(metrics, theme).toEqual({ overlap: false, clipped: false, overflow: false, badges: 6 });
  }
});

browserTest('窄栏中的单轴图能放下六个编号，不会因空位不足导致正文消失', fixture, async page => {
  await page.evaluate(() => {
    (window as any).show({
      title:'状态变化', xLabel:'阶段', schematic:true,
      series:[{name:'过程',points:[[0,0],[100,100]]}],
      marks:[18,52,79].flatMap(x=>[76,27].map(y=>({label:'m',x,y}))),
    }, 184);
    document.querySelector('figure svg')!.setAttribute('style','width:154px');
  });
  await page.waitForFunction(() => document.querySelector<SVGSVGElement>('figure svg')?.viewBox.baseVal.width === 154);
  expect(await page.locator('.lesson-plot__badge').count()).toBe(6);
});

browserTest('非零起点的小幅变化仍可辨，折线保留折返与垂直段', fixture, async (page) => {
  const points = [
    [2020, 305],
    [2023, 300],
    [2021, 303],
    [2021, 304],
  ];
  await page.evaluate((data: unknown) => (window as any).show(data, 320), {
    ...plot,
    series: [{ name: '变化', points }],
    marks: [],
  });
  const [a, b, c, d] = await page
    .locator('polyline')
    .evaluate((line: SVGPolylineElement) => Array.from(line.points, (p) => [p.x, p.y]));
  expect(b[0] - a[0]).toBeGreaterThan(100);
  expect(b[1] - a[1]).toBeGreaterThan(80);
  expect(c[0]).toBeLessThan(b[0]);
  expect(c[0]).toBe(d[0]);
  expect(c[1]).toBeGreaterThan(d[1]);
});

it('交点旁优先保留准确分数，去掉重复长小数，坐标不符时不画误导读者的图', () => {
  const spec = {
    ...plot,
    series: [
      {
        name: '直线甲',
        points: [
          [0, 2],
          [6, 14],
        ],
      },
      {
        name: '直线乙',
        points: [
          [0, 10],
          [6, 4],
        ],
      },
    ],
    marks: [
      { label: '交点 (8/3, 22/3)', x: 8 / 3, y: 22 / 3 },
      { label: 'A (4,10)', x: 4, y: 10 },
    ],
  };
  const text = render(fence(JSON.stringify(spec))).replace(/<!--.*?-->|<[^>]+>/g, '');
  expect(text).toContain('交点 (8/3, 22/3)');
  expect(text).not.toContain('2.6666666666666665, 7.333333333333333');
  expect(text).not.toContain('A (4,10) (4, 10)');
  const wrong = render(fence(JSON.stringify({ ...spec, marks: [{ label: '交点', x: 3, y: 7 }] })));
  expect(wrong).not.toContain('<polyline');
  expect(wrong).toContain('请复算坐标');
});

it('定性变化图只展示相对位置与方向，不能把示意图布局数字当作题目给出的数值', () => {
  const qualitative = { ...plot, schematic: true, marks: [{ label: '原均衡点', x: 5, y: 5 }] };
  const html = render(fence(JSON.stringify(qualitative)));
  expect(html).toContain('示意图');
  expect(html).toContain('原均衡点');
  expect(html).not.toContain('查看原始数据');
  expect(html).not.toContain('<text');
  expect(html).not.toContain('(5, 5)');
  const invalid = render(fence(JSON.stringify({ ...plot, schematic: 'true' })));
  expect(invalid).not.toContain('<polyline');
});

it('旧版相线只有横轴，保留方向和标记，不增加虚假纵轴、投影或数据点', () => {
  const phase = { title:'State transitions', schematic:true, xLabel:'State', yLabel:'',
    series:[{name:'Line',points:[[2,45],[97,45]]},{name:'Increasing',points:[[10,45],[18,45],[15,48],[18,45],[15,42]]}],
    marks:[{label:'Equilibrium',x:40,y:45},{label:'Initial',x:60,y:45}] };
  const body=render(fence(JSON.stringify(phase)));
  expect(body).toContain('<polyline');
  expect(body).toContain('Equilibrium');
  expect(body).not.toMatch(/格式有误|lesson-plot__y|lesson-plot__projection|纵轴为|<table/);
  const vertical=render(fence(JSON.stringify({...phase,xLabel:undefined,yLabel:'State'})));
  expect(vertical).toContain('lesson-plot__y');
  expect(vertical).not.toMatch(/lesson-plot__x|横轴为/);
});

it('一条曲线与纵轴的交点不要求同时落在另一条曲线上', () => {
  const body = render(
    fence(JSON.stringify({ ...plot, marks: [{ label: '需求与纵轴交点', x: 0, y: 10 }, ...plot.marks] })),
  );
  expect(body).toContain('<polyline');
});
