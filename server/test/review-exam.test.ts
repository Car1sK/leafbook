import { BookStore } from '../src/storage/book-store.js';
import { buildOutlinePrompt } from '../src/ai/prompts.js';
import { compileReviewPlan } from '../src/ai/review-plan.js';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { dirname, join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { outlineSnapshot } from '../src/outline-snapshot.js';
import { reviewInventory } from '../src/ai/review-materials.js';
import { tmpdir } from 'node:os';

const material = (title: string, content: string) => ({ title, kind: 'file' as const, content });
const stats = [
  material('统计学教材', '# 完整目录\n参数估计、回归、时间序列\n' + '教材附录与拓展。'.repeat(3800)),
  material(
    '样卷',
    '<!-- page:1 -->\n## Question 1\nFor paired data, test the mean of differences.\n<!-- page:2 -->\n## Question 2\nChoose a confidence interval for a population proportion.',
  ),
  material(
    '样卷（副本）',
    '<!-- page:1 -->\n## Question 1\nFor paired data, test the mean of differences.\n<!-- page:2 -->\n## Question 2\nChoose a confidence interval for a population proportion.',
  ),
  material('反馈', '散文开场\n考试范围：\n1. 配对检验\n2. 比例区间估计\n不考：回归分析。\n考试时间与考场另行通知。'),
];

describe('复习档按应试任务规划', () => {
  it('从原文提取有编号的考点、排除项和题干，保留资料编号，重复卷不重复计权', () => {
    const plan = buildOutlinePrompt({ title: '按 S4 备考，结合 S2 样卷', learningMode: 'review', sources: stats });
    const text = plan.messages.map(m => m.content).join('\n');
    expect(text).toContain('K1 · S4 · 配对检验');
    expect(text).toContain('K2 · S4 · 比例区间估计');
    expect(text).not.toContain('K3 ·');
    expect(text).toContain('排除 · S4 · 回归分析');
    expect(text).toContain('For paired data');
    expect(text).toContain('S3 与 S2 内容相同');
    expect(text.match(/For paired data/g)).toHaveLength(1);
    expect(plan.instructions).not.toMatch(/3 到 12 章|教材与学习路径|逐份.*写入/);
    expect(plan.instructions).toContain('同一解法');
  });
});

it('把同法重复、遗漏、排除及伪造编号同时交给规划器，不能覆盖成十几章或丢掉尾部要求', () => {
  const source = reviewInventory({ title: '统计备考，以 S4 为准，结合 S2', sources: stats });
  const methods = [
    { name: '配对检验', scope: ['K1'], queries: ['paired data', 'Question 1'], sourceRefs: ['S3', 'S99'] },
  ];
  const plan = compileReviewPlan(source, {
    chapters: [
      { title: '从差值判断', methods },
      { title: '配对重复训练', methods },
      { title: '回归分析', methods: [{ name: '回归分析', scope: ['K2'] }] },
      { title: '题外的历史介绍', methods: [{ name: '数学史' }] },
    ],
  });
  expect(plan.chapters.map(c => c.title)).toEqual(['从差值判断', '比例区间估计']);
  expect(plan.chapters[0]?.review?.methods).toHaveLength(1);
  for (const chapter of plan.chapters) {
    expect(chapter.sourceRefs).toContain('S4');
    expect(chapter.sourceRefs).toContain('S2');
    expect(chapter.sourceRefs).not.toContain('S99');
    expect(chapter.sourceRefs).not.toContain('S3');
  }
  expect(plan.chapters[1]?.review?.methods[0]?.scope).toEqual(['比例区间估计']);
});

it('考试内容决定粒度，没有三章下限；同一作答方法可承担多个范围要求', () => {
  const source = reviewInventory({
    title: '史料辨析',
    sources: [material('考试范围', '1. 证据可靠性\n2. 证据局限')],
  });
  const plan = compileReviewPlan(source, {
    chapters: [
      { title: '评价史料', methods: [{ name: '从立场评价史料', scope: ['K1', 'K2'], queries: ['叙述者背景'] }] },
    ],
  });
  expect(plan.chapters).toHaveLength(1);
  expect(plan.chapters[0]?.review?.methods[0]?.scope).toEqual(['证据可靠性', '证据局限']);
});

async function exercise(
  replies: string[],
  test: (s: {
    store: BookStore;
    prompts: string[];
    post: (path: string, body?: object) => Promise<any>;
  }) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'study-exam-'));
  const store = new BookStore(dir);
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    const origin = 'http://127.0.0.1:' + address.port;
    const prompts: string[] = [];
    const aiProvider = {
      async streamText(p: any) {
        // These tests isolate planning, structural checks and repair from the separate assessor.
        if (p.instructions.startsWith('独立审校正文')) {
          const { items } = JSON.parse(p.messages[0].content);
          return { text: JSON.stringify(items.map(({ id }: { id: string }) => ({ id, status: 'clear', reason: '测试样例符合原文。' }))), providerUsed: 'api-key', modelUsed: 'mock' };
        }
        prompts.push(p.instructions + '\n' + p.messages.map((m: any) => m.content).join('\n'));
        const text = replies.shift();
        if (text === undefined) throw new Error('非预期的额外请求');
        p.onDelta?.(text);
        return { text, providerUsed: 'api-key', modelUsed: 'test' };
      },
    };
    server.on(
      'request',
      createApp({ bookStore: store, aiProvider, port: address.port } as unknown as CreateAppOptions),
    );
    const post = async (path: string, body: object = {}) => {
      const res = await fetch(origin + '/api/books' + path, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.text();
      if (!res.ok) throw Error(data);
      return res.headers.get('content-type')?.includes('event-stream')
        ? data
            .split('\n\n')
            .filter(x => x.startsWith('data: '))
            .map(x => JSON.parse(x.slice(6)))
        : JSON.parse(data);
    };
    await test({ store, prompts, post });
  } finally {
    server.closeAllConnections();
    server.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}
const statsPlan = JSON.stringify({
  chapters: [
    {
      title: '选检验',
      methods: [{ name: '配对检验', scope: ['K1'], queries: ['paired data', 'Question 1'], sourceRefs: ['S2'] }],
    },
    {
      title: '估比例',
      methods: [
        { name: '比例区间估计', scope: ['K2'], queries: ['population proportion', 'Question 2'], sourceRefs: ['S2'] },
      ],
    },
  ],
});

it('上传草稿、自动规划、导出及恢复保留方法与原资料的稳定关联，原文不随书下发', async () => {
  await exercise([statsPlan], async ({ store, prompts, post }) => {
    let draftId: string | undefined;
    const sourceIds: string[] = [];
    for (const src of stats) {
      const draft = await store.stageSource(draftId, src);
      draftId = draft.draftId;
      sourceIds.push(draft.source.id);
    }
    const { book } = await post('/generate-outline', {
      learningMode: 'review',
      title: '样卷 S2，以 S4 的要求为准',
      sourceDraft: { id: draftId, sourceIds },
    });
    expect(prompts[0]).toContain('K2 · S4 · 比例区间估计');
    expect(book.sources[3]).not.toHaveProperty('content');
    expect(book.chapters[0].outline.review).toMatchObject({
      scopeSourceIds: [sourceIds[3]],
      methods: [{ name: '配对检验', sourceIds: [sourceIds[1]] }],
    });
    const restored = await store.restoreBackup(await store.exportBackup(book.id));
    expect(restored.chapters[0]!.outline).toEqual(book.chapters[0].outline);
    await store.deleteBookSource(restored.id, sourceIds[1]!);
    const saved = await store.getBook(restored.id);
    expect(saved!.chapters[0]!.outline!.review!.methods[0]!.sourceIds).toEqual([]);
    expect((await store.exportBackup(restored.id))!.chapters[0]!.outline!.review!.scopeSourceIds).toEqual([
      sourceIds[3],
    ]);
  });
});

it('大书挤占、同卷多份、早晚考点中英混排，仍要找到每种题的例题和评分依据', async () => {
  await exercise([], async ({ store }) => {
    const long = Array.from(
      { length: 170 },
      (_, i) => '<!-- page:' + (i + 1) + ' -->\n# 配对检验\n' + 'paired data 背景史料。'.repeat(55),
    ).join('\n');
    const question =
      '<!-- page:40 -->\n## Question 1\nFor paired data, decide how to compute a difference.\n<!-- page:41 -->\n## Question 2\nFor a population proportion, estimate a confidence interval.';
    const book = await store.createBook({
      title: '统计复习',
      learningMode: 'review',
      overview: '',
      sources: [
        material('教材', long),
        material('考纲', '考试范围：配对检验、比例区间估计。不考：回归分析。'),
        material('样卷', question),
        material('样卷副本', question),
        material('笔记', '回归分析的定义，拓展时阅读。'),
        material(
          '评分标准',
          '<!-- page:8 -->\n配对检验先对同一对象取差，再对差样本计算平均数。\n<!-- page:9 -->\n比例区间估计需要核查样本的成功和失败次数。',
        ),
      ],
      chapters: [
        {
          title: '两个常见任务',
          summary: '',
          keyConcepts: [],
          sourceRefs: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'],
          review: {
            scopeSourceIds: ['S2'],
            excluded: ['回归分析'],
            methods: [
              { name: '配对检验', scope: ['配对检验'], queries: ['paired data', 'Question 1'], sourceIds: ['S3'] },
              {
                name: '比例区间估计',
                scope: ['比例区间估计'],
                queries: ['population proportion', 'Question 2'],
                sourceIds: ['S3'],
              },
            ],
          },
        },
      ],
    });
    const view = (await store.getBook(book.id, 'summary'))!,
      ch = view.chapters[0]!;
    const g = await store.groundSources(
      view,
      '配对检验 资料 课堂 材料',
      2900,
      ch.sourceRefs,
      ch.summary,
      ch.outline?.review,
    );
    expect(g.promptText).toContain('同一对象取差');
    expect(g.promptText).toContain('核查样本的成功');
    expect(g.promptText.match(/For paired data/g)).toHaveLength(1);
    expect(g.promptText).toContain('For a population proportion');
    expect(g.promptText).not.toContain('回归分析的定义');
    expect(g.citations.map(c => c.tag)).toEqual(expect.arrayContaining(['S3:p40', 'S3:p41', 'S6:p8', 'S6:p9']));
    expect(g.promptText.length).toBeLessThanOrEqual(2900);
  });
});

const historyInput = {
  learningMode: 'review',
  title: '史料题备考',
  sources: [
    material(
      '试卷',
      '<!-- page:2 -->\nQuestion 1 依据证据可靠性评价回忆录。\n<!-- page:3 -->\nQuestion 2 从立场比较两份证词。',
    ),
    material(
      '评分标准',
      '<!-- page:5 -->\n证据可靠性：成文日期决定回忆偏差风险，应与同期材料交叉核对。\n<!-- page:6 -->\n立场比较：从叙述者的受益关系解释差异。',
    ),
  ],
};
const historyPlan = JSON.stringify({
  chapters: [
    {
      title: '辨析史料',
      methods: [
        { name: '证据可靠性', sourceRefs: ['S1', 'S2'], queries: ['回忆录', 'Question 1'] },
        { name: '立场比较', sourceRefs: ['S1', 'S2'], queries: ['叙述者', 'Question 2'] },
      ],
    },
  ],
});
const reliable =
  '### 证据可靠性\n**题目** 仅凭一份回忆录，能判断其中叙述的事情可靠吗？[S1:p2]\n**怎么想** 回忆录靠记忆写成。先标明事情和写作的日期，隔得越久越容易记错。用同期记录交叉核对，意思是找当时留下的独立记录来比对。[S2:p5]\n**卷面答案** 回忆录可能有记忆偏差，需核对成文时间，再用同期记录验证具体细节。';
