import { expect, it } from 'vitest';
import {
  explicitDocumentRequest,
  explicitSelection,
  numberedRecall,
  type ChunkReader,
  type ChunkRow,
} from '../src/ai/numbered-recall.js';
import { subquestion } from '../src/ai/review-location.js';
import { questionContext } from '../src/ai/review-paper.js';
import { buildChunksForSource } from '../src/ai/source-chunks.js';
import type { BookSource, ReviewFocus } from '../src/types.js';

const paper = [
  '## Problem 5\nBEFORE\n## Problem 6 [20 points]\nGiven a pond of area 30.\n(a) Find the depth.\n(b) Calculate the volume.\n(c) Estimate the flow.',
  '## Problem 6 (continued)\nSolution.\n(a) DEPTH_ANSWER\n(b) VOLUME_ANSWER',
  '## Problem 6 (continued)\n(c) Method 1. Integrate the rate.',
  '## Problem 6 (continued)\n(c) Method 2. Use the balance.',
  '## Problem 6 (continued)\n(c) Method 3. Check graphically.\n## Problem 7\nAFTER',
];

function fixture(pages = paper) {
  const docs: BookSource[] = ['Spring Exam', 'Winter Exam'].map((title) => ({
    id: title,
    title,
    kind: 'file',
    charCount: 1000,
    addedAt: '',
    meta: { contentHash: title },
  }));
  const rows = new Map(
    docs.map(({ id }, i) => {
      const contents = i ? pages : ['## Problem 6\n(b) OTHER_SOURCE\n(c) OTHER_SOURCE'];
      const text = contents.map((p, n) => '<!-- page:' + (n + 1) + ' -->\n' + p).join('\n');
      return [id, buildChunksForSource(text) as ChunkRow[]];
    }),
  );
  const reader: ChunkReader = {
    cacheKey: (id) => rows.get(id),
    scan: (id) => rows.get(id)!,
    range: (id, first, last) => rows.get(id)!.slice(first, last + 1),
  };
  const ask = (text: string, priorFocus?: ReviewFocus[], only = false, budget = 5000) =>
    explicitDocumentRequest(docs, text, budget, reader, undefined, only, undefined, { priorFocus });
  return { docs, reader, ask };
}

it.each([
  'b问怎么算？',
  '第（2）小问呢',
  '第二问',
  'part (b)',
  '那（b）呢？',
  'Explain the second part',
  'What about (b)?',
])('沿用上轮卷和题号，单独取第二问及解答 %s', (query) => {
  const { ask } = fixture();
  const previous = ask('讲 S2 Problem 6')!;
  const result = ask(query, previous.reviewFocus)!;
  expect(result?.promptText).toContain('Given a pond of area 30');
  expect(result.promptText).toContain('Calculate the volume');
  expect(result.promptText).toContain('VOLUME_ANSWER');
  expect(result.citations.map((c) => c.tag)).toEqual(['S2:p1', 'S2:p2']);
  expect(result.promptText).not.toMatch(/OTHER_SOURCE|BEFORE|AFTER|DEPTH_ANSWER|Estimate the flow|Method/);
  expect(result.reviewFocus).toMatchObject([{ sourceId: 'Winter Exam', number: 6, part: subquestion(query) }]);
});

it('从指定页追问第三问，完整取回同题三种续解，停在下一题及重号题之前', () => {
  const { ask } = fixture([...paper, '## Problem 6\n(c) OTHER_UNIT']);
  const previous = ask('S2 第1页 Problem 6')!;
  const result = ask('第三问的答案呢？', previous.reviewFocus)!;
  expect(result.promptText).toContain('Given a pond');
  expect(result.promptText).toContain('Estimate the flow');
  expect(result.promptText.match(/Method \d/g)).toEqual(['Method 1', 'Method 2', 'Method 3']);
  expect(result.promptText).not.toMatch(/BEFORE|AFTER|OTHER_|VOLUME_ANSWER/);
  expect(result.reviewFocus).toMatchObject([{ sourceId: 'Winter Exam', number: 6, part: '3' }]);
});

