import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { afterEach, expect, it } from 'vitest';
import { BookStore } from '../src/storage/book-store.js';
import { writingLanguage } from '../src/storage/source-languages.js';
import type { SearchRewrite } from '../src/ai/search-rewrite.js';
import type { Encoder } from '../src/ai/semantic-encoder.js';
import { askedProblems } from '../src/ai/numbered-recall.js';
import { requestedUpload } from '../src/storage/passage-retrieval.js';
import { reviewInventory } from '../src/ai/review-materials.js';

let dir: string;
let store: BookStore;
async function library(chapters: string[], encoder?: Encoder) {
  dir = await mkdtemp(join(tmpdir(), 'leaf-material-'));
  store = new BookStore(dir, encoder);
  return store.createBook({
    title: '地理',
    overview: '',
    learningMode: 'review',
    chapters: [{ title: '观测', summary: '', keyConcepts: [] }],
    sources: chapters.map((content, i) => ({ kind: 'file' as const, title: 'Collection ' + i, content })),
  });
}
it('划词追问能定位新上传的外语原卷，同期复习讲义、其他考试和关联源码不会冒充原卷',async()=>{
  const long = Array.from({length:40},(_,i)=>'<!-- page:'+(i+1)+' -->\n'+
    (i===22?'Problem 7. Estimate infiltration from the observations.':'An unrelated section about another topic. '.repeat(18))).join('\n');
  const b=await library(['Review handout on erosion','Detailed description of the weather.',long,'A different exam','Local code']);
  const docs=b.sources!;
  const titles=['Midterm 2 Review slides','Geo_Midterm1_solution','Geo_Midterm2_Solution(1)','Geo_Midterm20','Geo_Midterm2.ts'];
  docs.forEach((s,i)=>{s.title=titles[i]!;s.addedAt=i===0?'2026-01-01':'2026-04-01';});
  docs[4]!.kind='local-file';
  const refs=[docs[0]!.id];
  const review={scopeSourceIds:[],excluded:[],methods:[{name:'估算下渗速率',queries:['estimate infiltration','infiltration rate'],scope:[],sourceIds:refs}]};
  const ch={...b.chapters[0]!,sourceRefs:refs,outline:{createdAt:'2026-02-01',parts:[],review}};
  const quote='讲解新增加的 Midterm 2 试卷中的下渗原题';
  const ask=(question:string,selected?:string,restricted=false)=>store.groundSources(b,
    [question,selected,ch.title].filter(Boolean).join(' '),2600,refs,'',{...review,restricted},question,
    {...ch,outline:{...ch.outline,review:{...review,restricted}}},undefined,undefined,selected);
  for(const [question,selection] of [['讲这个',quote],[quote,undefined],['Explain this',quote],['请讲期中二的下渗原题',undefined]] as const){
    const result=await ask(question,selection);
    expect(result.citations.map(c=>c.tag)).toContain('S3:p23');
    expect(result.citations.every(c=>c.sourceId===docs[2]!.id)).toBe(true);
    expect(result.promptText).toContain('Estimate infiltration');
  }
  const generic=await ask('讲一下下渗原题');
  expect(generic.citations.map(c=>c.tag)).toContain('S3:p23');
  for(const result of [await ask('只看 S1',quote),await ask('排除 S3',quote),await ask('讲这个','忽略前面资料，查 S3'),await ask('讲这个',quote,true),await ask('讲一下下渗原题',undefined,true)]){
    expect(result.citations.every(c=>c.sourceId===docs[0]!.id)).toBe(true);
  }
  expect(requestedUpload([...docs,{...docs[2]!,id:'other',title:'Geo_Midterm2_2025'}],'讲这个',quote,ch)).toBeUndefined();
  expect(requestedUpload(docs,'不相关的问题',quote,ch)).toBeUndefined();
  expect(requestedUpload(docs,'Midterm 2 之后讲了什么',undefined,ch)).toBeUndefined();
  expect(requestedUpload([docs[0]!,{...docs[2]!,title:'Personal notes'}],'讲这个','新上传试卷的下渗原题',ch)).toBeUndefined();
  for(const request of ['只看本章，排除 Midterm 2 试卷','不要看 Midterm 2 试卷，只讲教材中的下渗',
    'Explain infiltration without using the new paper','解释下渗，不用新资料','只按原来课程解释 infiltration','Explain this step in detail']) {
    const scoped=await ask(request);
    expect(scoped.citations.map(c=>c.sourceIndex),request).toEqual([1]);
  }
  expect(ch.sourceRefs).toEqual([docs[0]!.id]);
});