const stance =
  '### 立场比较\n**题目** 怎么根据叙述人的立场比较两份证词？[S1:p3]\n**怎么想** 立场是叙述人看这件事的角度。先看他会得到或失去什么，就能解释他为什么强调某些细节。[S2:p6]\n**卷面答案** 分别指出两人的利益关系，用材料中的细节说明叙述角度有何不同。';

it.each([
  ['只剩抽象步骤', '### 证据可靠性\n**判断** 评估材料时先判断类型。[S2:p5]\n**作答** 确认问题和思路再进行分析。\n**示范** 回忆录可能有记忆偏差，核实后使用。[S1:p2]\n**易错** 注意分辨。'],
  ['把真题误写成自拟', reliable.replace('**题目** ', '**题目** 自拟。')],
  ['没有解释原理', reliable.replace(/\*\*怎么想\*\*.+/, '**怎么想** 和答案一样。[S2:p5]')],
])('复习按零基础讲清原题和原理再落笔，%s 只补当前题', async (_name, bad) => {
  await exercise([historyPlan, bad + '\n\n' + stance, reliable], async ({ post, prompts }) => {
    const { book } = await post('/generate-outline', historyInput);
    const done = (await post('/' + book.id + '/chapters/' + book.chapters[0].id + '/generate')).at(-1);
    expect(prompts[1]).toContain('零基础');
    expect(prompts[1]).toMatch(/\*\*题目\*\*[\s\S]+\*\*怎么想\*\*[\s\S]+\*\*卷面答案\*\*/);
    expect(prompts[1]).toContain('逐问');
    expect(prompts[1]).not.toContain('作答步骤列出骨架');
    expect(prompts).toHaveLength(3);
    expect(done).toMatchObject({ type: 'done', node: { content: reliable + '\n\n' + stance } });
  });
});

it('续写完成一道题但下一道未通过核对时，保留补写内容和先前存稿', async () => {
  const split = reliable.indexOf('用同期记录');
  await exercise([historyPlan, reliable + '\n\n' + stance, reliable.slice(split) + '\n\n### 立场比较\n仅有标题。', ''],
    async ({ post, store }) => {
      const { book } = await post('/generate-outline', historyInput);
      const cid = book.chapters[0].id;
      const path = '/' + book.id + '/chapters/' + cid;
      const node = (await post(path + '/generate')).at(-1).node;
      const seed = reliable.slice(0, split);
      await store.mutateBook(book.id, b => {
        const ch = b.chapters[0]!;
        ch.status = 'error';
        Object.assign(ch.nodes[node.id]!, {status:'error',content:seed});
      });
      const result = (await post(path + '/nodes/' + node.id + '/retry', {resume:true})).at(-1);
      expect(result.node).toMatchObject({status:'error',version:2});
      expect(result.node.content).toContain(reliable);
      expect(result.node.content).toContain('讲解待核');
      expect((await store.selectAnswerVersion(book.id,cid,node.id,{from:2,version:1})).content).toBe(seed);
    });
});

it('一类题一次读完，只有引用但没有方法的段落须定向补讲，已通过的段落原样保留', async () => {
  const hollow = '### 立场比较\n本节很重要，详见材料。[S1:p3] [S2:p6]';
  await exercise([historyPlan, reliable + '\n\n' + hollow, stance], async ({ post, prompts, store }) => {
    const { book } = await post('/generate-outline', historyInput);
    const path = '/' + book.id + '/chapters/' + book.chapters[0].id;
    const events = await post(path + '/generate');
    expect(prompts[1]).not.toContain('<<<OUTLINE_JSON>>>');
    expect(prompts[1]).not.toContain('1,500');
    expect(prompts).toHaveLength(3);
    expect(prompts[2]).toContain('只修正');
    const done = events.at(-1);
    expect(done).toMatchObject({ type: 'done', node: { content: reliable + '\n\n' + stance, status: 'ready' } });
    expect(done.node.citations.map((c: any) => c.tag)).toEqual(['S1:p2', 'S2:p5', 'S1:p3', 'S2:p6']);
    const saved = (await store.getBook(book.id))!.chapters[0]!;
    expect(saved.outline!.parts).toHaveLength(1);
    expect(saved.nodes[saved.rootNodeId!]!.content).toBe(done.node.content);
  });
});

it('按考试范围选样卷不是新考点，不能盖过原范围；一行并列和中英文排除可识别', () => {
  const plan = reviewInventory({
    ...historyInput,
    title: '按考试范围选样卷复习',
    sources: [
      ...historyInput.sources,
      material('考试范围', '通知第4版\n本次考试范围：\n1. 史料可信度\n2. 立场差异\n不考：作者生平。'),
    ],
  });
  expect(plan.required.map(t => t.label)).toEqual(['史料可信度', '立场差异']);
  expect(plan.excluded.map(t => t.label)).toEqual(['作者生平']);
  const other = reviewInventory({
    title: '以 S2 为准，结合习题',
    sources: [
      material('旧考纲', '考试范围：微积分。'),
      material(
        'Exam topics',
        'Optimization is excluded from the test.\n1. Sampling bias; 2. Residuals\nExam date: Jan 2',
      ),
    ],
  });
  expect(other.required.map(t => t.label)).toEqual(['Sampling bias', 'Residuals']);
  expect(other.excluded.map(t => t.label)).toEqual(['Optimization']);
});

it('定向只考优先，同级材料互斥时把冲突单列，不把缩小的范围悄悄扩回去', () => {
  const docs = [material('考试范围 A', '考试范围：方差、均值。'), material('考试范围 B', '不考：方差。')];
  const ambiguous = reviewInventory({ title: '期末冲刺', sources: docs });
  expect(ambiguous.required.map(t => t.label)).toEqual(['均值']);
  expect(ambiguous.conflicts).toEqual(['方差']);
  const focus = reviewInventory({ title: '基础课备考', focusDirective: '只考：方差。', sources: docs });
  expect(focus.required.map(t => t.label)).toEqual(['方差']);
  expect(focus.excluded).toEqual([]);
  expect(focus.conflicts).toEqual([]);
});

it('大教材中的“不要求”不能自行成为考试范围，模型给出冗长标题时保留完整的短方法名', () => {
  const source = reviewInventory({
    title: '写作课备考',
    sources: [material('长篇教材', '本章不要求记忆作者生平。\n一、诗歌形象\n二、散文结构')],
  });
  expect(source.scopeDocs).toHaveLength(0);
  const plan = compileReviewPlan(source, {
    chapters: [{ title: '史料分析', methods: [{ name: '交叉核对：①' + '不应该出现在目录中的详细解答'.repeat(12) }] }],
  });
  expect(plan.chapters[0]!.review.methods[0]!.name).toBe('交叉核对');
});

it('手写提纲只有部分要点匹配也会补查，保留已找到的原理并拒绝虚构页',async()=>{
  const choice=JSON.stringify({methods:[{task:'T1',name:'动力学',sourceRefs:['S1'],queries:[],pages:[
    {source:'S1',page:2,phrase:'linear momentum'},
    {source:'S1',page:3,phrase:'linear momentum'},
    {source:'S1',page:90,phrase:'invented'}]}]});
  const text='### 动力学\n**题目** 自拟：质量一定时速度变为原来的两倍，动量怎么变？\n**怎么想** 质量一定时，动量与速度成正比，速度加倍，动量随之加倍。[S1:p2]\n**卷面答案** 动量变为原来的两倍。';
  await exercise([choice,text],async({store,post,prompts})=>{
    const b=await store.createBook({title:'复习',learningMode:'review',overview:'',sources:[
      material('力学','<!-- page:1 -->\n速度是位移与所用时间的比值。\n<!-- page:2 -->\nThe linear momentum of an object is the product of its mass and velocity.\n<!-- page:3 -->\nThe angular velocity changes.')],
      chapters:[{title:'动力学',summary:'',keyConcepts:['速度','动量'],sourceRefs:['S1']}]});
    const result=(await post('/'+b.id+'/chapters/'+b.chapters[0]!.id+'/generate')).at(-1);
    expect(prompts[0]).toContain('待查项');
    expect(prompts[1]).toContain('[S1:p1]');
    expect(prompts[1]).toContain('[S1:p2]');
    expect(prompts[1]).not.toContain('[S1:p3]');
    expect(result.outline.review.methods[0].pages).toHaveLength(1);
    expect(result.node.content).toBe(text);
  });
});

it('原题卷生成和重试不要求解答，错号时保留其他原题并可切回旧版',async()=>{
  const lookup=JSON.stringify({methods:[
    {name:'运算一',sourceRefs:['S1'],queries:['Problem 25'],questions:['S1Q1']},
    {name:'运算二',sourceRefs:['S1'],queries:['Problem 26'],questions:['S1Q2']},
  ]});
  const good='### 运算一\n**题目** Calculate the total cost of 35 units. [S1:p19]\n\n### 运算二\n**题目** Find the difference between 50 and 18. [S1:p19]';
  const bad=good.replace('50 and 18','50 and 88');
  await exercise([lookup,good,bad,''],async({store,post,prompts})=>{
    const b=await store.createBook({title:'期末复习',overview:'',learningMode:'review',
      sources:[material('Question Bank','<!-- page:19 -->\n## Problem 25\nCalculate the total cost of 35 units.\n## Problem 26\nFind the difference between 50 and 18.')],
      chapters:[{title:'考前押题卷',summary:'只列出 S1 第25题和第26题的原题题干，不提供答案、解析或提示。',keyConcepts:['运算'],sourceRefs:['S1']}]});
    const url='/'+b.id+'/chapters/'+b.chapters[0]!.id;
    const first=(await post(url+'/generate')).at(-1);
    expect(prompts[0]).toContain('只规划原题试卷');
    expect(prompts[1]).not.toContain('卷面答案');
    expect(first).toMatchObject({type:'done',node:{content:good}});
    const again=(await post(url+'/nodes/'+first.node.id+'/retry')).at(-1);
    expect(again.node.version).toBe(2);
    expect(again.node.content).toContain('total cost of 35 units');
    expect(again.node.content).not.toContain('50 and 88');
    expect(again.node.content).toContain('材料缺口');
    const old=await store.selectAnswerVersion(b.id,b.chapters[0]!.id,first.node.id,{from:2,version:1});
    expect(old.content).toBe(good);
  });
});

it('同章同一份原题的不同步骤合讲，保留全部检索依据，不并同页另一题或另一套同号题',()=>{
  const inventory=reviewInventory({title:'演练',sources:[
    material('A','<!-- page:1 -->\n## Exercice 5\nFirst part and second part.\n## Exercice 6\nOther part.'),
    material('B','<!-- page:1 -->\n## Exercice 5\nA different measurement.'),
    material('C','Definitions for the second part.'),
  ]});
  const plan=compileReviewPlan(inventory,{chapters:[{title:'测量',methods:[
    {name:'确定样本量',sourceRefs:['S1'],questions:['S1Q1'],queries:['first part']},
    {name:'换算结果',sourceRefs:['S1','S3'],questions:['S1Q1'],queries:['second part']},
    {name:'测量误差',sourceRefs:['S1'],questions:['S1Q2'],queries:['other part']},
    {name:'校准仪器',sourceRefs:['S2'],questions:['S2Q1'],queries:['measurement']},
  ]}]});
  const methods=plan.chapters[0]!.review.methods;
  expect(methods).toHaveLength(3);
  expect(methods[0]?.name).toMatch(/确定样本量.*换算结果/);
  expect(methods[0]?.queries).toEqual(['first part','second part']);
  expect(methods[0]?.sourceIds).toEqual(['S1','S3']);
  expect(methods[0]?.questions).toHaveLength(1);
  expect(methods[1]?.questions?.[0]?.label).toBe('Exercice 6');
  expect(methods[2]?.questions?.[0]?.sourceId).toBe('S2');
});