it('题号连写小问可直接定位，识别同一行内的小问，保留原文公式', () => {
  const { docs, reader, ask } = fixture([
    'Question 3 [10 points] Given f(x). (a) Find A. (b) Evaluate f (a) + f(b). (c) Find C.\nSolution. (a) RAW_A (b) RAW_B (c) RAW_C\nQuestion 4\nAFTER',
  ]);
  const where = explicitSelection('Explain Question 3(b)')!;
  expect(where).toMatchObject({ kind: 'problem', numbers: [3], part: 'b' });
  for (const result of [numberedRecall(docs, ['Winter Exam'], where, 5000, reader), ask('S2 Question 3(b)')]) {
    expect(result?.promptText).toContain('Given f(x)');
    expect(result?.promptText).toContain('Evaluate f (a) + f(b).');
    expect(result?.promptText).toContain('RAW_B');
    expect(result?.promptText).not.toMatch(/Find C|RAW_A|RAW_C|AFTER/);
  }
});

it('只看原题时同页答案与跨页续解均不能进入原文、引文和目录', () => {
  const { docs, reader, ask } = fixture([paper[0] + '\nSolution.\n(c) SECRET', ...paper.slice(2)]);
  const raw = ask('只看 S2 Problem 6(c) 的原题', undefined, true)!;
  for (const result of [raw, questionContext(raw, docs, reader)]) {
    expect(result.promptText).toContain('Estimate the flow');
    expect(result.citations.map((c) => c.tag)).toEqual(['S2:p1']);
    expect(JSON.stringify(result)).not.toMatch(/SECRET|Method|Solution|BEFORE|AFTER/);
  }
});

it('中英文混写明确只要原题时，直接取材也不返回答案', () => {
  const { ask, docs, reader } = fixture();
  const direct = numberedRecall(docs, ['Winter Exam'], explicitSelection('只看 Problem 6(c) 的原题')!, 4000, reader)!;
  expect(direct.promptText).toContain('Estimate the flow');
  expect(JSON.stringify(direct)).not.toMatch(/Method|ANSWER/);
  const raw = ask('只看 S2 Problem 6(c) 的原题')!;
  expect(raw.promptText).toContain('Estimate the flow');
  expect(JSON.stringify(raw)).not.toMatch(/Method|ANSWER/);
  const second = ask('只要 b 问的原题', raw.reviewFocus)!;
  expect(second.promptText).toContain('Calculate the volume');
  expect(JSON.stringify(second)).not.toMatch(/Method|ANSWER/);
  expect(ask('只要 b 问的原题和解答', second.reviewFocus)?.promptText).toContain('VOLUME_ANSWER');
});

it('印在续页上的 Question 3(b) 沿用同一题的共用条件', () => {
  const { ask } = fixture([
    'Question 3 [20 points]\nGiven a rectangular grid.\n(a) Find its area.',
    'Question 3(b) Find the perimeter.\nSolution. PERIMETER_ANSWER\nQuestion 4\nAFTER',
  ]);
  const previous = ask('S2 p.1 Question 3')!;
  const result = ask('b问呢', previous.reviewFocus)!;
  expect(result.promptText).toContain('Given a rectangular grid');
  expect(result.promptText).toContain('Find the perimeter');
  expect(result.promptText).toContain('PERIMETER_ANSWER');
  expect(result.promptText).not.toContain('AFTER');
});

it('不存在、明确限页不可用、只有答案没有题面的小问均不能伪造定位', () => {
  const { ask } = fixture([
    '## Problem 6\nGiven a pond.\n(a) Find A.',
    '## Problem 6 (continued)\n(b) Find B.\nSolution.\n(c) SECRET',
  ]);
  const previous = ask('只看 S2 第1页第6题')!;
  for (const result of [
    ask('第二问呢', previous.reviewFocus),
    ask('S2 第6题第四问'),
    ask('S2 第6题第三问只看原题', undefined, true),
  ]) {
    expect(result?.locationNotes?.join(' ')).toMatch(/未定位|未找到/);
    expect(result?.citations).toEqual([]);
    expect(result?.reviewFocus ?? []).toEqual([]);
    expect(result?.promptText).not.toMatch(/Find A|Find B|SECRET/);
  }
});

