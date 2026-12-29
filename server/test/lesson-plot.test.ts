import { expect, it } from 'vitest';
import { exportLessonPlots, inspectDiagrams } from '../src/ai/lesson-diagrams.js';
import { parseLessonPlot } from '../src/shared/lesson-plot.js';

const line = {
  name: '需求',
  points: [
    [0, 10],
    [10, 0],
  ],
};
const plot = { title: '供需', xLabel: '数量', yLabel: '价格', series: [line] };
const mark = { label: '均衡', x: 5, y: 5 };
const parse = (value: unknown) => parseLessonPlot(JSON.stringify(value));

it('解析讲题图解，坐标按输入顺序保留，标记可省略', () => {
  expect(parse(plot)).toEqual({ ...plot, marks: [] });
  const full = {
    ...plot,
    series: [
      line,
      {
        name: '变化',
        points: [
          [3, 0],
          [-1.25, 2],
          [-1.25, -3],
        ],
      },
    ],
    marks: [mark],
  };
  expect(parse({ ...full, title: ' 供需 ' })).toEqual(full);
});

it('允许四条线各 32 个点和六个标记，超出任一数量都不截断作图', () => {
  const points = Array.from({ length: 32 }, (_, i) => [i, i * i]);
  const series = Array.from({ length: 4 }, (_, i) => ({ name: String(i), points }));
  const marks = Array.from({ length: 6 }, (_, i) => ({ ...mark, x: i }));
  expect(parse({ ...plot, series, marks })).toEqual({ ...plot, series, marks });
  for (const extra of [
    { series: [] },
    { series: [...series, line] },
    { marks: [...marks, mark] },
    { series: [{ ...line, points: [[0, 0]] }] },
    { series: [{ ...line, points: [...points, [32, 1]] }] },
  ])
    expect(parse({ ...plot, ...extra })).toBeNull();
});

it('缺少标题、坐标轴、线名、标记名或结构有误时拒绝整张图', () => {
  for (const raw of ['', 'null', '{', '[]', '{}', 'false']) expect(parseLessonPlot(raw)).toBeNull();
  for (const extra of [
    { title: '  ' },
    { xLabel: 1 },
    { yLabel: undefined },
    { series: null },
    { series: [line, null] },
    { series: [{ ...line, name: '' }] },
    { series: [{ ...line, points: {} }] },
    { marks: null },
    { marks: [mark, null] },
    { marks: [{ ...mark, label: ' ' }] },
  ])
    expect(parse({ ...plot, ...extra })).toBeNull();
});

it('单轴仅限示意图，不把非法标签或超范围坐标当作空轴', () => {
  const single = {...plot,schematic:true,yLabel:''};
  expect(parse(single)?.yLabel).toBe('');
  const text = ['~~~plot', JSON.stringify({...single,marks:[{label:'状态甲',x:18,y:43}]}), '~~~'].join('\n');
  expect(inspectDiagrams(text).issues).toEqual([]);
  const md=exportLessonPlots(text);
  expect(md).toContain('状态甲');
  expect(md).not.toMatch(/纵轴|18, 43|~~~plot/);
  expect(parse({...single,xLabel:'  '})).toBeNull();
  expect(parse({...single,schematic:false})).toBeNull();
  for (const yLabel of [false,5,'a'.repeat(161),'a\n']) expect(parse({...single,yLabel})).toBeNull();
  expect(parse({...single,marks:[{...mark,x:101}]})).toBeNull();
});

it('坐标只接受成对的有限数值，不转换字符串、不计算表达式', () => {
  for (const point of [null, {}, [1], [1, 2, 3], [1, '2'], [true, 5], ['x+2', 3], [1e100, 0]]) {
    expect(parse({ ...plot, series: [line, { ...line, points: [[0, 0], point] }] })).toBeNull();
  }
  for (const invalid of [{ x: '5' }, { y: null }, { x: -1e100 }, { y: undefined }]) {
    expect(parse({ ...plot, marks: [{ ...mark, ...invalid }] })).toBeNull();
  }
  expect(parseLessonPlot(JSON.stringify(plot).replace('10', '1e999'))).toBeNull();
});