it('为第二个考法补查资料，不得因为共用关键词而换掉首轮已经选中的第一题',async()=>{
  const suggestion=JSON.stringify({methods:[{task:'T2',name:'求标准差',sourceRefs:['S1'],queries:['standard deviation']}]});
  const lesson='### 求平均值\n**题目** 求 1 和 3 的平均数。[S1:p1]\n**怎么想** 两数先相加得到四，然后把总和平均分成两份，得到二。\n**卷面答案** 2\n\n### 求标准差\n**题目** 已知平均数为 8，求总体的标准差。[S1:p2]\n**怎么想** 先求每个观测值与平均数的差，再将差平方并取平均，最后开方。\n**卷面答案** 还缺观测值。';
  await exercise([suggestion,lesson,lesson],async({store,post,prompts})=>{
    const b=await store.createBook({title:'期末',overview:'',learningMode:'review',
      sources:[material('试卷','<!-- page:1 -->\nQuestion 1 Calculate the average of 1, 3.\n<!-- page:2 -->\nQuestion 2 The average is 8. Calculate the standard deviation of the population.')],
      chapters:[{title:'统计',summary:'',keyConcepts:[],sourceRefs:['S1'],
        review:{scopeSourceIds:[],excluded:[],restricted:true,methods:[
          {name:'求平均值',sourceIds:['S1'],scope:[],queries:['average']},
          {name:'求标准差',sourceIds:['S1'],scope:[],queries:['标准差']},
        ]}}]});
    const last=(await post('/'+b.id+'/chapters/'+b.chapters[0]!.id+'/generate')).at(-1);
    expect(prompts[1]).toContain('题目位置：[S1:p1]。');
    expect(prompts[1]).toContain('题目位置：[S1:p2]。');
    expect(last.node.content).toBe(lesson);
    const next=(await post('/'+b.id+'/chapters/'+b.chapters[0]!.id+'/generate',{regenerate:true})).at(-1);
    expect(prompts[2]).toContain('题目位置：[S1:p1]。');
    expect(next.node.content).toBe(lesson);
  });
});

it('未指定资料的章节补查后仍可备份恢复，检索不会静默收窄以后的选材范围',async()=>{
  const lookup = JSON.stringify({methods:[{name:'比较浓度',sourceRefs:['S1'],queries:['concentration']}]});
  const answer='### 比较浓度\n**题目** 自拟：两种溶液如何比较浓度？\n**怎么想** 取同样多的溶液来比较，含溶质更多的浓度就更高。[S1:p1]\n**卷面答案** 比较相同体积的溶液中溶质的量。';
  await exercise([lookup,answer],async({store,post})=>{
    const b=await store.createBook({title:'复习',overview:'',learningMode:'review',
      sources:[material('Lecture','<!-- page:1 -->\nConcentration measures the amount of solute per unit volume.')],
      chapters:[{title:'溶液',summary:'比较浓度',keyConcepts:['比较浓度']}]});
    const r=(await post('/'+b.id+'/chapters/'+b.chapters[0]!.id+'/generate')).at(-1);
    expect(r).toMatchObject({type:'done',node:{content:answer}});
    const copy=await store.restoreBackup(await store.exportBackup(b.id));
    expect(copy.chapters[0]!.sourceRefs).toEqual(b.chapters[0]!.sourceRefs);
  });
});

it.each([true,false])('不完整的推导不误保留偷换数据，也不会因缺引文和子标题丢掉原有推导，数据错误为 %s',async changed=>{
  const plan=JSON.stringify({chapters:[{title:'序列',methods:[
    {name:'中位数',queries:['Question 1'],questions:['S1Q1'],sourceRefs:['S1']}]}]});
  const inputs=changed?'[7,8,9]':'[1,4,5]';
  const incomplete='### 中位数\n**题目** 给定数组 '+inputs+'，求中位数。'+(changed?'[S1:p2]':'\n### 分析过程')+
    '\n**怎么想** 先将数值排好，再取最中间的一项。';
  await exercise([plan,incomplete,''],async({post})=>{
    const {book}=await post('/generate-outline',{title:'统计',learningMode:'review',
      sources:[material('试卷','<!-- page:2 -->\n## Question 1\n求数组 [1,4,5] 的中位数。')]});
    const r=(await post('/'+book.id+'/chapters/'+book.chapters[0].id+'/generate')).at(-1);
    expect(r.node.status).toEqual('error');
    expect(r.node.content).toContain('讲解待核');
    if(changed) expect(r.node.content).not.toContain(inputs);
    else expect(r.node.content).toContain('先将数值排好');
  });
});

it('部分考法缺资料只补缺项，模型可点读中段原页与后续讲解，保留其他依据及绑定范围',async()=>{
  const deck=Array.from({length:160},(_,i)=>'<!-- page:'+(i+1)+' -->\n'+
    (i===92?'## Coastal tides\nA tidal bulge follows gravitational attraction.':
      i===93?'## Coastal tides\nThe other side faces away from the Moon.':
        '## Introduction\n'+'The fundamentals of geography and atmospheric processes. '.repeat(4))).join('\n');
  const choice=JSON.stringify({methods:[
    {name:'比较气温',task:'T1',sourceRefs:['S3'],queries:['wrong target']},
    {name:'解释潮汐',task:'T2',sourceRefs:['S2'],queries:[],pages:[
      {source:'S2',page:93,phrase:'tidal bulge'},{source:'S3',page:2,phrase:'wrong target'},
      {source:'S2',page:157,phrase:'a made-up phrase'}]},
  ]});
  const text='### 比较气温\n**题目** 自拟：怎样比较气温？\n**怎么想** 同一时刻测量温度，要先选用相同温标再比较大小。[S1:p5]\n**卷面答案** 先统一温标。\n\n### 解释潮汐\n**题目** 自拟：海水为什么会涨落？\n**怎么想** 月球引力作用于海水，海水会在朝向月球的一侧隆起。[S2:p93]\n**卷面答案** 月球引力导致潮汐。';
  await exercise([choice,text,text],async({store,post,prompts})=>{
    const b=await store.createBook({title:'地理',overview:'',learningMode:'review',
      sources:[material('笔记','<!-- page:5 -->\n比较气温要先统一温标。'),material('Lecture',deck),material('其他资料','wrong target')],
      chapters:[{title:'自然地理',summary:'两种方法',keyConcepts:[],sourceRefs:['S1','S2'],
        review:{scopeSourceIds:[],excluded:[],restricted:true,methods:[
          {name:'比较气温',sourceIds:['S1'],scope:[],queries:['统一温标']},
          {name:'解释潮汐',sourceIds:['S2'],scope:['潮汐'],queries:['月球的引力']},
        ]}}]});
    const path='/'+b.id+'/chapters/'+b.chapters[0]!.id+'/generate';
    const last=(await post(path)).at(-1);
    expect(prompts[0]).toContain('T2');
    expect(prompts[0]).not.toContain('wrong target');
    expect(prompts[1]).toContain('[S1:p5]');
    expect(prompts[1]).toContain('[S2:p93]');
    expect(prompts[1]).toContain('[S2:p94]');
    expect(prompts[1]).not.toContain('[S2:p157]');
    expect(last).toMatchObject({type:'done',node:{content:text}});
    expect(last.outline.review.methods[0].queries).toEqual(['统一温标']);
    expect(last.outline.review.methods[1].scope).toEqual(['潮汐']);
    expect((await post(path,{regenerate:true})).at(-1).node.content).toBe(text);
    expect(prompts.length).toEqual(3);
    const restored=await store.restoreBackup(await store.exportBackup(b.id));
    expect(restored.chapters[0]!.outline!.review!.methods[1]!.pages).toHaveLength(1);
  });
});

it('旧版只有缺口，核对最后一个考法失败时，重启后仍能读到本轮正文和旧版',async()=>{
  const lookup=JSON.stringify({methods:[
    {name:'区分私人成本',sourceRefs:['S1'],queries:['private cost']},
    {name:'外部成本与收益的均衡、福利损失及税补计算',sourceRefs:['S1'],queries:['welfare loss']},
  ]});
  const lesson='### 区分私人成本\n**题目** 自拟：卖家自己为生产支付的原料费属于什么成本？\n**怎么想** 卖家直接支付了原料费，这笔钱由卖家承担，所以属于私人成本。[S1:p1]\n**卷面答案** 原料费属于私人成本。';
  await exercise(['{"methods":[]}',lookup,lesson,''],async({store,post})=>{
    const b=await store.createBook({title:'复习',overview:'',learningMode:'review',
      sources:[material('Lecture','<!-- page:1 -->\nA private cost is paid by the producer.\n<!-- page:2 -->\nWelfare loss depends on the deviation from efficient quantity.')],
      chapters:[{title:'外部性',summary:'税补计算',keyConcepts:['外部性'],sourceRefs:['S1']}]});
    const cid=b.chapters[0]!.id;
    const url='/'+b.id+'/chapters/'+cid;
    const first=(await post(url+'/generate')).at(-1).node;
    expect(first.content).toContain('材料缺口');
    const last=(await post(url+'/nodes/'+first.id+'/retry')).at(-1);
    expect(last.node).toMatchObject({version:2,status:'error'});
    expect(last.message).toContain('已保存本次讲解');
    expect(last.message).not.toContain('已保留原稿。');
    const path=store.dbPath;
    store.close();
    const reopened=new BookStore(dirname(path));
    try{
      const current=(await reopened.getBook(b.id))!.chapters[0]!.nodes[first.id]!;
      expect(current.content).toContain(lesson);
      expect(current.content).toContain('**讲解待核**');
      expect((await reopened.selectAnswerVersion(b.id,cid,first.id,{from:2,version:1})).content).toBe(first.content);
      expect((await reopened.selectAnswerVersion(b.id,cid,first.id,{from:1,version:2})).content).toBe(current.content);
    }finally{reopened.close();}
  });
});

it('异语原题重生成与重试保留原文、目标和引用，旧版仍可切回', async () => {
  const goal = '我没有基础，讲解用中文，答卷用日语。';
  const question = 'Question 1 ¿Basta un testimonio indirecto para confirmar el hecho? Justifique.';
  const lesson = [
    '### 辨析证词',
    '**题目** 只凭间接证词（testimonio indirecto）就能认定事实吗？说明理由。[S1:p8]',
    '**怎么想** 间接证词是转述，转述者并未亲历，核实要找到独立证据。',
    '**卷面答案** 伝聞だけでは事実を確認できない。独立した裏付けが必要である。',
  ].join('\n');
  const revision = lesson.replace('并未亲历', '没有直接观察到事件');
  await exercise([lesson, revision, lesson], async ({ store, post, prompts }) => {
    const book = await store.createBook({
      title: '辨析证词', goal, learningMode: 'review', overview: '',
      sources: [material('试卷', '<!-- page:8 -->\n' + question)],
      chapters: [{ title: '辨析证词', summary: '', keyConcepts: [], sourceRefs: ['S1'],
        review: { scopeSourceIds: [], excluded: [], methods: [
          { name: '辨析证词', sourceIds: ['S1'], scope: [], queries: ['testimonio indirecto'] },
        ] } }],
    });
    const chapter = book.chapters[0]!;
    const path = '/' + book.id + '/chapters/' + chapter.id;
    const first = (await post(path + '/generate')).at(-1).node;
    const second = (await post(path + '/generate', { regenerate: true })).at(-1).node;
    const third = (await post(path + '/nodes/' + first.id + '/retry')).at(-1).node;
    expect(prompts).toHaveLength(3);
    for (const prompt of prompts) {
      expect(prompt).toContain(goal);
      expect(prompt).toContain(question);
      expect(prompt).toMatch(/讲解默认用简体中文.*答卷.*指定语言/);
    }
    expect([first.content, second.content, third.content]).toEqual([lesson, revision, lesson]);
    expect(third.citations).toMatchObject([{ tag: 'S1:p8', snippet: question }]);
    const restored = await store.selectAnswerVersion(book.id, chapter.id, first.id, { from: 3, version: 2 });
    expect(restored.content).toBe(revision);
  });
});