it('数学括号不作为提问或原文中的小问编号', () => {
  for (const text of [
    'f (x) = 2',
    '计算 f (b) 的值',
    '(x) + (y) = 1',
    '(x)² + (y)² = 1',
    '令 P(X) = 0.5',
    '式 (2) 为什么成立？',
  ])
    expect(subquestion(text), text).toBeUndefined();
  expect(explicitSelection('Q3(x) = 2')).toBeUndefined();
  const { ask } = fixture(['Problem 6 [20 points]\nGiven f(x) = x.\n(a) Find f(b).\n(b) + (c) = 3\n(2) × 3 = 6']);
  const result = ask('S2 第6题第二问')!;
  expect(result.citations).toEqual([]);
  expect(result.reviewFocus ?? []).toEqual([]);
});

it('跨过长篇前问定位目标，续页无重复小问标记也能连读，题面不暴露解法页', () => {
  const { ask } = fixture([
    'Problem 6 [20 points]\nGiven x = 5.\n(a) Give your answer.\n' +
      'OTHER_WORK '.repeat(1500) +
      '\n(c) Find the area.',
    'Problem 6 (continued)\n(c) Method 1. Multiply.',
    'Problem 6 (continued)\nMethod 2. Add.',
    'Problem 6 (continued)\nMethod 3. Draw.\nProblem 7\nAFTER',
  ]);
  const full = ask('S2 Question 6(c)', undefined, false, 800)!;
  expect(full.promptText).toContain('Find the area.');
  expect(full.promptText.match(/Method \d/g)).toEqual(['Method 1', 'Method 2', 'Method 3']);
  expect(full.promptText).not.toMatch(/OTHER_WORK|AFTER/);
  const raw = ask('只看原题', full.reviewFocus, true)!;
  expect(raw.promptText).toContain('Find the area.');
  expect(raw.citations.map((c) => c.tag)).toEqual(['S2:p1']);
  expect(JSON.stringify(raw)).not.toMatch(/OTHER_WORK|Method|AFTER/);
});

it('换到同卷另一道题后，字母指代印刷数字；追问整题解除小问限制', () => {
  const { ask } = fixture([...paper, '## 第3题 共用条件。\n（1）甲问。\n（2）乙问。\n（3）丙问。\n答案：密答。']);
  const earlier = ask('讲 S2 Problem 6')!;
  const second = ask('Question 3(b)', earlier.reviewFocus)!;
  expect(second.promptText).toContain('共用条件');
  expect(second.promptText).toContain('乙问');
  expect(second.promptText).not.toMatch(/丙问|密答|pond/);
  const whole = ask('只要第3题的原题', second.reviewFocus, true)!;
  expect(whole.promptText).toContain('丙问');
  expect(whole.promptText).not.toMatch(/密答|pond/);
});

it('空标签或仅能送入共用条件时不能留下小问定位', () => {
  for (const text of [
    'Given x.\n(a) Evaluate x.\n(b)\nSolution.',
    'Given ' + 'x '.repeat(600) + '\n(b) Evaluate x.',
  ]) {
    const { ask } = fixture(['Question 3\n' + text]);
    const result = ask('S2 Question 3(b)', undefined, false, 500)!;
    expect(result.reviewFocus ?? []).toEqual([]);
    expect(result.locationNotes?.length).toBeGreaterThan(0);
  }
});

it('连续问卷上最后一种解法不必补题号或“怎么算”，换卷同题只读新卷', () => {
  const { docs, reader, ask } = fixture();
  const previous = ask('讲 S2 第6题')!;
  const follow = ask('第三问呢？按试卷给的解法讲讲', previous.reviewFocus)!;
  expect(follow.reviewFocus).toMatchObject([{ number: 6, part: '3' }]);
  for (const text of ['用最后一种方法', '只讲最后一种解法', 'the last method']) {
    const last = ask(text, follow.reviewFocus)!;
    expect(last.promptText).toContain('Method 3');
    expect(last.promptText).not.toMatch(/Method [12]|OTHER_SOURCE/);
    expect(last.reviewFocus).toMatchObject([{ number: 6, part: '3' }]);
  }
  expect(ask('按卷上答案讲讲', follow.reviewFocus)!.promptText).toContain('Method 1');
  expect(ask('换成 Spring Exam 的同一题', follow.reviewFocus)!.promptText).toContain('OTHER_SOURCE');
  const blocked = explicitDocumentRequest(docs, '第二问呢', 3000, reader, undefined, false, undefined, {
    priorFocus: follow.reviewFocus,
    restricted: true,
    refs: ['Spring Exam'],
  });
  expect(blocked?.citations).toEqual([]);
});