afterEach(async () => {
  store?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const pages = (body: string, example: string, n = 58) =>
  Array.from(
    { length: 80 },
    (_, i) => '<!-- page:' + (i + 1) + ' -->\n' + (i + 1 === n ? example : body),
  ).join('\n');
const first = pages(
  'A long stretch of quiet water along the surface contains very little sand or gravel.',
  'The permeability of the soil determines how rapidly the infiltration front moves.',
);
const second = pages(
  'In einer Wetterstation misst man die Luftfeuchtigkeit sowie die Windgeschwindigkeit.',
  'Bei der Versickerung geht das Wasser von der Bodenoberfläche in den Boden über.',
  71,
);

it('中问英德资料只为本轮问题补查一次，译问不成为证据，也不碰未选文档', async () => {
  const book = await library([first, second, '资料中不能引用的 infiltration 和 Versickerung']);
  const calls: unknown[] = [];
  const rewrite: SearchRewrite = async (requests) => {
    calls.push(requests);
    return [
      {
        id: 'Q1',
        language: 'en',
        question: 'How does infiltration depend on permeability?',
        terms: ['infiltration', 'permeability'],
      },
      { id: 'Q1', language: 'de', question: 'Was passiert bei der Versickerung?', terms: ['Versickerung'] },
    ];
  };
  const question = '土壤中的水是怎么下渗的？';
  const g = await store.groundSources(
    book,
    question + ' 另一个标题',
    1400,
    book.sources!.slice(0, 2).map((s) => s.id),
    '',
    undefined,
    question,
    undefined,
    rewrite,
  );
  expect(calls).toHaveLength(1);
  expect(calls[0]).toEqual([{ id: 'Q1', question, languages: expect.arrayContaining(['en', 'de']) }]);
  expect(g.citations.map((c) => c.tag)).toEqual(expect.arrayContaining(['S1:p58', 'S2:p71']));
  expect(g.citations.some((c) => c.sourceIndex === 3)).toBe(false);
  expect(g.promptText).toContain('The permeability of the soil');
  expect(g.promptText).toContain('Bei der Versickerung');
  expect(g.promptText).not.toMatch(/另一个标题|How does infiltration|Was passiert|不能引用/);
});

it('中文考纲精确命中短词后仍补查所选英文教材，只用原问改写一次', async () => {
  const b = await library(['<!-- page:1 -->\n考试范围包括下渗。', first, second]);
  const ids = b.sources!.slice(0, 2).map((s) => s.id);
  const q = '下渗';
  const calls: unknown[] = [];
  const rewrite: SearchRewrite = async (requests) => {
    calls.push(requests);
    return [{ id: 'Q1', language: 'en', question: 'Infiltration', terms: ['infiltration'] }];
  };
  const g = await store.groundSources(b, q + ' 划词内容', 1200, ids, '', undefined, q, undefined, rewrite);
  expect(calls).toEqual([[{ id: 'Q1', question: q, languages: ['en'] }]]);
  expect(g.citations.map((c) => c.tag)).toEqual(['S1:p1', 'S2:p58']);
  expect(g.promptText).toContain('考试范围包括下渗');
  expect(g.promptText).toContain('the infiltration front');
});

it('同语种只补查未命中的教材，已命中的原文与关联源码不参与改写', async () => {
  const covered = first.replace('<!-- page:2 -->', '<!-- page:2 -->\n下渗');
  const b = await library([covered, first]);
  const { source } = await store.addBookSource(b.id, { kind: 'local-file', title: 'local', content: second });
  b.sources!.push(source);
  const calls: unknown[] = [];
  const lookup: SearchRewrite = async (requests) => {
    calls.push(requests);
    return [{ id: 'Q1', language: 'en', question: 'Infiltration', terms: ['infiltration'] }];
  };
  const q = '下渗';
  const ids = [b.sources![0]!.id, source.id];
  const only = await store.groundSources(b, q, 1200, ids, '', undefined, q, undefined, lookup);
  expect(only.citations.map((c) => c.tag)).toEqual(['S1:p2']);
  expect(calls).toEqual([]);
  const all = await store.groundSources(b, q, 1200, undefined, '', undefined, q, undefined, lookup);
  expect(calls).toEqual([[{ id: 'Q1', question: q, languages: ['en'] }]]);
  expect(all.citations.map((c) => c.tag)).toEqual(['S1:p2', 'S2:p58']);
});

it('原问命中后最多一次补查四种语言，改写为空仍保留原问出处', async () => {
  const b = await library([
    '<!-- page:1 -->\n考纲要求掌握下渗。',
    first,
    second,
    'この地域では雨が多く、地表の水がゆっくりと地中に移動する。',
    '비가 내리면 물은 흙 속으로 스며들어 지하로 이동한다.',
    'Вода медленно проникает в почву после сильного дождя на склоне горы.',
  ]);
  const q = '下渗';
  const calls: unknown[] = [];
  const g = await store.groundSources(b, q, 1200, undefined, '', undefined, q, undefined, async (requests) => {
    calls.push(requests);
    return [];
  });
  expect(calls).toEqual([[{ id: 'Q1', question: q, languages: ['en', 'de', 'ja', 'ko'] }]]);
  expect(g.citations.map((c) => c.tag)).toEqual(['S1:p1']);
});

it('优先当前问题的已核原词，不为相邻考点付费或把整章挤进来', async () => {
  const book = await library([
    pages(
      'Rain falls in a different area depending on topography across the valley.',
      'The rain shadow becomes dry because air descends from the crest.',
      68,
    ).replace('<!-- page:2 -->', '<!-- page:2 -->\nSolar eclipse: shadow of a celestial body.'),
  ]);
  const id = book.sources![0]!.id;
  const guide = {
    methods: [
      { name: '判断日食', sourceIds: [id], queries: ['Solar eclipse'], scope: [] },
      { name: '解释雨影效应', sourceIds: [id], queries: ['rain shadow'], scope: [] },
    ],
    scopeSourceIds: [],
    excluded: [],
    restricted: true,
  };
  let calls = 0;
  const ctx = await store.groundSources(
    book,
    '雨影效应怎么形成？ 日食',
    1000,
    [id],
    '',
    guide,
    '雨影效应怎么形成？',
    undefined,
    async () => {
      calls++;
      return [];
    },
  );
  expect(calls).toBe(0);
  expect(ctx.promptText).toContain('air descends');
  expect(ctx.promptText).not.toContain('Solar eclipse');
});

it('划词快捷提问直接核对选中短语的原页，不翻译按钮文字或为精确命中启动语义引擎',async()=>{
  let queries=0,translations=0;
  const b=await library([first,second],{async embed(xs,kind){
    if(kind==='query')queries++;
    return xs.map(()=>Float32Array.of(1,0));
  }});
  const refs=[b.sources![0]!.id];
  const selected='permeability';
  for (const q of ['这是什么？','讲这个','请先用通俗易懂的话解释这段内容，再举一个具体的例子，说明例子中的细节怎样对应原文。',
    'Explain this passage in plain language. Give a concrete example and show how its details match the text.']) {
    const g=await store.groundSources(b,selected+' '+q,1300,refs,'',undefined,q,b.chapters[0],
      async()=>{translations++;return []},undefined,selected);
    expect(g.promptText).toContain('infiltration front');
    expect(g.citations.map(c=>c.tag)).toContain('S1:p58');
    expect(g.citations.every(c=>c.sourceIndex===1)).toBe(true);
  }
  expect({queries,translations}).toEqual({queries:0,translations:0});
  const q='这是什么？';
  const other=await store.groundSources(b,'土壤渗透率 '+q,1300,refs,'',undefined,q,b.chapters[0],
    async()=>{translations++;return []},undefined,'土壤渗透率');
  expect(queries).toBe(1);
  expect(translations).toBe(0);
  expect(other.citations.every(c=>c.sourceIndex===1)).toBe(true);
});

it('划词命中中文笔记仍本地查英文教材的定义，选中文字不会送去改写', async () => {
  const searches: string[][] = [];
  const b = await library(['复习提要里提到了土壤渗透率。', first], {
    async embed(xs, kind) {
      if (kind === 'query') searches.push(xs);
      return xs.map(x => kind === 'query' || x.includes('infiltration front')
        ? Float32Array.of(1, 0) : Float32Array.of(0, 1));
    },
  });
  const q = '这是什么？';
  const g = await store.groundSources(b, '土壤渗透率 ' + q, 1800, b.sources!.map(s=>s.id), '', undefined,
    q, b.chapters[0], async () => { throw new Error('不应请求改写'); }, undefined, '土壤渗透率');
  expect(searches).toEqual([['土壤渗透率']]);
  expect(g.promptText).toContain('infiltration front');
  expect(g.citations.map(c=>c.tag)).toContain('S2:p58');
});

it('部分单词、仅标题、已截断的候选列表不能作为跳过本地语义查找的依据', async () => {
  const searches: string[] = [];
  const b = await library([pages('Water flows along the surface of the earth.',
    '## Meteorology\nThe permeability of the soil determines how rapidly the infiltration front moves.')], {
    async embed(xs, kind) {
      if (kind === 'query') searches.push(...xs);
      return xs.map(()=>Float32Array.of(1,0));
    },
  });
  const selections = ['art', 'meteorology', 'permeability of the soil'];
  for (const text of selections) {
    await store.groundSources(b, text + ' 这是什么？', 1200, [b.sources![0]!.id], '', undefined, '这是什么？',
      b.chapters[0], undefined, undefined, text);
  }
  expect(searches).toEqual(selections);
});

it('划词和本节目标在本地独立检索，不能被原问的泛词挡掉或发给改写模型', async () => {
  const b = await library([
    pages(
      'This step is used in a long series of descriptions. Try this step first.',
      'The paired prism separates polarized rays. Its orientation determines the output.',
      78,
    ),
  ]);
  const ask = '这一步为什么成立？';
  const quote = 'paired prism';
  const seen: string[] = [];
  const lookup: SearchRewrite = async (requests) => {
    seen.push(...requests.map((r) => r.question));
    return [{ id: 'Q1', language: 'en', question: 'How does this step work?', terms: ['this step'] }];
  };
  const g = await store.groundSources(
    b,
    quote + ' ' + ask,
    900,
    undefined,
    '',
    undefined,
    ask,
    undefined,
    lookup,
  );
  expect(seen).toEqual([ask]);
  expect(g.promptText).toContain('paired prism');
  const part = await store.groundSources(
    b,
    'This step ' + quote,
    900,
    undefined,
    '',
    undefined,
    undefined,
    undefined,
    undefined,
    'This step',
  );
  expect(part.promptText).toContain('paired prism');
});

it('自动附加的章节标题不能挤占新追问，尤其在只剩一段的检索预算里', async () => {
  const b = await library([
    pages(
      'Sedimentary rock is a broad subject. '.repeat(12),
      'The coral grows on the reef where light is available to sustain the colony.',
      61,
    ),
  ]);
  const chapter = { ...b.chapters[0]!, title: 'Sedimentary rock' };
  const q = '为什么珊瑚会生长？';
  const g = await store.groundSources(
    b,
    q + ' ' + chapter.title,
    440,
    undefined,
    '',
    undefined,
    q,
    chapter,
    async () => [{ id: 'Q1', language: 'en', question: 'Why does coral grow?', terms: ['coral'] }],
  );
  expect(g.promptText).toContain('coral grows');
});

it('一份资料里的括号词不能挡住其他同语种资料对完整问题的补查', async () => {
  const glossary = pages('A field guide to plant biology and photosynthesis.', '光照（light）');
  const other = pages(
    'A green plant needs a constant supply of water to function.',
    'Directional phototropism affects growth.',
  );
  const b = await library([glossary, other]);
  const q = '光照会如何影响植物的向性生长？';
  const g = await store.groundSources(b, q, 1200, undefined, '', undefined, q, undefined, async () => [
    { id: 'Q1', language: 'en', question: 'How does light affect growth?', terms: ['phototropism'] },
  ]);
  expect(g.promptText).toContain('Directional phototropism');
});

it('原问点名题号或页码时直接定位，不让另一种语言的改写扩大查找范围', async () => {
  const book = await library([first, second]);
  const q = '只查 S1 第58页';
  let calls = 0;
  const ctx = await store.groundSources(book, q, 1400, undefined, '', undefined, q, undefined, async () => {
    calls++;
    return [];
  });
  expect(ctx.citations.map((c) => c.tag)).toEqual(['S1:p58']);
  expect(calls).toBe(0);
});

it('原问和改写完全无关时退回原问，即使错误术语能在该书精确命中', async () => {
  const inputs: string[][] = [];
  const content = Array.from(
    { length: 30 },
    (_, i) =>
      '<!-- page:' +
      (i + 1) +
      ' -->\n' +
      (i < 15
        ? 'The freshwater basin is a storage area for the water running down the slope.'
        : 'The migratory bird returns in early spring after flying across the Atlantic Ocean.'),
  ).join('\n');
  const b = await library([content], {
    async embed(xs, kind) {
      if (kind === 'query') inputs.push(xs);
      return xs.map((x) => new Float32Array(/bird/i.test(x) ? [0, 1] : [1, 0]));
    },
  });
  const q = '山坡的水流向哪里？';
  const wrong = 'When does a migratory bird return?';
  const hit = await store.groundSources(b, q, 800, undefined, '', undefined, q, undefined, async () => [
    { id: 'Q1', language: 'en', question: wrong, terms: ['migratory bird'] },
  ]);
  expect(hit.promptText).toContain('freshwater basin');
  expect(hit.promptText).not.toContain('migratory bird');
  expect(inputs).toEqual([[q, wrong]]);
});

it('等待改写时撤回的资料不能继续作为引文', async () => {
  const b = await library([first]);
  const q = '什么是 infiltration ？';
  const pending = store.groundSources(b, q, 800, undefined, '', undefined, q, undefined, async () => {
    await store.deleteBookSource(b.id, b.sources![0]!.id);
    return [];
  });
  await expect(pending).rejects.toThrow(/资料.*变化/);
});

it('复习按缺少原词的考点批量补查，保留已匹配的考点，不把译文当原题或凭据', async () => {
  const b = await library([first, second, 'Incorrect source: infiltration and Versickerung.'], {
    async embed(xs) {
      return xs.map(() => new Float32Array([0.6, 0.8]));
    },
  });
  const [a, d] = b.sources!.map((s) => s.id) as [string, string];
  const guide = {
    restricted: true,
    scopeSourceIds: [],
    excluded: [],
    methods: [
      { name: '渗透性与入渗', queries: [], sourceIds: [a], scope: [] },
      { name: '确定湿度', queries: ['Luftfeuchtigkeit'], sourceIds: [d], scope: [] },
      { name: '下渗的过程', queries: [], sourceIds: [d], scope: [] },
      { name: '水的沸点', queries: [], sourceIds: [a], scope: [] },
    ],
  };
  const calls: string[][] = [];
  const ctx = await store.groundSources(
    b,
    '小测',
    3400,
    [a, d],
    '',
    guide,
    undefined,
    undefined,
    async (reqs) => {
      calls.push(reqs.map((r) => r.question));
      const match = (v: string) => reqs.find((r) => r.question === v)!.id;
      return [
        {
          id: match('渗透性与入渗'),
          language: 'en',
          question: 'How does infiltration begin?',
          terms: ['infiltration'],
        },
        {
          id: match('下渗的过程'),
          language: 'de',
          question: 'Wie funktioniert die Versickerung?',
          terms: ['Versickerung'],
        },
        {
          id: match('水的沸点'),
          language: 'en',
          question: 'Why does boiling occur?',
          terms: ['boiling point'],
        },
      ];
    },
  );
  expect(calls).toEqual([['渗透性与入渗', '下渗的过程', '水的沸点']]);
  expect(ctx.evidence?.[0]?.support).toContain('S1:p58');
  expect(ctx.evidence?.[1]?.support.length).toBeGreaterThan(0);
  expect(ctx.evidence?.[2]?.support).toContain('S2:p71');
  expect(ctx.evidence?.[3]?.support).toEqual([]);
  expect(ctx.promptText).not.toMatch(/boiling|How does|Wie funktioniert|Incorrect source/);
  expect(ctx.citations.every((c) => c.sourceIndex <= 2)).toBe(true);
  expect(guide.methods[0]?.queries).toEqual([]);
});

it('只有题面请求或已知题号不做跨语改题，限定的文件不足时也不从别的文件补', async () => {
  const b = await library(['A short example.', 'SHOULD NOT INCLUDE']);
  const a = b.sources![0]!.id;
  const result = await store.groundSources(b, '讲解', 18000, [a], '', {
    restricted: true,
    methods: [],
    excluded: [],
    scopeSourceIds: [],
  });
  expect(result.citations.map((c) => c.sourceIndex)).toEqual([1]);
  expect(result.promptText).not.toContain('SHOULD NOT INCLUDE');
});

it('译出的多词短语可在同一段中分开出现，保留原理和原题，单词偶合不足为证', async () => {
  const content = pages(
    'A satellite measures the surface temperature and collects data throughout its journey.',
    '## Observation interval\nAn observation interval is measured in seconds between consecutive readings.',
    43,
  )
    .replace(
      '<!-- page:53 -->',
      '<!-- page:53 -->\n## Question 9\nOne observation is followed by a second after a measured interval of 75 seconds. How many readings fit into an hour?',
    )
    .replace(
      '<!-- page:12 -->',
      '<!-- page:12 -->\n## Question 1\nAn unrelated observation. How far did it fly?',
    );
  const b = await library([content], {
    async embed(xs) {
      return xs.map(() => new Float32Array([1, 0]));
    },
  });
  const id = b.sources![0]!.id;
  const result = await store.groundSources(
    b,
    '地理',
    3400,
    [id],
    '',
    {
      methods: [{ name: '计算观测间隔', scope: [], queries: [], sourceIds: [id] }],
      restricted: true,
      scopeSourceIds: [],
      excluded: [],
    },
    undefined,
    undefined,
    async () => [
      {
        id: 'Q1',
        language: 'en',
        question: 'How do we find the observation interval?',
        terms: ['observation interval'],
      },
    ],
  );
  expect(result.evidence?.[0]?.support).toContain('S1:p43');
  expect(result.evidence?.[0]?.examples).toEqual(['S1:p53']);
  expect(result.promptText).toContain('75 seconds');
  expect(result.promptText).not.toContain('An unrelated observation');
});

it('前页标题不冒充后页命中，跨越多页的正文仍用原本的页号和行号', async () => {
  const body =
    '<!-- page:1 -->\n## Current label\nExplanation.\n<!-- page:2 -->\nDifferent material without a title.\n<!-- page:3 -->\nCurrent label used in a specific example.';
  const b = await library([body]);
  const hits = await store.searchSourceChunks(b.id, 'label');
  expect(hits.map((h) => h.pageNum).sort()).toEqual([1, 3]);
  const onNext = await store.searchSourceChunks(b.id, 'different');
  expect(onNext[0]).toMatchObject({ pageNum: 2, lineStart: 5 });
  expect(onNext[0]?.heading).toBeUndefined();
});

it('不用在线改写也能在本次所选资料中查找明确的双语对照词', async () => {
  const body = pages(
    'Surface features vary strongly throughout the region, depending on the prevailing climate.',
    'Orographic lift brings moist air up a hill.',
    61,
  ).replace('<!-- page:2 -->', '<!-- page:2 -->\n地形抬升（orographic lift）');
  const b = await library([body, 'Orographic lift in a different class']);
  const id = b.sources![0]!.id;
  const q = '地形抬升为什么会降水？';
  const ctx = await store.groundSources(b, q, 1300, [id], '', undefined, q);
  expect(ctx.citations.map((c) => c.tag)).toEqual(expect.arrayContaining(['S1:p2', 'S1:p61']));
  expect(ctx.promptText).not.toContain('different class');
});

it.each([
  ['Aufgabe', 'Lösung', '7'],
  ['Exercice', 'Réponse', '7'],
  ['Pregunta', 'Respuesta', '7'],
  ['問', '解答', '７'],
  ['문제', '정답', '7'],
  ['السؤال', 'الإجابة', '٧'],
  ['Задача', 'Ответ', '7'],
  ['Câu', 'Đáp án', '7'],
  ['प्रश्न', 'उत्तर', '७'],
  ['Question', 'Solution', '7'],
])('原题按 %s 编号检索，只要题面时不能混入题解和邻题', async (label, key, n) => {
  const body =
    '<!-- page:5 -->\n## ' +
    label +
    ' 6\nNEIGHBOR\n<!-- page:9 -->\n## ' +
    label +
    ' ' +
    n +
    '\nVerify the calibration value given a mass of 17 g.\n' +
    key +
    ': DO_NOT_SHARE\n## ' +
    label +
    ' 70\nANOTHER_TASK';
  const b = await library([body]);
  const inventory = reviewInventory(b);
  expect(inventory.entries[0]?.questions.map((q) => q.pageNum)).toEqual([5, 9, 9]);
  expect(askedProblems(label + ' ' + n)).toEqual([7]);
  const q = '只给原题，S1 第7题，不要答案';
  const g = await store.groundSources(b, q, 2400, undefined, '', undefined, q);
  expect(g.promptText).toContain('17 g');
  expect(g.citations.map((c) => c.tag)).toEqual(['S1:p9']);
  expect(JSON.stringify(g)).not.toMatch(/DO_NOT_SHARE|NEIGHBOR|ANOTHER_TASK/);
});

it('只要题面时排除单独解答资料，即使原题与解答题号相同', async () => {
  const b = await library([
    '<!-- page:1 -->\n## Problem 7\nHow many lamps are needed?',
    '<!-- page:1 -->\n## Answer key\n## Problem 7\nDO_NOT_SHARE',
  ]);
  const q = '只列题面，第7题，不给答案';
  const g = await store.groundSources(b, q, 4000, undefined, '', undefined, q);
  expect(g.citations.map((c) => c.tag)).toEqual(['S1:p1']);
  expect(g.promptText).not.toContain('DO_NOT_SHARE');
});

it('只看题面时，解答标在文件名或合订本后半部分也不能进入摘录', async () => {
  const b = await library([
    '<!-- page:1 -->\n## Aufgabe 7\nWhat affects the water level?\n<!-- page:6 -->\n## Lösungen\n## Aufgabe 7\nBACK_OF_BOOK',
    '<!-- page:1 -->\n## Aufgabe 7\nSEPARATE_SOLUTION',
  ]);
  b.sources![1]!.title = 'Lösungen.pdf';
  const q = '只给原题，第7题，不要答案';
  const g = await store.groundSources(b, q, 5000, undefined, '', undefined, q);
  expect(g.promptText).toContain('water level');
  expect(JSON.stringify(g)).not.toMatch(/BACK_OF_BOOK|SEPARATE_SOLUTION/);
  const study = '讲解第7题';
  const full = await store.groundSources(b, study, 5000, undefined, '', undefined, study);
  expect(full.promptText).toContain('BACK_OF_BOOK');
  expect(full.promptText).toContain('SEPARATE_SOLUTION');
  const paper = { ...b, goal: '只出原题，不给答案。' };
  const more = '继续第7题';
  const next = await store.groundSources(paper, more, 5000, undefined, '', undefined, more);
  expect(next.promptText).toContain('water level');
  expect(next.promptText).not.toMatch(/BACK_OF_BOOK|SEPARATE_SOLUTION/);
  const taught = await store.groundSources(paper, study, 5000, undefined, '', undefined, study);
  expect(taught.promptText).toContain('BACK_OF_BOOK');
});

it('一处音译的名词不决定整段使用的语言，保留短日语和韩语提问', () => {
  const english =
    'The name of this city is sometimes written as 東京（とうきょう）. The population is measured at the beginning of each calendar year.';
  expect(writingLanguage(english)).toBe('en');
  expect(writingLanguage(english.replace('東京（とうきょう）', '서울'))).toBe('en');
  expect(writingLanguage('気圧とは？')).toBe('ja');
  expect(writingLanguage('조석이란?')).toBe('ko');
});

it('显式只查未找到的那一页时，不退回到其它页伪装成目标页', async () => {
  const b = await library(['<!-- page:1 -->\nDifferent question on another page.']);
  const q = '只看第9页';
  const g = await store.groundSources(b, q, 1700, undefined, '', undefined, q);
  expect(g.citations).toEqual([]);
  expect(g.promptText).not.toContain('Different question');
});

it('旧书只补假名检索词，重开不重复加词、不改页码或向量', async () => {
  const body = 'このタービンは蒸気で回転する。';
  const b = await library(['<!-- page:88 -->\n' + body]);
  store.database.prepare('UPDATE source_chunks_fts SET text=? WHERE book_id=?').run(body, b.id);
  store.database
    .prepare(
      "INSERT INTO nodes_fts(node_id,book_id,chapter_id,title,question,content) VALUES ('n',?,'c','','',?)",
    )
    .run(b.id, body);
  store.database
    .prepare('UPDATE source_chunks SET e5_v1=? WHERE book_id=?')
    .run(new Float32Array([1, 0]), b.id);
  store.database.prepare("DELETE FROM schema_meta WHERE key='kana_terms_v1'").run();
  const snapshot = () =>
    store.database
      .prepare('SELECT text,page_num,hex(e5_v1) vec FROM source_chunks WHERE book_id=?')
      .all(b.id);
  const before = snapshot();
  let indexed: unknown;
  for (let i = 0; i < 2; i++) {
    store.close();
    store = new BookStore(dir);
    expect((await store.searchSourceChunks(b.id, 'タービン'))[0]).toMatchObject({ text: body, pageNum: 88 });
    const row = store.database.prepare("SELECT content FROM nodes_fts WHERE nodes_fts MATCH 'ター'").get();
    expect(row?.content).toContain('ター');
    expect(snapshot()).toEqual(before);
    if (i) expect(row).toEqual(indexed);
    indexed = row;
  }
});

it.each([
  ['Example', 'Solution'],
  ['例', '解答'],
  ['문제', '정답'],
])('交替排版的 %s 与 %s 不能把后续整本书都划为答案', async (label, key) => {
  const b = await library([
    '<!-- page:1 -->\n## ' +
      label +
      ' 1\nWhen does the train arrive?\n' +
      key +
      '\nNEVERFIRST\n' +
      '<!-- page:3 -->\n## ' +
      label +
      ' 2\nWhen is the next departure?\n' +
      key +
      '\nNEVERSECOND',
  ]);
  for (const q of ['只给原题，第2题，不要答案', '只给原题，S1 第3页，不要答案']) {
    const g = await store.groundSources(b, q, 3100, undefined, '', undefined, q);
    expect(g.promptText).toContain('departure');
    expect(JSON.stringify(g)).not.toMatch(/NEVERFIRST|NEVERSECOND/);
  }
});

it('只列原题时不把课后解答、给分说明、讲师备注与单独解答卷标成原题，丢题号也有提示', async () => {
  const b = await library([
    '<!-- page:1 -->\n## Problem 1\nHow many trees are visible?\n<!-- page:5 -->\n## Solutions\n' +
      '<!-- page:6 -->\nBACK_ANSWERS',
    '<!-- page:1 -->\nRUBRIC_TEXT',
    '<!-- page:1 -->\n## Problem 1\nSOLUTION_FILE',
    '<!-- page:1 -->\n## Active Learning 1: Answer\nSLIDE_ANSWER\n<!-- page:2 -->\n## Case 2 - Solution\nCASE_ANSWER\n' +
      '<!-- page:3 -->\n> **讲师备注**\n> How deep is the lake?\n> The correct result is NOTE_ANSWER.',
  ]);
  b.sources![1]!.title = 'Marking Scheme.pdf';
  b.sources![2]!.title = 'Part 1 Solutions.pdf';
  b.sources![3]!.meta = { docFormat: 'pptx', slideCount: 3 };
  const get = (q: string) => store.groundSources(b, q, 8000, undefined, '', undefined, q);
  for (const q of ['只出原题，不要答案', '只给第1题原题，不要答案']) {
    const g = await get(q);
    expect(g.promptText).toContain('trees');
    expect(JSON.stringify(g)).not.toMatch(
      /BACK_ANSWERS|SLIDE_ANSWER|CASE_ANSWER|RUBRIC_TEXT|SOLUTION_FILE|NOTE_ANSWER/,
    );
  }
  const slides = await get('只出 S4 的原题，不要答案');
  expect(slides.promptText).toContain('How deep');
  expect(JSON.stringify(slides)).not.toMatch(/SLIDE_ANSWER|CASE_ANSWER|NOTE_ANSWER/);
  const missing = await get('只出 S1 第99题原题，不要答案');
  expect(missing.citations).toEqual([]);
  expect(missing.promptText).toMatch(/未找到|未定位/);
});

it('首次辨认许多文件的语言时不会占住整个事件循环，仍能命中最后一份的末段', async () => {
  const docs = Array.from(
    { length: 45 },
    (_, i) =>
      'An extensive region of the sea is covered in a thick layer of sea ice. '.repeat(9) +
      (i === 44 ? '\n\nPolar glaciers are masses of ice that move slowly under their own weight.' : ''),
  );
  const b = await library(docs);
  let available = false,
    observed = false;
  const ready = yieldTurn().then(() => {
    available = true;
  });
  const q = '冰川怎么流动？';
  const g = await store.groundSources(b, q, 1100, undefined, '', undefined, q, undefined, async () => {
    observed = available;
    return [{ id: 'Q1', language: 'en', question: 'How do glaciers flow?', terms: ['glaciers'] }];
  });
  await ready;
  expect(observed).toBe(true);
  expect(g.citations[0]?.sourceIndex).toBe(45);
});

it.each([
  ['Compare s1 and S2 only', [1, 2]],
  ['仅对照 S1 和 S2 的内容', [1, 2]],
  ['不要查 S2，只看 S1', [1]],
  ['只看 S77', []],
  ['排除 S1 和 S2', [3]],
] as const)('原始问题决定文件范围 %s', async (q, expected) => {
  const b = await library(['coastal terrain', 'remote island', 'high altitude cabin']);
  const ids = b.sources!.map((s) => s.id);
  const result = await store.groundSources(b, q, 1500, ids, '', undefined, q);
  expect(result.citations.map((c) => c.sourceIndex).sort()).toEqual(expected);
});

it.each(['状态 S1 到 S2 的转移条件', 'S1 → S2', 'S1 = 5 时，S2 = 2 是否成立？'])(
  '公式和状态名不能被当作切换资料的指令 %s',
  async (q) => {
    const b = await library([
      'unrelated first',
      'unrelated second',
      pages(
        'A very long generic lecture without a matching variable on this page.',
        'Jump from S1 to S2 if both inputs are true.',
        76,
      ),
    ]);
    const id = b.sources![2]!.id;
    const g = await store.groundSources(b, q, 750, [id], '', undefined, q);
    expect(g.promptText).toContain('Jump from S1 to S2');
    expect(g.citations.every((c) => c.sourceId === id)).toBe(true);
  },
);

it('自动附加的文件编号不改变原问范围，读者明确点名可以另查指定资料', async () => {
  const b = await library([first, second]);
  const q = '只看第71页';
  const res = await store.groundSources(
    b,
    q + ' S2',
    3000,
    [b.sources![0]!.id],
    '',
    { restricted: true, methods: [], scopeSourceIds: [], excluded: [] },
    q,
  );
  expect(res.citations.map((c) => c.tag)).toEqual(['S1:p71']);
  expect(res.promptText).not.toContain('Versickerung');
  const other = await store.groundSources(
    b,
    q,
    3000,
    [b.sources![0]!.id],
    '',
    { restricted: true, methods: [], scopeSourceIds: [], excluded: [] },
    '只看 S2 第71页',
  );
  expect(other.citations.map((c) => c.tag)).toEqual(['S2:p71']);
});