it('重生成只有一项缺失时保存可读新版与部分推导，重开可切换之前的完整答案',async()=>{
  const firstText=reliable+'\n\n'+stance;
  const complete=reliable.replace('记忆写成','个人记忆写成');
  const partial=stance.split('**卷面答案**')[0]!.trim();
  await exercise([historyPlan,firstText,complete+'\n\n'+partial,''],async({post,store})=>{
    const {book}=await post('/generate-outline',historyInput);
    const chapterId=book.chapters[0].id;
    const url='/'+book.id+'/chapters/'+chapterId+'/generate';
    const first=(await post(url)).at(-1).node;
    const result=(await post(url,{regenerate:true})).at(-1);
    expect(result.node).toMatchObject({version:2,status:'error'});
    expect(result.message).not.toContain('已保留原稿。');
    const current=(await store.getBook(book.id))!.chapters[0]!.nodes[first.id]!;
    expect(current.content).toContain(complete);
    expect(current.content).toContain('讲解待核');
    expect(current.content).toContain('立场是叙述人看这件事的角度');
    expect(current.citations?.map(c=>c.pageNum)).toEqual(expect.arrayContaining([2,3,5,6]));
    expect((await store.selectAnswerVersion(book.id,chapterId,first.id,{from:2,version:1})).content).toEqual(first.content);
    expect((await store.selectAnswerVersion(book.id,chapterId,first.id,{from:1,version:2})).content).toEqual(current.content);
  });
});

it('跨题引用、只有标题与原题偷换均不能按完整讲解保存，补正最多一轮', async () => {
  const swapped = reliable.replace('S1:p2', 'S1:p3') + '\n\n' + stance;
  await exercise([historyPlan, swapped, swapped], async ({ post, prompts, store }) => {
    const { book } = await post('/generate-outline', historyInput);
    const path = '/' + book.id + '/chapters/' + book.chapters[0].id;
    const result = (await post(path + '/generate')).at(-1);
    expect(result).toMatchObject({ type: 'error', code: 'review_incomplete' });
    expect(prompts).toHaveLength(3);
    const chapter = (await store.getBook(book.id))!.chapters[0]!;
    expect(chapter.nodes[chapter.rootNodeId!]!.status).toBe('error');
    expect(chapter.nodes[chapter.rootNodeId!]!.citations?.find(c => c.tag === 'S1:p3')?.sourceId).toBe(
      book.sources[0].id,
    );
  });
});

it('只有范围说明或文本提取失败时明示材料缺口，不把自拟题当证据，也不让模型反复补写', async () => {
  await exercise(
    [
      JSON.stringify({ chapters: [{ title: '定额估计', methods: [{ name: '定额估计', scope: ['K1'] }] }] }),
      '### 定额估计\n**判断** 这在资料里面已说过很多次了。\n**作答** 只需要抄题干给的公式即可。\n**示范** 自拟一个根本没有依据的公式。[S1:p123]\n**易错** 记得写答案。',
    ],
    async ({ post, prompts }) => {
      const { book } = await post('/generate-outline', {
        title: '备考',
        learningMode: 'review',
        sources: [
          material('考试范围', '考试范围：定额估计'),
          material('试卷', '<!-- page:7 -->\n# 定额估计\n[本页未提取到文字]'),
        ],
      });
      const events = await post('/' + book.id + '/chapters/' + book.chapters[0].id + '/generate');
      expect(prompts.length).toBeLessThanOrEqual(2);
      const last = events.at(-1);
      expect(last.node.content).toContain('材料缺口');
      expect(last.node.content).not.toContain('没有依据的公式');
      expect(last.node.citations ?? []).toHaveLength(0);
    },
  );
});

it('当只有方法依据时可用明确自拟的示范，来源只标在方法段', async () => {
  const guide = JSON.stringify({
    chapters: [{ title: '论点举证', methods: [{ name: '寻找旁证', queries: ['独立证据'], sourceRefs: ['S1'] }] }],
  });
  const passage =
    '### 寻找旁证\n**题目** 自拟。一份旧账写了交易日期，再找到一份抄件，就能证明日期正确吗？\n**怎么想** 抄件会把原账的错误一并抄走。独立证据指不依赖原账、另有人留下的记录。[S1:L1]\n**卷面答案** 不能。抄件依赖原件，需另找独立记录核对交易日期。';
  await exercise([guide, passage], async ({ post, prompts }) => {
    const { book } = await post('/generate-outline', {
      title: '史料分析',
      learningMode: 'review',
      sources: [material('课堂讲义', '必须通过独立证据核对一份孤立的记录，抄件不算独立证据。')],
    });
    const done = (await post('/' + book.id + '/chapters/' + book.chapters[0].id + '/generate')).at(-1);
    expect(done.type).toBe('done');
    expect(done.node.content).toContain('自拟');
    expect(prompts).toHaveLength(2);
  });
});

const conditions = {
  title: '算法考试，按样卷练习',
  learningMode: 'review',
  sources: [
    material('考试范围', '考试范围：边界选择。'),
    material(
      '样卷',
      '<!-- page:4 -->\n## Question 1\nReturn the first element not less than 6.\n<!-- page:5 -->\n## Question 2\nReturn the first element strictly greater than 6.',
    ),
    material('课堂讲义', '<!-- page:10 -->\n边界选择时，不小于保留等号，大于排除等号。'),
  ],
};
const conditionPlan = JSON.stringify({
  chapters: [
    {
      title: '边界选择',
      methods: [
        {
          name: '判断是否保留等号',
          scope: ['K1'],
          queries: ['p.4 Question 1', 'p.5 Question 2', '边界选择'],
          questions: ['S2Q1', 'S2Q2', 'S2Q999'],
          sourceRefs: ['S2', 'S3'],
        },
      ],
    },
  ],
});
it('同类题共用讲解，差一个等号的原题仍能在同一考法中对照，不能只选第一例', async () => {
  const one =
    '### 判断是否保留等号\n**题目** 查找第一个不小于 6 的数，碰到 6 能跳过吗？[S2:p4]\n**怎么想** 不小于就是可以相等，跳过会漏掉最早出现的 6。[S3:p10]\n**卷面答案** 不小于 6 时保留所有等于 6 的位置。[S2:p4]';
  const both = one.replace('位置。[S2:p4]', '位置。[S2:p4] 改为严格大于 6 时跳过所有等于 6 的位置。[S2:p5]');
  await exercise([conditionPlan, one, both], async ({ store, prompts, post }) => {
    const { book } = await post('/generate-outline', conditions);
    expect(prompts[0]).toContain('S2Q2');
    const c = book.chapters[0];
    const method = c.outline.review.methods[0];
    expect(method.questions?.map((r: any) => [r.label, r.pageNum])).toEqual([
      ['Question 1', 4],
      ['Question 2', 5],
    ]);
    const done = (await post('/' + book.id + '/chapters/' + c.id + '/generate')).at(-1);
    expect(prompts[1]).toContain('strictly greater');
    expect(prompts[1]).toContain('not less');
    expect(done.node.content).toContain('[S2:p5]');
    expect(prompts).toHaveLength(3);
    const copy = await store.restoreBackup(await store.exportBackup(book.id));
    expect(copy.chapters[0]!.outline!.review!.methods[0]!.questions).toEqual(method.questions);
    await store.deleteBookSource(copy.id, book.sources[1].id);
    expect((await store.exportBackup(copy.id))!.chapters[0]!.outline!.review!.methods[0]!.questions ?? []).toEqual(
      [],
    );
  });
});

it('范围、原题和讲解同在一份资料也能按页取用，排除说明与正向知识同页不会误杀', async () => {
  const src = material(
    '期末复习题',
    '<!-- page:1 -->\n考试范围：成本比较。\n不考：市场预测。\n<!-- page:2 -->\n## Question 1\n成本比较时甲花了8元，乙花了6元，应选谁？\n<!-- page:3 -->\n# 评分要点\n成本比较要在质量相同的条件下选择支出更低的方案。\n市场预测不考。',
  );
  const inventory = reviewInventory({ title: '按资料备考', sources: [src] });
  expect(inventory.required.map(x => x.label)).toEqual(['成本比较']);
  const plan = compileReviewPlan(inventory, {
    chapters: [
      { title: '成本比较', methods: [{ name: '成本比较', scope: ['K1'], sourceRefs: ['S1'], questions: ['S1Q1'] }] },
    ],
  });
  await exercise([], async ({ store }) => {
    const book = await store.createBook({
      title: '备考',
      learningMode: 'review',
      overview: '',
      chapters: plan.chapters,
      sources: [src],
    });
    const c = book.chapters[0]!;
    const g = await store.groundSources(book, c.title, 4000, c.sourceRefs, c.summary, c.outline?.review);
    expect(g.evidence?.[0]?.examples).toContain('S1:p2');
    expect(g.evidence?.[0]?.support).toContain('S1:p3');
    expect(g.citations.map(c => c.tag)).not.toContain('S1:p1');
    expect(g.promptText).not.toContain('市场预测不考');
    expect(g.promptText).toContain('质量相同');
  });
});

it('手动调整关联资料后，原本计划的题号不误挂到其他文件，重开和备份都有效', async () => {
  await exercise([conditionPlan], async ({ store, post }) => {
    const { book } = await post('/generate-outline', conditions);
    const before = (await store.getBook(book.id))!;
    const c = before.chapters[0]!;
    const s = before.sources![2]!;
    await store.updateOutline(book.id, {
      baseOutline: outlineSnapshot(before),
      chapters: [{ id: c.id, title: '比较条件', summary: '只读讲义', keyConcepts: ['边界选择'], sourceRefs: [s.id] }],
    });
    const next = (await store.getBook(book.id))!.chapters[0]!;
    expect(next.outline?.review?.methods[0]?.questions ?? []).toHaveLength(0);
    expect((await store.exportBackup(book.id))?.chapters[0]?.sourceRefs).toEqual([s.id]);
  });
});

