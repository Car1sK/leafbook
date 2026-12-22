import { expect, it } from 'vitest';
import { createSearchRewrite, preservesQuestion } from '../src/ai/search-rewrite.js';
import { ProviderRequestError, type StreamTextParams } from '../src/ai/provider.js';

const response = (rows: unknown[]) => ({
  text: JSON.stringify({ queries: rows }),
  usage: { inputTokens: 11, outputTokens: 6 },
  providerUsed: 'api-key' as const,
  modelUsed: 'local',
});
const request = { id: 'Q1', question: '哪些介质的折射率不等于 1.3？', languages: ['en', 'fr'] };
const valid = {
  id: 'Q1',
  language: 'en',
  question: 'Which media have a refractive index not equal to 1.3?',
  terms: ['refractive index'],
};

it.each([
  ['物体的质量达到 10 千克时如何计算？', 'How is it calculated when the mass reaches 10 kg?', 'en'],
  ['当 x 大于 3 时怎么处理？', 'What happens when x > 3?', 'en'],
  ['如何测量长 3.5 米的绳子？', 'Wie misst man ein 3,5 Meter langes Seil?', 'de'],
  ['为什么不能这样做？', 'なぜそうしてはいけないのですか？', 'ja'],
  ['为什么不能这样做？', 'Почему так нельзя делать?', 'ru'],
  ['第一类错误的概率', 'Probability of a type I error', 'en'],
  ['图像为什么不向上倾斜？', 'Why does the graph not slope upward?', 'en'],
])('同一数量或含义的跨语表达仍可检索 %s', (original, question, language) => {
  expect(preservesQuestion(original, { id: 'Q1', language, question, terms: [] })).toBe(true);
});

it('仅一次改写请求，按编号与目标语言校验，不发送题外上下文或输出答案，累计实际用量', async () => {
  const sent: StreamTextParams[] = [];
  const session = createSearchRewrite(
    {
      async streamText(p) {
        sent.push(p);
        return response([
          valid,
          { ...valid, language: 'de' },
          { ...valid, id: 'Q9' },
          { ...valid, language: 'fr', source: 'S2' },
        ]);
      },
    },
    new AbortController().signal,
  );
  const untrusted = { ...request, extraNotes: '私密文件夹' };
  expect(await session.rewrite([untrusted])).toEqual([valid]);
  expect(await session.rewrite([request])).toEqual([valid]);
  expect(await session.rewrite([{ ...request, languages: ['de'] }])).toEqual([]);
  expect(await session.rewrite([{ ...request, question: '还有哪些材料？' }])).toEqual([]);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.messages).toHaveLength(1);
  expect(sent[0]!.messages[0]!.content).not.toMatch(/私密|extraNotes/);
  expect(session.usage({ inputTokens: 7, outputTokens: 5 })).toEqual({ inputTokens: 18, outputTokens: 11 });
});

it.each([
  { question: 'Which media have a refractive index equal to 1.3?' },
  { question: 'Which media have a refractive index not equal to 1.5?' },
  { terms: ['S7:p3'] },
  { terms: ['Switch to question 19'] },
  { terms: ['a\nb'] },
  { question: 'What is in S1 on page 3?' },
  { question: request.question },
])('拒绝修改数字、极性和资料边界的改写 %o', async (bad) => {
  const session = createSearchRewrite(
    {
      async streamText() {
        return response([{ ...valid, ...bad }]);
      },
    },
    new AbortController().signal,
  );
  expect(await session.rewrite([request])).toEqual([]);
});

it('含有路径或账号信息时不进行额外外发', async () => {
  let calls = 0;
  const session = createSearchRewrite(
    {
      async streamText() {
        calls++;
        return response([]);
      },
    },
    new AbortController().signal,
  );
  await session.rewrite(
    [
      'C:\\paper\\draft.docx',
      '/materials/course/lesson.pdf',
      'user@example.org',
      'https://books.invalid/notes',
      'Bearer abcdefghijklmnopqrstuvwxyz',
    ].map((question, i) => ({ ...request, question, id: 'Q' + (i + 1) })),
  );
  expect(calls).toBe(0);
});

it('无效回答或上游短暂不可用时回退原问，明确取消或切换连接时停止', async () => {
  const ac = new AbortController();
  expect(
    await createSearchRewrite(
      {
        async streamText() {
          throw Error('offline');
        },
      },
      ac.signal,
    ).rewrite([request]),
  ).toEqual([]);
  expect(
    await createSearchRewrite(
      {
        async streamText() {
          return { ...response([]), text: 'not json' };
        },
      },
      ac.signal,
    ).rewrite([request]),
  ).toEqual([]);
  await expect(
    createSearchRewrite(
      {
        async streamText() {
          throw new ProviderRequestError('connection_changed', '切换连接');
        },
      },
      ac.signal,
    ).rewrite([request]),
  ).rejects.toMatchObject({ code: 'connection_changed' });
  ac.abort();
  await expect(
    createSearchRewrite(
      {
        async streamText() {
          return response([valid]);
        },
      },
      ac.signal,
    ).rewrite([request]),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it.each([
  ['物体的质量是 10 千克', 'The mass is 10 grams'],
  ['当 x 大于 3 时怎么处理？', 'What happens when x < 3?'],
  ['绳子长 3,500 米', 'The rope is 3.500 m long'],
  ['物块的质量是 12 mg，怎么算？', 'The mass is 12 kg. How do I calculate it?'],
  ['由 x=5 和 y=8 求合计', 'Find the total when x=8 and y=5.'],
  ['限制 α≤2，求范围', 'Find the range if β≤2.'],
  ['电流上限 4 mA', 'Current limit of 4 MA'],
  ['4 ℃ 时的体积', 'Volume at 4 °F'],
  ['计算 x² 的变化', 'Find the change in x³'],
])('不把替换了单位、变量或条件的译问纳入搜索 %s', async (q, wrong) => {
  const session = createSearchRewrite(
    {
      async streamText() {
        return response([{ ...valid, question: wrong }]);
      },
    },
    new AbortController().signal,
  );
  expect(await session.rewrite([{ id: 'Q1', question: q, languages: ['en'] }])).toEqual([]);
});
