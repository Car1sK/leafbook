import { expect, it } from 'vitest';
import type { Book, Chapter, ChapterOutline } from '../src/types.js';
import { buildChapterLecturePrompt, buildChapterPartPrompt, buildFollowupPrompt } from '../src/ai/prompts.js';

import { checkReviewLesson } from '../src/ai/review-lesson.js';
import { qualitySession } from '../src/ai/quality.js';
import { stripTermMarkers } from '../src/storage/book-store.js';

const chapter: Chapter = {
  id: 'c',
  index: 1,
  title: '基础课',
  summary: '',
  status: 'pending',
  keyConcepts: [],
  nodes: {},
  updatedAt: '',
};
const book: Book = {
  id: 'b',
  title: '备考',
  overview: '',
  learningMode: 'review',
  chapters: [chapter],
  createdAt: '',
  updatedAt: '',
};
const outline: ChapterOutline = {
  createdAt: '',
  parts: [{ id: 'p', index: 1, title: chapter.title, goal: '' }],
  review: {
    scopeSourceIds: [],
    excluded: [],
    methods: ['联立方程画出曲线交点', '比较两种证词的可靠性', '分析请求失败后的重试流程'].map((name) => ({
      name,
      scope: [],
      sourceIds: [],
      queries: [],
    })),
  },
};
it('深学、速查和追问同样能请求数值图；追问先帮读者定位自己的错误', () => {
  for (const learningMode of ['deep', 'fast', 'review'] as const) {
    const input = { ...book, learningMode };
    const main = buildChapterLecturePrompt(input, { ...chapter, title: '作图找出交点' });
    const ask = buildFollowupPrompt({
      book: input,
      chapter,
      parentNodeId: 'n',
      question: '我把符号换了，能画出曲线吗？',
    });
    expect(main.instructions).toContain('坐标图优先');
    expect(ask.instructions).toContain('第一处');
    expect(ask.instructions).toContain('```plot');
    expect(ask.instructions).not.toContain('只写以下四段');
    const plain = buildFollowupPrompt({
      book: input,
      chapter,
      parentNodeId: 'n',
      question: '只用文字说明曲线为什么移动',
    });
    expect(plain.instructions).not.toContain('```plot');
  }
});
const prompt = (focusDirective = '') =>
  buildChapterPartPrompt({
    book: { ...book, focusDirective },
    chapter,
    outline,
    partIndex: 0,
    priorPartNodes: [],
  });
it('按题而非按整章决定用什么图；标出改变做法的条件，保留卷面答案', () => {
  const p = prompt();
  const tasks = p.messages[0]!.content.split('### ');
  expect(tasks[1]).toContain('坐标图');
  expect(tasks[2]).toContain('对照表');
  expect(tasks[3]).toContain('流程图');
  expect(tasks[2]).not.toContain('坐标图');
  expect(p.instructions).toMatch(/改变.{0,12}(方法|解法|结论)/);
  expect(p.instructions).toContain('卷面答案');
  expect(p.instructions).toContain('```plot');
});

const render = (x: number) =>
  [
    '### 联立方程画出曲线交点',
    '**题目** 自拟。求 y=x 和 y=4−x 的交点并作图。',
    '**怎么想** 交点在两条直线上，所以令两个函数值相等。',
    '```plot',
    JSON.stringify({
      title: '两线相交',
      xLabel: 'x',
      yLabel: 'y',
      series: [
        {
          name: '上升',
          points: [
            [0, 0],
            [4, 4],
          ],
        },
        {
          name: '下降',
          points: [
            [0, 4],
            [4, 0],
          ],
        },
      ],
      marks: [{ label: '交点', x, y: 2 }],
    }),
    '```',
    '两条线交于同一点，从虚线向下和向左读坐标，都是 2。',
    '**卷面答案** x=4−x 得 x=2，y=2。',
  ].join('\n');
it('图中标出的交点偏离曲线时，局部核对不能把错误坐标当正确图保留', async () => {
  const p = prompt();
  const session = qualitySession(
    {
      streamText: async (input) => {
        const critique = input.instructions.startsWith('独立审校');
        return {
          providerUsed: 'api-key',
          modelUsed: 'test',
          text: critique ? '[{"id":"t1","status":"clear","reason":"解答正确。"}]' : render(2),
        };
      },
    },
    new AbortController().signal,
  );
  const result = await checkReviewLesson(render(3), p, { ...p.review!, tasks: p.review!.tasks.slice(0, 1) }, session);
  expect(result.text).toBe(render(2));
  expect(result.notes[0]?.status).toBe('corrected');
});

it('正向图示请求不被误当禁止，不把英文流程图分派到坐标图', () => {
  for (const request of ['识别图中曲线的交点', '请帮我区别这两种图', '不要省略图解', '帮我看下这张图，不要跳步']) {
    expect(prompt(request).instructions).toContain('```plot');
  }
  expect(prompt('Draw a flowchart').messages[0]!.content).toContain('流程图优先');
  for (const request of ['不用画图，直接给我结论', '别用图表', '请用纯文字讲解']) {
    expect(prompt(request).instructions).not.toContain('```plot');
  }
});

it('导出讲解时保留可读数据，示意图不把布局坐标当实测值，嵌套示例保持原样', () => {
  const source = render(2);
  const md = stripTermMarkers(source);
  expect(md).not.toContain('```plot');
  expect(md).toContain('两线相交');
  expect(md).toContain('交点');
  expect(md).toContain('(2, 2)');
  const sketch = stripTermMarkers(source.replace('{"title"', '{"schematic":true,"title"'));
  expect(sketch).toContain('示意图');
  expect(sketch).not.toContain('(2, 2)');
  const example = '````markdown\n' + source + '\n````';
  expect(stripTermMarkers(example)).toBe(example);
});