it('范围条目多时不按章数扔掉尾部考点，过长文件中的范围和最后一份评分稿能进规划与选材', async () => {
  await exercise(
    [
      JSON.stringify({
        chapters: [
          {
            title: '规格判据',
            methods: [
              { name: '核对公差', scope: ['K1'], queries: ['公差标准', 'permitted tolerance'], sourceRefs: ['S1'] },
            ],
          },
        ],
      }),
    ],
    async ({ store, prompts, post }) => {
      const sourceIds: string[] = [];
      let draftId: string | undefined;
      for (let i = 1; i <= 300; i++) {
        const source =
          i === 299
            ? material(
                '通知汇编',
                '<!-- page:1 -->\n' +
                  '一般流程和文件介绍。'.repeat(3500) +
                  '\n<!-- page:38 -->\n考试范围：核对公差。\n不考：历次修订。',
              )
            : i === 300
              ? material('评分说明', '<!-- page:73 -->\n公差标准是允许的最大误差，不超过上限判定为合格。')
              : i === 1
                ? material(
                    'Sample quiz',
                    '<!-- page:8 -->\nQuestion 1: For a permitted tolerance of 5, is an error of 4 acceptable?',
                  )
                : material('资料' + i, '课堂其他话题 ' + i + ' 对照备查。');
        const draft = await store.stageSource(draftId, source);
        sourceIds.push(draft.source.id);
        draftId = draft.draftId;
      }
      const { book } = await post('/generate-outline', {
        title: '课程复习',
        learningMode: 'review',
        sourceDraft: { id: draftId, sourceIds },
      });
      expect(prompts[0]).toContain('K1 · S299 · 核对公差');
      expect(prompts[0]).toContain('排除 · S299 · 历次修订');
      const c = book.chapters[0];
      const g = await store.groundSources(book, c.title, 18000, c.sourceRefs, c.summary, c.outline.review);
      expect(g.citations.map(x => x.tag)).toEqual(expect.arrayContaining(['S300:p73', 'S1:p8']));
      expect(g.promptText).toContain('不超过上限');
    },
  );
}, 18000);

it('标签虽然真实，示范却偷换了整道题的输入，不能靠引用标签混过；失败只保留可核对部分', async () => {
  const plan = JSON.stringify({
    chapters: [
      {
        title: '序列处理',
        methods: [{ name: '求中位数', queries: ['求中位数'], questions: ['S1Q1'], sourceRefs: ['S1'] }],
      },
    ],
  });
  const wrong =
    '### 求中位数\n**题目** 给出数组 [7, 8, 9]，求中位数。[S1:p2]\n**怎么想** 中位数是把数据按大小排好后位于正中间的数。三个数已排好序，所以找第二个。\n**卷面答案** 中间位置是第二位，中位数是 8。';
  await exercise([plan, wrong, wrong], async ({ post, prompts }) => {
    const { book } = await post('/generate-outline', {
      title: '统计',
      learningMode: 'review',
      sources: [material('样卷', '<!-- page:2 -->\n## Question 1\n给定数组 [1, 4, 5]，求中位数。')],
    });
    const last = (await post('/' + book.id + '/chapters/' + book.chapters[0].id + '/generate')).at(-1);
    expect(last.code).toBe('review_incomplete');
    expect(prompts).toHaveLength(3);
    expect(last.node.content).not.toContain('[7, 8, 9]');
    expect(last.node.content).toContain('讲解待核');
  });
});

it('主动追问时按本次指定的资料取原题，不被主文限定的考法和来源锁死', async () => {
  await exercise([historyPlan, reliable + '\n\n' + stance, '追问回答'], async ({ post, prompts }) => {
    const { book } = await post('/generate-outline', {
      ...historyInput,
      sources: [...historyInput.sources, material('补充资料', '冷门术语的特有解释：抄件的系谱。')],
    });
    const path = '/' + book.id + '/chapters/' + book.chapters[0].id;
    const node = (await post(path + '/generate')).at(-1).node;
    await post(path + '/nodes/' + node.id + '/ask', { question: '请按 S3 解释冷门术语', role: 'leaf' });
    expect(prompts[2]).toContain('抄件的系谱');
    expect(prompts[2]).not.toContain('每节 1,500');
  });
});

it('同一通用方法名跨了不同考点时不能吞掉第二项，原题可返回不同出处', () => {
  const inv = reviewInventory({ title: '自测', sources: [material('考试范围', '考试范围：物流成本、边际利润。')] });
  const plan = compileReviewPlan(inv, {
    chapters: [
      { title: '物流成本', methods: [{ name: '列式求解', scope: ['K1'], queries: ['货物运费'] }] },
      { title: '边际利润', methods: [{ name: '列式求解', scope: ['K2'], queries: ['利润变动'] }] },
    ],
  });
  expect(plan.chapters.map(ch => ch.title)).toEqual(['物流成本', '边际利润']);
});

it('多份超长清单仍能看到点名题集的中段题干；不能把引用文件编号当成待讲题目', () => {
  const docs = Array.from({ length: 300 }, (_, i) => material('第' + (i + 1) + '份资料', '读物'.repeat(400)));
  docs[297] = material(
    '期末样卷',
    Array.from(
      { length: 21 },
      (_, i) => '## Question ' + (i + 1) + '\nCaseItem' + (i + 1) + ' expects original reasoning.',
    ).join('\n'),
  );
  docs[298] = material('考纲', '重点考查\n1. 案例推理\n2. 误差识别');
  const inv = reviewInventory({ title: '考试范围以 S299 为准，点名 S298', sources: docs });
  expect(inv.required.map(x => x.label)).toEqual(['案例推理', '误差识别']);
  for (let i = 1; i <= 21; i++) expect(inv.digest).toContain('CaseItem' + i + ' ');
  expect(inv.digest.length).toBeLessThan(65_000);
});

it('相同内容换名后可点名保留其原号，自动补入的资料不能凭排在前面压过用户原件', () => {
  const content = 'Question 1\nFirst find the relevant argument.';
  const inv = reviewInventory({
    title: '采用 S3',
    sources: [
      { ...material('参考链接', content), provenance: 'auto-primary' },
      material('旧样卷', content),
      material('课堂卷', content),
    ],
  });
  const plan = compileReviewPlan(inv, { chapters: [{ title: '读题', sourceRefs: ['S1', 'S2'] }] });
  expect(plan.chapters[0]!.sourceRefs).toEqual(['S3']);
});

it('很多独立范围条目超过旧书架容量时能保留每个考点，不裁掉尾部或重造同法章节', () => {
  const labels = Array.from({ length: 37 }, (_, i) => '考核任务' + (i + 1));
  const inv = reviewInventory({
    title: '专业课考核',
    sources: [material('考试范围', labels.map((v, i) => i + 1 + '. ' + v).join('\n'))],
  });
  const plan = compileReviewPlan(inv, {
    chapters: [{ title: '考核任务1', methods: [{ name: '识别概念', scope: ['K1'] }] }],
  });
  expect(plan.chapters.length).toBeLessThanOrEqual(30);
  expect(new Set(plan.chapters.flatMap(ch => ch.review.methods.flatMap(m => m.scope)))).toEqual(new Set(labels));
});

it('同一考法的原理、评分点与反例可能分在不同资料，短评分表不能挤掉必要条件和解释', async () => {
  await exercise([], async ({ store }) => {
    const src = [
      material('复习卷', '<!-- page:8 -->\n## Question 1\n<!-- page:9 -->\n在什么条件下可以用样本比例估计总体比例？'),
      material('评分细则', '<!-- page:3 -->\n样本比例应写明分子和分母的含义。'),
      material('课堂讲义', '<!-- page:7 -->\n样本比例的定义是成功的个体数除以抽取个体总数。'),
      material('课后纠错', '<!-- page:4 -->\n样本比例的反例：自愿参与的调查存在选择偏差，不能无条件推广。'),
      material('重复讲义', '<!-- page:7 -->\n样本比例的定义是成功的个体数除以抽取个体总数。'),
    ];
    const refs = src.map((_, i) => 'S' + (i + 1));
    const book = await store.createBook({
      title: '统计',
      learningMode: 'review',
      overview: '',
      sources: src,
      chapters: [
        {
          title: '比例',
          summary: '',
          keyConcepts: [],
          sourceRefs: refs,
          review: {
            scopeSourceIds: [],
            excluded: [],
            methods: [
              {
                name: '样本比例',
                scope: [],
                queries: ['样本比例'],
                sourceIds: refs,
                questions: [{ sourceId: 'S1', pageNum: 8, label: 'Question 1' }],
              },
            ],
          },
        },
      ],
    });
    const c = book.chapters[0]!;
    const g = await store.groundSources(book, c.title, 18000, c.sourceRefs, c.summary, c.outline?.review);
    expect(g.citations.map(c => c.tag)).toEqual(
      expect.arrayContaining(['S1:p8', 'S1:p9', 'S2:p3', 'S3:p7', 'S4:p4']),
    );
    expect(g.promptText.match(/成功的个体数/g)).toHaveLength(1);
    expect(g.promptText).toContain('选择偏差');
  });
});

it('“不用逐题”不能触发长讲模式。定向改写未生成考法时，下一次取材和摘要都跟新范围', async () => {
  await exercise([historyPlan, reliable + '\n\n' + stance], async ({ post, store, prompts }) => {
    const { book } = await post('/generate-outline', { ...historyInput, focusDirective: '不用逐题详解，按题型合讲' });
    const c = book.chapters[0];
    const done = (await post('/' + book.id + '/chapters/' + c.id + '/generate')).at(-1);
    expect(prompts[1]).not.toContain('<<<OUTLINE_JSON>>>');
    expect(done.node.content).toContain('立场比较');
    expect(done.outline?.review?.methods).toHaveLength(2);
    const updated = await store.adaptOutlineNonDestructive(book.id, {
      updates: [],
      inserts: [
        { title: '立场比较', keyConcepts: ['证人利益'], summary: '辨析受益群体。', sourceRefs: [book.sources[0].id] },
      ],
    });
    const added = updated.chapters.at(-1)!;
    expect(added.outline?.review?.methods[0]?.name).toBe('立场比较');
    const adapted = await store.adaptOutlineNonDestructive(book.id, {
      updates: [{ id: added.id, title: '证据核对', keyConcepts: ['签收表'] }],
    });
    expect(adapted.chapters.at(-1)?.outline?.review?.methods[0]?.name).toBe('证据核对');
    expect(adapted.chapters[0]!.nodes[done.node.id]!.content).toBe(done.node.content);
  });
});

it('考法合并后仍能取回两个范围项的依据，避免只讲先出现的一项', async () => {
  await exercise([], async ({ store }) => {
    const m = {
      name: '比较两种误差',
      scope: ['抽样误差', '测量误差'],
      queries: ['抽样误差', '测量误差'],
      sourceIds: ['S1'],
    };
    const b = await store.createBook({
      title: '统计学',
      learningMode: 'review',
      overview: '',
      sources: [
        material('讲义', '<!-- page:2 -->\n抽样误差来自随机抽取个体。\n<!-- page:3 -->\n测量误差可能来自仪器偏移。'),
      ],
      chapters: [
        {
          title: '误差',
          summary: '',
          keyConcepts: [],
          sourceRefs: ['S1'],
          review: { scopeSourceIds: [], excluded: [], methods: [m] },
        },
      ],
    });
    const ch = b.chapters[0]!;
    const g = await store.groundSources(b, '比较误差', 18000, ch.sourceRefs, ch.summary, ch.outline?.review);
    expect(g.promptText).toContain('随机抽取个体');
    expect(g.promptText).toContain('仪器偏移');
  });
});

it('同章同名的作答动作按所属范围区分，避免修正后一段覆盖另一段', () => {
  const inv = reviewInventory({ title: '专业课', sources: [material('考纲', '考试范围：采购、营销。')] });
  const plan = compileReviewPlan(inv, {
    chapters: [
      {
        title: '各环节成本',
        methods: [
          { name: '列式计算', scope: ['K1'] },
          { name: '列式计算', scope: ['K2'] },
        ],
      },
    ],
  });
  const names = plan.chapters[0]!.review.methods.map(t => t.name);
  expect(new Set(names).size).toBe(2);
  expect(names.join(' ')).toContain('营销');
});

it.each([
  ['考试范围：方差、均值，回归分析不考', ['方差', '均值'], '回归分析'],
  ['考试范围：方差、均值，但不考回归分析', ['方差', '均值'], '回归分析'],
  ['Exam topics: variance, regression is not tested', ['variance'], 'regression'],
  ['Exam topics: variance, regression is out of scope', ['variance'], 'regression'],
  ['Exam topics: variance, we will not cover regression', ['variance'], 'regression'],
] as const)('同一句正反范围分别识别 %s', (text, include, excluded) => {
  const inv = reviewInventory({ title: '统计', sources: [material('考纲', text)] });
  expect(inv.required.map(x => x.label)).toEqual(include);
  expect(inv.excluded.map(x => x.label)).toEqual([excluded]);
});

it('同题两问有不同答案页时，防止漏掉第二问或只引用第一问', async () => {
  const src = { ...material('Lecture 1', [
    '<!-- page:1 -->', '## 案例', '已知每小时能加工 2 件。做两小时能做几件？若每小时能加工 3 件呢？',
    '<!-- page:2 -->', '做两小时能做几件？', '答案：每小时 2 件，共 4 件。',
    '<!-- page:3 -->', '若每小时能加工 3 件呢？', '答案：每小时 3 件，共 6 件。',
  ].join('\n')), meta: { docFormat: 'pptx', slideCount: 3, pageCount: 3 } };
  const plan = JSON.stringify({ chapters:[{title:'加工',methods:[{name:'计算产量', queries:['每小时'], sourceRefs:['S1'], questions:['S1Q1']}]}] });
  const draft = '### 计算产量\n**题目** 每小时加工 2 件，两小时能产多少件？改为每小时 3 件呢？[S1:p1]\n**怎么想** 两小时是两个一小时，所以把每小时件数加两次。[S1:p2]\n**卷面答案** 第一问共 4 件。';
  const fixed = draft + '第二问共 6 件。[S1:p3]';
  await exercise([plan,draft,fixed], async ({ post, prompts }) => {
    const {book} = await post('/generate-outline', {title:'备考',learningMode:'review',sources:[src]});
    const done = (await post('/' + book.id + '/chapters/' + book.chapters[0].id + '/generate')).at(-1);
    expect(prompts[1]).toContain('与本题接续的答案页：[S1:p2] [S1:p3]');
    expect(prompts[2]).toContain('补上对应的解释与答案页引用');
    expect(done).toMatchObject({type:'done',node:{content:fixed}});
  });
});

it('同页给出答案的无编号题保留为真题，下一页标了不同题号的答案不能串题', async () => {
  const slides = { ...material('Lecture', [
    '<!-- page:1 -->', 'Given an ordered list of [2, 4, 6], what is its median?', 'Answer: 4.',
    '<!-- page:2 -->', '## Question 1', 'For [1, 3, 5], calculate the total.',
    '<!-- page:3 -->', 'Answer: Question 2. A triangle has three sides.',
  ].join('\n')), meta: { docFormat: 'pptx' as const, slideCount: 3 } };
  const inventory = reviewInventory({ title: '计算', sources: [slides] });
  expect(inventory.entries[0]!.questions.map(q => q.pageNum)).toEqual([1, 2]);
  await exercise([], async ({ store }) => {
    const book = await store.createBook({
      title: '计算', learningMode: 'review', overview: '', sources: [slides],
      chapters: [{ title: '统计量', summary: '', keyConcepts: [], sourceRefs: ['S1'],
        review: { scopeSourceIds: [], excluded: [], methods: [
          { name:'找中位数', queries:['median'], sourceIds:['S1'], scope:[] },
          { name:'求和', queries:['Question 1'], sourceIds:['S1'], scope:[] },
        ] } }],
    });
    const ch = book.chapters[0]!;
    const g = await store.groundSources(book, ch.title, 18000, ch.sourceRefs, '', ch.outline?.review);
    expect(g.evidence![0]).toMatchObject({ examples:['S1:p1'], support:['S1:p1'] });
    expect(g.evidence![1]).toMatchObject({ examples:['S1:p2'], support:[], answers:[] });
    expect(g.promptText).not.toContain('triangle');
  });
});

it('有完整原理时数字或选项可以单独作为卷面答案，不能误删整道题', async () => {
  const plan = JSON.stringify({ chapters: [{ title:'求和', methods:[{name:'求和', queries:['Question 1'], sourceRefs:['S1']}] }] });
  const lesson = '### 求和\n**题目** 计算 1 + 2 的值，只填结果。[S1:p1]\n**怎么想** 加法就是把两份合在一起，从 1 开始再数两次就到 3。\n**卷面答案** 3';
  await exercise([plan,lesson], async ({ post }) => {
    const { book } = await post('/generate-outline', { title:'求和', learningMode:'review',
      sources:[material('试卷','<!-- page:1 -->\n## Question 1\n计算 1 + 2 的值，只填结果。')] });
    const done = (await post('/' + book.id + '/chapters/' + book.chapters[0].id + '/generate')).at(-1);
    expect(done).toMatchObject({ type:'done', node:{content:lesson} });
  });
});

it('改成中文提纲后从关联英文资料恢复题目与解答，保留原版且下次复用已核验的计划', async () => {
  const lookup = JSON.stringify({methods:[{name:'比较不同路段的用时',sourceRefs:['S2','S3'],
    queries:['average speed','Problem 1'],questions:['S2Q1','S3Q1'],contrast:null},
    {name:'同一道题换算时间',sourceRefs:['S2'],queries:['time'],questions:['S2Q1']}]});
  const text = '### 比较不同路段的用时\n**题目** 走 6 千米用了两小时，平均速度是多少？[S2:p2]\n**怎么想** 平均速度是平均每小时走多远。把这段路平均分成两份。[S3:p3]\n**卷面答案** 每小时走 3 千米。';
  await exercise([JSON.stringify({methods:[]}), lookup, text, text], async ({store,post,prompts}) => {
    const book = await store.createBook({title:'复习',overview:'',learningMode:'review',
      sources:[material('未关联的讲义','do not submit unrelated notes'),
        material('卷一','<!-- page:1 -->\n## Question Bank\n'+'𝑄'.repeat(80)+'\n<!-- page:2 -->\n## Problem 1\nGiven 6 km in 2 hours, calculate the average speed.'),
        material('卷二','<!-- page:1 -->\n## Worked Solutions\n<!-- page:3 -->\n## Problem 1\nDivide distance by time: 3 km/h.')],
      chapters:[{title:'应用题',summary:'读题',keyConcepts:['单位'],sourceRefs:['S2','S3']}]});
    const c = book.chapters[0]!;
    const base = '/' + book.id + '/chapters/' + c.id;
    const old = (await post(base+'/generate')).at(-1);
    expect(old.node.content).toContain('材料缺口');
    await store.updateOutline(book.id,{baseOutline:outlineSnapshot((await store.getBook(book.id))!),chapters:[{id:c.id,title:'平均速度',summary:'学会计算速度',keyConcepts:['路程','时间'],sourceRefs:c.sourceRefs}]});
    const done = (await post(base+'/parts/part_1/generate',{regenerate:true})).at(-1);
    expect(done).toMatchObject({type:'done',node:{version:2,content:text}});
    expect(prompts[1]).toContain('学会计算速度');
    expect(prompts[1]).toContain('𝑄');
    expect(prompts[1]).not.toMatch(/\p{Cs}/u);
    expect(prompts.join('')).not.toContain('unrelated notes');
    expect(prompts[2]).toContain('题目位置：[S2:p2]。解法依据：[S3:p3]');
    expect(prompts[2]).toContain('与本题接续的答案页：[S3:p3]');
    expect(done.outline.review.methods).toHaveLength(1);
    expect(done.outline.review.methods[0].name).toBe('比较不同路段的用时');
    expect((await post(base+'/generate',{regenerate:true})).at(-1).node.version).toBe(3);
    expect(prompts).toHaveLength(4);
    const restored = await store.restoreBackup(await store.exportBackup(book.id));
    expect(restored.chapters[0]!.outline?.review?.methods[0]?.name).toBe('比较不同路段的用时');
  });
});

it('长课件中文提纲和缺口下的分支都能用中段、末段的英文正文，保留真实页号', async () => {
  const deck = Array.from({length:128}, (_,i) => '<!-- page:'+(i+1)+' -->\n' + (i===64
    ? '## Glacial motion\n## The glacier moves downslope because of gravity.'
    : i===120 ? '## Moraine deposits\n## The final result is a ridge of debris near the glacier.'
    : '## Context '+(i+1)+'\n## '+'Background information and unrelated data. '.repeat(6))).join('\n');
  const lookup = JSON.stringify({methods:[{name:'冰川的运动',sourceRefs:['S2'],queries:['Glacial motion','Moraine deposits']}]});
  const lesson = '### 冰川的运动\n**题目** 自拟，冰川受什么力作用向下运动？\n**怎么想** 冰川受重力作用，沿坡向下运动。[S2:p65]\n**卷面答案** 重力。';
  await exercise(['{"methods":[]}',lookup,'沿坡向下。[S2:p65]',lookup,lesson],async({store,post,prompts})=>{
    const b=await store.createBook({title:'地貌',overview:'',learningMode:'review',
      sources:[material('其它','unrelated private text'),{...material('Lecture',deck),meta:{docFormat:'pptx',slideCount:128}}],
      chapters:[{title:'冰川运动与沉积',summary:'成因与地貌',keyConcepts:['冰川'],sourceRefs:['S2']}]});
    const url='/'+b.id+'/chapters/'+b.chapters[0]!.id;
    const old=(await post(url+'/generate')).at(-1);
    expect(prompts[0]).toContain('Glacial motion');
    expect(prompts[0]).toContain('Moraine deposits');
    expect(old.node.content).toContain('材料缺口');
    await post(url+'/nodes/'+old.node.id+'/ask',{role:'trunk',question:'按对应材料继续讲'});
    const done=(await post(url+'/generate',{regenerate:true})).at(-1);
    for (const p of [prompts[2],prompts[4]]) {
      expect(p).toContain('[S2:p65]');
      expect(p).toContain('[S2:p121]');
      expect(p).toContain('ridge of debris');
    }
    expect(prompts.join('')).not.toContain('unrelated private text');
    expect(done).toMatchObject({type:'done',node:{version:2,content:lesson}});
  });
});

it.each([8,16])('追问仅命中开头一页时仍按本章原文词组补全多处依据，页内重复 %i 次',async(repeats)=>{
  const content=Array.from({length:87},(_,i)=>'<!-- page:'+(i+1)+' -->\n'+(i===13?'## 产量\n产量变化':
    i===76?'## Steady state\nOutput stays constant over time when market demand is constant.':
    i===74?'## Steady state: Setup\nThe input remains fixed.':i===75?'## Steady state':i===77?'## Observation\nThe constant market demand explains the lack of variation.':i===86?'## Declining output\nDecline starts at threshold.':
    '## Slide '+i+'\n'+'Background text. '.repeat(repeats))).join('\n');
  await exercise([],async({store})=>{
    const b=await store.createBook({title:'练习',overview:'',learningMode:'review',sources:[material('Lecture',content)],
      chapters:[{title:'产量',summary:'',keyConcepts:[],sourceRefs:['S1'],review:{scopeSourceIds:[],excluded:[],restricted:true,
        methods:[{name:'趋势',scope:[],queries:['Steady state','Declining output'],sourceIds:['S1']}]}}]});
    const ch=b.chapters[0]!;
    const g=await store.groundSources(b,'产量 讲原题',18000,ch.sourceRefs,'',ch.outline!.review,'讲原题');
    expect(g.citations.map(c=>c.pageNum)).toEqual(expect.arrayContaining([14,76,77,78,87]));
    const main=await store.groundSources(b,ch.title,18000,ch.sourceRefs,'',ch.outline!.review);
    expect(main.evidence![0]!.support).toEqual(expect.arrayContaining(['S1:p75','S1:p77','S1:p78']));
    expect(main.evidence![0]!.support).not.toContain('S1:p76');
    expect(main.evidence![0]!.unreadable).toBe('S1 第 76 页');
  });
});

it('无相关材料时重试不能增加重复缺口版本或改写提纲',async()=>{
  await exercise(['{"methods":[]}', '{"methods":[]}'],async({store,post})=>{
    const b=await store.createBook({title:'复习',overview:'',learningMode:'review',
      sources:[material('Reading','The chapter is about political history.')],
      chapters:[{title:'统计计算',summary:'求平均数',keyConcepts:['平均数'],sourceRefs:['S1']}]});
    const url='/'+b.id+'/chapters/'+b.chapters[0]!.id+'/generate';
    const first=(await post(url)).at(-1);
    expect(first.node.content).toContain('材料缺口');
    const next=(await post(url,{regenerate:true})).at(-1);
    expect(next.type).toBe('error');
    expect(next.node.versionCount).toBeUndefined();
    expect(next.node.content).toBe(first.node.content);
    expect(next.outline).toEqual(first.outline);
    const updated=await store.adaptOutlineNonDestructive(b.id,{updates:[{id:b.chapters[0]!.id,title:'材料分析',keyConcepts:['历史文献']}]});
    const chapter=updated.chapters[0]!;
    expect(chapter.outline?.review?.methods[0]?.name).toBe('材料分析');
    expect(chapter.outline?.parts[0]?.nodeId).toBe(first.node.id);
    expect(chapter.nodes[first.node.id]?.content).toBe(first.node.content);
  });
});

it('合卷中题目之后的答案标题不改变原题身份，明确取消关联时不搜索全书',async()=>{
  await exercise([],async({store})=>{
    const book=await store.createBook({title:'复习',overview:'',learningMode:'review',
      sources:[material('试卷','<!-- page:1 -->\n## Question 1\n已知路程 6 千米，用时 2 小时，求平均速度。\n## 参考答案\n6÷2=3。')],
      chapters:[{title:'速度',summary:'',keyConcepts:['平均速度']}]});
    const guide={scopeSourceIds:[],excluded:[],methods:[{name:'速度',queries:['平均速度'],scope:[],sourceIds:[]}]};
    const g=await store.groundSources(book,'速度',18000,undefined,'',guide);
    expect(g.evidence![0]!.examples).toEqual(['S1:p1']);
    const empty=await store.groundSources(book,'速度',18000,[],'',{...guide,restricted:true});
    expect(empty.citations).toEqual([]);
    const ask=await store.groundSources(book,'平均速度',18000,[],'',{...guide,restricted:true},'请按资料解释');
    expect(ask.citations).toEqual([]);
    const named=await store.groundSources(book,'平均速度',18000,[],'',{...guide,restricted:true},'请按 S1 解释');
    expect(named.citations.map(c=>c.pageNum)).toEqual([1]);
  });
});

it('找到片段但模型确认只有标题时，保留旧版本和可重试的提纲', async () => {
  const lookup = JSON.stringify({methods:[{name:'计算速率',queries:['average speed'],sourceRefs:['S1']}]});
  const gap = '### 计算速率\n**材料缺口** 仅有平均速度的标题与编号，未提供计算所需的路程与时间。';
  await exercise(['{"methods":[]}',lookup,gap],async({store,post})=>{
    const b=await store.createBook({title:'复习',overview:'',learningMode:'review',
      sources:[material('Lecture','Topic list: average speed, page 30.')],
      chapters:[{title:'速度',summary:'求速度',keyConcepts:['速度'],sourceRefs:['S1']}]});
    const url='/'+b.id+'/chapters/'+b.chapters[0]!.id+'/generate';
    const first=(await post(url)).at(-1);
    const next=(await post(url,{regenerate:true})).at(-1);
    expect(next.type).toBe('error');
    expect(next.node.versionCount).toBeUndefined();
    expect(next.outline).toEqual(first.outline);
  });
});

it('课件没有题号时按情境找回题干和后续各问解答，不用其他试卷里的同名概念顶替原题', async () => {
  const slides = {
    ...material('Lecture 1', [
      '<!-- page:1 -->', '## Scheduling: example',
      'You have only one afternoon to run an experiment. You have already reserved the lab.',
      '- You learn that a calibration is required. Should this affect your lab reservation?',
      '- Suppose instead that the lab closes early. Should you keep the reservation?',
      '<!-- page:2 -->', '- You learn that a calibration is required. Should this affect your lab reservation?',
      '  - Answer: Allow an extra hour to calibrate.',
      '<!-- page:3 -->', 'b. Suppose instead that the lab closes early. Should you keep the reservation?',
      'Answer: Reschedule for the next morning.',
      '<!-- page:4 -->', '## Capacity', 'Suppose two machines have 3 and 5 jobs.',
      '- Assume each job takes one hour. Would you switch a job to the other machine? Why?',
      '<!-- page:5 -->', 'Answer:', '- This situation is not at capacity. Both machines can finish within four hours.',
      '<!-- page:6 -->', '## Example 2', 'A bus has a capacity of 40. How many seats are empty?',
      '<!-- page:7 -->', '## 课堂案例', '某实验只有两份样本，若损坏一份，应该如何调整实验方案？',
      '<!-- page:8 -->', '参考答案：保留完好的样本，重新取样后再做对照。',
      '<!-- page:9 -->', '为什么检验很重要？', '1. 明确目标。', '2. 确定步骤。',
    ].join('\n')), origin: 'lab.pptx', meta: { docFormat: 'pptx' as const, slideCount: 9 },
  };
  const sources = [slides, material('样卷', '## Question 8\nWhat is the capacity of a water tank?')];
  const methods = [
    { name: '安排时间', queries: ['Scheduling: example', 'calibration', 'already reserved'], sourceIds: ['S1'], scope: [] },
    { name: '平衡任务', queries: ['Capacity', 'This situation is not at capacity', 'both machines can finish within four hours'], sourceIds: ['S1'], scope: [] },
    { name: '重新取样', queries: ['两份样本'], sourceIds: ['S1'], scope: [] },
  ];
  await exercise([], async ({ store }) => {
    const book = await store.createBook({ title: '实验复习', learningMode: 'review', overview: '', sources,
      chapters: [{ title: '实验问题', summary: '', keyConcepts: [], sourceRefs: ['S1'],
        review: { scopeSourceIds: [], excluded: [], methods } }] });
    const chapter = book.chapters[0]!;
    const g = await store.groundSources(book, chapter.title, 18000, chapter.sourceRefs, '', chapter.outline?.review);
    const [first, second, third] = g.evidence!;
    expect(first!.examples).toEqual(['S1:p1']);
    expect(first!.support.sort()).toEqual(['S1:p2', 'S1:p3']);
    expect(first!.answers).toEqual(['S1:p2', 'S1:p3']);
    expect(second!.examples).toEqual(['S1:p4']);
    expect(second!.support).toEqual(['S1:p5']);
    expect(third!.examples).toEqual(['S1:p7']);
    expect(third!.support).toEqual(['S1:p8']);
    expect(g.promptText).not.toMatch(/water tank|seats are empty/);
    expect(g.promptText).toContain('Reschedule for the next morning');
  });
  const inventory = reviewInventory({ title: '实验复习', sources });
  const questions = inventory.entries[0]!.questions;
  expect(questions.map(q => q.pageNum)).toEqual([1, 4, 6, 7]);
  expect(questions[0]!.excerpt).toContain('Should this');
});

it('讲义带编号步骤和设问仍属于依据，同一合卷可以凭原题号和页码定位', async () => {
  const src = material(
    '考试范围和练习',
    '<!-- page:1 -->\n考试范围：查找边界。\n<!-- page:2 -->\n## Question 1\n请判定查找边界。\n<!-- page:5 -->\n# 讲义\n怎样查找边界？\n1. 先求中点。\n2. 比较后缩小区间。',
  );
  const inv = reviewInventory({ title: '备考', sources: [src] });
  const plan = compileReviewPlan(inv, {
    chapters: [
      {
        title: '查找边界',
        sourceRefs: ['S1'],
        methods: [{ name: '查找边界', scope: ['K1'], queries: ['Question 1'] }],
      },
    ],
  });
  expect(plan.chapters[0]!.review.methods[0]!.questions?.[0]?.pageNum).toBe(2);
  await exercise([], async ({ store }) => {
    const book = await store.createBook({
      title: '备考',
      overview: '',
      learningMode: 'review',
      sources: [src],
      chapters: plan.chapters,
    });
    const c = book.chapters[0]!;
    const g = await store.groundSources(book, '查找边界', 18000, c.sourceRefs, c.summary, c.outline?.review);
    expect(g.evidence?.[0]?.support).toContain('S1:p5');
    expect(g.evidence?.[0]?.examples).toEqual(['S1:p2']);
  });
});

it('对比追问保留原题和新文件，变量 s3 与自动附带的标题不会被误作用户指定的资料', async () => {
  await exercise([historyPlan, reliable + '\n\n' + stance, '回答一', '回答二'], async ({ post, prompts }) => {
    const { book } = await post('/generate-outline', {
      ...historyInput,
      sources: [...historyInput.sources, material('证据', '补充档案中的任意特例。')],
    });
    const path = '/' + book.id + '/chapters/' + book.chapters[0].id;
    const node = (await post(path + '/generate')).at(-1).node;
    await post(path + '/nodes/' + node.id + '/ask', { question: '请把本题和 S3 对比', role: 'leaf' });
    await post(path + '/nodes/' + node.id + '/ask', { question: '如何理解变量 s3？', role: 'leaf' });
    expect(prompts[2]).toContain('补充档案中的任意特例');
    for (const turn of prompts.slice(2)) expect(turn).toContain('成文日期决定回忆偏差风险');
    expect(prompts[3]).not.toContain('补充档案中的任意特例');
  });
});

it('深学切复习只在章首重生成成功后替换旧提纲，速查同样使用当前档位', async () => {
  const deep = '<<<OUTLINE_JSON>>>\n' + JSON.stringify({parts:[
    { title:'概念',goal:'先读定义' },{ title:'深入',goal:'再看资料' }
  ]}) + '\n<<<PART_1>>>\n旧版讲解。';
  await exercise([deep,'',reliable,'速查版结论。'],async ({post,prompts,store})=>{
    const book = await store.createBook({ ...historyInput,learningMode:'deep',overview:'',
      chapters:[{title:'证据可靠性',summary:'回忆录',keyConcepts:['证据可靠性'],sourceRefs:['S1','S2']}] });
    const chapter = async () => (await store.getBook(book.id))!.chapters[0]!;
    const path = '/' + book.id + '/chapters/' + book.chapters[0]!.id;
    const node = (await post(path + '/generate')).at(-1).node;
    const original = await chapter();
    expect(original.outline!.parts).toHaveLength(2);
    const retry = path + '/nodes/' + node.id + '/retry';
    await store.setBookLearningMode(book.id,'review');
    const failed = (await post(retry,{regenerate:true})).at(-1);
    expect(failed.type).toBe('error');
    expect((await chapter()).outline).toEqual(original.outline);
    expect((await chapter()).nodes[node.id]!.content).toBe(node.content);
    const review = (await post(retry,{regenerate:true})).at(-1);
    expect(prompts.at(-1)).toContain('卷面答案');
    expect(review).toMatchObject({type:'done',node:{content:reliable,version:2}});
    expect(review.outline.review.methods[0].name).toBe('证据可靠性');
    expect(review.outline.parts[0].nodeId).toBe(node.id);
    await store.setBookLearningMode(book.id,'fast');
    const fast = (await post(retry,{regenerate:true})).at(-1);
    expect(fast).toMatchObject({type:'done',outline:null,node:{version:3,content:'速查版结论。'}});
    expect((await chapter()).outline).toBeUndefined();
  });
});

it('已有材料缺口切到只出题，直接打开或重生成失败都不改写旧提纲', async () => {
  await exercise(['{"methods":[]}'],async ({post,store}) => {
    const book = await store.createBook({title:'试卷',overview:'',learningMode:'deep',goal:'只列出原题，不给答案',
      chapters:[{title:'解题',summary:'材料',keyConcepts:[]}]});
    await store.mutateBook(book.id,b=>{
      const ch = b.chapters[0]!;
      ch.rootNodeId = 'root';
      ch.status = 'ready';
      ch.nodes.root = {id:'root',title:'旧章',content:'**材料缺口** 缺失。',kind:'lecture',parentId:null,
        childrenIds:[],status:'ready',outlinePartId:'old',createdAt:b.createdAt,updatedAt:b.createdAt};
      ch.outline={createdAt:b.createdAt,parts:[{id:'old',index:1,title:'首节',goal:'入门',nodeId:'root'},
        {id:'next',index:2,title:'深入',goal:'应用'}]};
    });
    await store.setBookLearningMode(book.id,'review');
    const chapter = async () => (await store.getBook(book.id))!.chapters[0]!;
    const original = await chapter();
    const path = '/' + book.id + '/chapters/' + original.id + '/generate';
    expect((await post(path)).chapter.outline).toEqual(original.outline);
    expect((await post(path,{regenerate:true})).at(-1).type).toBe('error');
    expect((await chapter()).outline).toEqual(original.outline);
    expect((await chapter()).nodes.root).toEqual(original.nodes.root);
  });
});

it('切换到深学后明确重生成会换掉旧复习模板，失败却不能提前改写原计划', async () => {
  const text =
    '<<<OUTLINE_JSON>>>\n' +
    JSON.stringify({
      parts: [
        { title: '第一部分', goal: '初步学习' },
        { title: '第二部分', goal: '进阶练习' },
      ],
    }) +
    '\n<<<PART_1>>>\n深学第一部分内容。';
  await exercise([historyPlan, reliable + '\n\n' + stance, '', text], async ({ post, prompts, store }) => {
    const { book } = await post('/generate-outline', historyInput);
    const path = '/' + book.id + '/chapters/' + book.chapters[0].id;
    const node = (await post(path + '/generate')).at(-1).node;
    await store.setBookLearningMode(book.id, 'deep');
    const failed = (await post(path + '/generate', { regenerate: true })).at(-1);
    expect(failed.type).toBe('error');
    expect((await store.getBook(book.id))!.chapters[0]!.outline?.review).toBeDefined();
    const done = (await post(path + '/nodes/' + node.id + '/retry')).at(-1);
    expect(prompts.at(-1)).toContain('<<<OUTLINE_JSON>>>');
    expect(done.outline.review).toBeUndefined();
    expect(done.outline.parts).toHaveLength(2);
    expect(done.node.content).toBe('深学第一部分内容。');
    expect(done.node.versionCount).toBe(2);
  });
});

it('讲解内的子标题和行内加粗不改变考法分段', async () => {
  const full = reliable
    .replace('先标明', '先**判断**材料性质，再标明')
    .replace('**卷面答案**', '#### 注意年代\n**卷面答案**');
  await exercise([historyPlan, full + '\n\n' + stance], async ({ post, prompts }) => {
    const { book } = await post('/generate-outline', historyInput);
    const result = (await post('/' + book.id + '/chapters/' + book.chapters[0].id + '/generate')).at(-1);
    expect(prompts).toHaveLength(2);
    expect(result.type).toBe('done');
    expect(result.node.content).toContain('注意年代');
  });
});

it('长文前面的考纲不被后面许多含考试字样的段落挤掉，已有题目标题索引仍保留', async () => {
  await exercise([], async ({ store }) => {
    const long = material(
      '模拟卷',
      [
        '<!-- page:1 -->\n复习范围：原题辨识。\n不考：资料沿革。',
        '<!-- page:2 -->\n## Question 1\n校对题干的原始数据。',
        ...Array.from(
          { length: 42 },
          (_, i) => '<!-- page:' + (3 + i) + ' -->\n# 考试说明归档\n' + '考试日期是预设值。'.repeat(83),
        ),
      ].join('\n'),
    );
    const draft = await store.stageSource(undefined, long);
    const sources = await store.readDraft({ id: draft.draftId, sourceIds: [draft.source.id] }, true);
    const inv = reviewInventory({ title: '读模拟卷', sources });
    expect(inv.required.map(t => t.label)).toContain('原题辨识');
    expect(inv.excluded.map(t => t.label)).toContain('资料沿革');
    expect(inv.digest).toContain('Question 1');
  });
});

it('长卷同一页多个块直接找指定原题，Question 1 不匹配 Question 10', async () => {
  await exercise([], async ({ store }) => {
    const s = material(
      '试卷',
      '<!-- page:6 -->\n## Question 10\n' +
        'unrelated copy '.repeat(105) +
        '\n\n## Question 1\nSole fact at requested location.\n<!-- page:7 -->\n' +
        'extra context. '.repeat(2200),
    );
    const book = await store.createBook({
      title: '课堂复习',
      learningMode: 'review',
      overview: '',
      sources: [s],
      chapters: [
        {
          title: '任务',
          summary: '',
          keyConcepts: [],
          sourceRefs: ['S1'],
          review: {
            scopeSourceIds: [],
            excluded: [],
            methods: [
              {
                name: '指定小题',
                queries: [],
                scope: [],
                sourceIds: ['S1'],
                questions: [{ sourceId: 'S1', label: 'Question 1', pageNum: 6 }],
              },
            ],
          },
        },
      ],
    });
    const c = book.chapters[0]!;
    const g = await store.groundSources(book, '指定小题', 18000, c.sourceRefs, c.summary, c.outline!.review);
    expect(g.promptText).toContain('Sole fact');
    expect(g.promptText).not.toContain('unrelated copy');
  });
});

it('普通问概念不附带整章写作指令，明确补推导只换本次重生成，原版本可取回', async () => {
  const plan =
    '<<<OUTLINE_JSON>>>\n' +
    JSON.stringify({ parts: [{ title: '展开说明', goal: '逐题核对' }] }) +
    '\n<<<PART_1>>>\n展开后的内容。';
  await exercise([historyPlan, reliable + '\n\n' + stance, '简短定义。', plan], async ({ store, post, prompts }) => {
    const { book } = await post('/generate-outline', historyInput);
    const ch = book.chapters[0],
      path = '/' + book.id + '/chapters/' + ch.id;
    const first = (await post(path + '/generate')).at(-1).node;
    await post(path + '/nodes/' + first.id + '/ask', { question: '这个概念是什么？', role: 'leaf' });
    expect(prompts[2]).not.toContain('优先从上传的讲义或样卷选代表题');
    expect(prompts[2]).toContain('只解决这次追问');
    await store.setBookFocusDirective(book.id, '逐题展开推导');
    const done = (await post(path + '/nodes/' + first.id + '/retry')).at(-1);
    expect(done.node.content).toBe('展开后的内容。');
    const old = await store.selectAnswerVersion(book.id, ch.id, first.id, { from: 2, version: 1 });
    expect(old.content).toContain('同期记录交叉核对');
    expect(old.childrenIds.length).toBe(1);
  });
});

it('四组同库对照：原题和评分证据保留，重复导读不消耗复习摘录预算', async () => {
  await exercise([], async ({ store }) => {
    const data = [
      {
        subject: '供需模型',
        task: '均衡价格',
        probe: 'market clearing',
        q: 'Find the market clearing price from quantity demanded and quantity supplied.',
        s: '令供需数量相等再检查两边数量非负。',
      },
      {
        subject: '抽样推断',
        task: '配对检验',
        probe: 'paired observations',
        q: 'For paired observations, which statistic compares the means?',
        s: '先按个体一一作差，再用差值序列估算标准误。',
      },
      {
        subject: '史料分析',
        task: '证言偏差',
        probe: 'witness reliability',
        q: 'Discuss the witness reliability in a retrospective account.',
        s: '识别证人立场，再核对独立同时期记录。',
      },
      {
        subject: '算法设计',
        task: '边界查找',
        probe: 'lower bound',
        q: 'Explain the lower bound index in a sorted array.',
        s: '保留合格位置，继续向左收缩半开区间。',
      },
    ];
    const s = material;
    const notes = Array.from({ length: 297 }, (_, i) => {
      const d = data[i % data.length]!;
      return s(
        '第' + (i + 1) + '讲 ' + d.subject,
        Array.from(
          { length: 9 },
          (_, j) =>
            '<!-- page:' +
            (j + 1) +
            ' -->\n## ' +
            d.subject +
            '课程导读\n' +
            Array(25)
              .fill(d.subject + '课程序言与学术背景，延伸阅读目录及概览。')
              .join('') +
            '\n' +
            i +
            ' / ' +
            j,
        ).join('\n'),
      );
    });
    const others = [
      s('课堂范围', '考试范围：' + data.map(d => d.task).join('、') + '。不考：学术背景。'),
      s(
        '模拟试卷',
        data.map((d, i) => '<!-- page:' + (i + 1) + ' -->\n## Question ' + (i + 1) + '\n' + d.q).join('\n'),
      ),
      s('评分细则', data.map((d, i) => '<!-- page:' + (i + 20) + ' -->\n' + d.task + '：' + d.s).join('\n')),
    ];
    const refs = Array.from({ length: 300 }, (_, i) => 'S' + (i + 1));
    const docs = [...notes, ...others];

    const book = await store.createBook({
      title: '合成材料检索实验',
      learningMode: 'review',
      overview: '',
      sources: docs,
      chapters: data.map((d, i) => ({
        title: d.subject,
        summary: d.task,
        keyConcepts: [d.probe],
        sourceRefs: refs,
        review: {
          scopeSourceIds: ['S298'],
          excluded: ['学术背景'],
          methods: [
            {
              name: d.task,
              scope: [d.task],
              queries: [d.probe, 'Question ' + (i + 1)],
              sourceIds: ['S299', 'S300'],
              questions: [{ sourceId: 'S299', label: 'Question ' + (i + 1), pageNum: i + 1 }],
            },
          ],
        },
      })),
    });
    const view = await store.getBook(book.id, 'summary');

    for (const [i, d] of data.entries()) {
      const ch = view!.chapters[i]!;
      const query = [d.subject, d.task, d.probe, 'Question', i + 1].join(' ');
      const original = await store.groundSources(view!, query, 18000, ch.sourceRefs, ch.summary);
      const selected = await store.groundSources(view!, query, 18000, ch.sourceRefs, ch.summary, ch.outline!.review);
      for (const g of [original, selected]) {
        expect(g.promptText).toContain(d.q);
        expect(g.promptText).toContain(d.s);
        expect(g.citations.map(c => c.tag)).toEqual(
          expect.arrayContaining(['S299:p' + (i + 1), 'S300:p' + (i + 20)]),
        );
      }
      expect(selected.promptText).not.toContain('课程导读');
      expect(selected.excerptChars!).toBeLessThanOrEqual(original.excerptChars!);
    }
  });
}, 15000);
