import { expect, it } from 'vitest';
import { hashQuizQuestion, parseQuizPayload, quizKey } from '../src/shared/quiz.js';
import { checkReviewLesson } from '../src/ai/review-lesson.js';
import { qualitySession } from '../src/ai/quality.js';
import { quizzesIn, replaceOneQuiz } from '../src/ai/quiz-blocks.js';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BookStore, exportBookMarkdown } from '../src/storage/book-store.js';
import { condenseMarkdownContext } from '../src/ai/prompts.js';
import { createApp, type CreateAppOptions } from '../src/app.js';
import type { StreamTextParams } from '../src/ai/provider.js';

const basic = {
  question: '2+2 等于多少？',
  options: ['4', '5'],
  answerLetter: 'A',
  answerText: '4',
  explanation: '相加得到4，应选 A。',
};
it('新题字母与选项文字要能互相核对，冲突有明确原因，旧题仍保持原约定', () => {
  const parse = (data: object) => parseQuizPayload(JSON.stringify(data))[0]!.item;
  expect(parse(basic)).toMatchObject({ answerIndex: 0 });
  expect(parse({ ...basic, answerText: '5' })?.conflict).toBeTruthy();
  expect(parse({ ...basic, answerText: '9' })?.conflict).toBeTruthy();
  expect(parse({ ...basic, correct: 'B' })?.conflict).toBeTruthy();
  expect(parse({ question: basic.question, options: basic.options, answer: 1, correct: 'A' })?.conflict).toBeTruthy();
  expect(parse({ question: basic.question, options: basic.options, answer: 2 })).toMatchObject({ answerIndex: 1 });
  expect(parse({ question: basic.question, options: basic.options, answer: '1' })).toMatchObject({ answerIndex: 1 });
});

const block = (raw: unknown) => ['```quiz', JSON.stringify(raw), '```'].join('\n');
it('按 Markdown 识别实际小测，跨区块整组处理，改一道仍保留引文、兄弟题与代码示例', () => {
  const second = { ...basic, question: '另一道题' };
  const content = [
    '正文',
    '````markdown',
    block(basic),
    '````',
    '',
    '> ~~~quiz',
    '> ' + JSON.stringify({ items: [basic, second], title: '练习' }),
    '> ~~~',
    '',
    block({ ...basic, question: '第3题' }),
    '尾注',
  ].join('\n');
  const rows = quizzesIn(content);
  expect(rows.map(r => r.item.question)).toEqual([basic.question, second.question, '第3题']);
  const changed = replaceOneQuiz(content, rows[0]!, { ...basic, question: '新题' });
  expect(changed).toContain('> ~~~quiz');
  expect(changed).toContain('尾注');
  expect(changed).toContain('练习');
  expect(changed).toContain(block(basic));
  expect(quizzesIn(changed).map(r => r.item.question)).toEqual(['新题', second.question, '第3题']);
});

type Scenario = {
  store: BookStore;
  bookId: string;
  chapterId: string;
  path: string;
  calls: StreamTextParams[];
  post: (url: string, payload?: object, method?: string) => Promise<any>;
  raw: (url: string, payload?: object, method?: string) => Promise<Response>;
};
async function scenario(
  replies: (p: StreamTextParams, i: number) => string | Promise<string>,
  fn: (ctx: Scenario) => Promise<void>,
  mode: 'fast' | 'deep' | 'review' = 'fast',
) {
  const dir = await mkdtemp(join(tmpdir(), 'sb-audit-'));
  const store = new BookStore(dir);
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error();
    const origin = 'http://127.0.0.1:' + addr.port;
    const calls: StreamTextParams[] = [];
    const aiProvider = {
      async streamText(p: StreamTextParams) {
        calls.push(p);
        const text = await replies(p, calls.length - 1);
        p.onDelta?.(text);
        return { text, modelUsed: 'fixture', providerUsed: 'api-key', usage: { inputTokens: 50, outputTokens: 10 } };
      },
    };
    server.on('request', createApp({ port: addr.port, bookStore: store, aiProvider } as unknown as CreateAppOptions));
    const book = await store.createBook({
      title: '统计入门',
      learningMode: mode,
      overview: '基础课',
      chapters: [{ title: '平均数', summary: '如何求平均数', keyConcepts: ['平均数'] }],
      sources: [
        {
          title: '讲义',
          kind: 'text',
          content: '平均数是数据总和除以样本数量。' + '材料原文。'.repeat(90) + '末尾才出现的重要限定。',
        },
      ],
    });
    const path = '/api/books/' + book.id + '/chapters/' + book.chapters[0]!.id;
    const raw = (url: string, payload: object = {}, method = 'POST') =>
      fetch(origin + url, {
        method,
        headers: { 'content-type': 'application/json', origin },
        ...(method === 'GET' ? {} : { body: JSON.stringify(payload) }),
      });
    const post = async (url: string, payload?: object, method?: string) => {
      const r = await raw(url, payload, method);
      const body = await r.text();
      if (!r.ok) throw Error(body);
      return r.headers.get('content-type')?.includes('event-stream')
        ? body
            .split('\n\n')
            .filter(b => b.startsWith('data: '))
            .map(b => JSON.parse(b.slice(6)))
        : JSON.parse(body);
    };
    await fn({ store, bookId: book.id, chapterId: book.chapters[0]!.id, path, post, raw, calls });
  } finally {
    server.closeAllConnections();
    server.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}
it('新问题持久化后就能打开，检索未完成前可以停止，迟到的原文不能触发回答',async()=>{
  await scenario(()=>'原有讲解。',async({store,bookId,chapterId,path,raw,post,calls})=>{
    const root=(await post(path+'/generate')).at(-1).node;
    const entered=Promise.withResolvers<void>();
    const release=Promise.withResolvers<void>();
    const search=store.groundSources.bind(store);
    store.groundSources=async (...args)=>{
      entered.resolve();
      await release.promise;
      return search(...args);
    };
    const take=raw(path+'/nodes/'+root.id+'/ask',{question:'例子里的平均数怎么算？',role:'leaf'});
    try {
      await entered.promise;
      const first=await Promise.race([
        take.then(async r=>{
          const reader=r.body!.getReader();
          const first=await reader.read();
          const event=JSON.parse(new TextDecoder().decode(first.value).split('\n')[0]!.slice(5));
          return {event,reader};
        }),
        new Promise<undefined>(resolve=>setTimeout(resolve,1000)),
      ]);
      expect(first?.event.type).toBe('started');
      const id=first!.event.nodeId;
      const current=async()=>(await store.getBook(bookId,'summary'))!.chapters.find(c=>c.id===chapterId)!.nodes[id]!;
      expect(await current()).toMatchObject({status:'streaming',content:'',parentId:root.id});
      await first!.reader.cancel();
      await expect.poll(async()=> (await current()).status).toBe('error');
      expect((await current()).generationToken).toBeUndefined();
      release.resolve();
      await new Promise(resolve=>setImmediate(resolve));
      expect(calls).toHaveLength(1);
      const done=(await post(path+'/nodes/'+id+'/retry')).at(-1);
      expect(done).toMatchObject({type:'done',node:{id,status:'ready'}});
    } finally {release.resolve();await take.catch(()=>{});}
  });
});

it('同章作业分组能同时讲解，重复点同一组不接管，乱序完成后按提纲保存',async()=>{
  const gates = Array.from({length:5}, () => Promise.withResolvers<void>());
  await scenario(async (p) => {
    const prompt = p.messages[0]!.content;
    const part = Number(/现在请撰写 第 (\d+)\/5/.exec(prompt)?.[1]);
    if (!part) throw Error('未识别到分组');
    await gates[part-1]!.promise;
    return '独立讲解第'+part+'组';
  }, async ({store,raw,calls})=>{
    const book = await store.createBook({title:'分组',learningMode:'review',overview:'',
      sources:[{title:'HW1',kind:'text',content:Array.from({length:13},(_,i)=>
        '## Problem '+(i+1)+'\nOriginal-'+(i+1)+'-body Calculate the mean.').join('\n')}],
      chapters:[{title:'逐题讲解 HW1',summary:'按原题顺序',keyConcepts:[],sourceRefs:['S1']}]});
    const path='/api/books/'+book.id+'/chapters/'+book.chapters[0]!.id;
    const start=(n:number)=>raw(path+(n===1?'/generate':'/parts/part_'+n+'/generate'));
    const chapter=async()=> (await store.getBook(book.id,'summary'))!.chapters[0]!;
    const covered=async()=> (await store.listBooks()).find(b=>b.id===book.id)!.generatedChapterCount;
    try {
      const first=await start(1);
      const replies = new Map([[1,first]]);
      await Promise.all([5,3,2,4].map(async n=>replies.set(n,await start(n))));
      expect(calls).toHaveLength(5);
      for(const request of calls){
        const text=request.messages[0]!.content;
        const part=Number(/现在请撰写 第 (\d+)\/5/.exec(text)?.[1]);
        expect(text).not.toMatch(/（已讲）|读者跳过|前序已讲内容摘要/);
        const found=[...text.matchAll(/Original-(\d+)-body/g)].map(m=>Number(m[1]));
        expect([...new Set(found)]).toEqual([[1,2,3],[4,5,6],[7,8,9],[10,11,12],[13]][part-1]);
      }
      const duplicate=await start(3);
      expect(duplicate.status).toBe(409);
      expect((await duplicate.json()).error.code).toBe('generation_busy');
      expect(calls).toHaveLength(5);
      for(const n of [5,1,4,2,3]){
        gates[n-1]!.resolve();
        const body=await replies.get(n)!.text();
        expect(body).toContain('"type":"done"');
        expect(await covered()).toBe(n===3?1:0);
      }
      const saved=await chapter();
      const nodes=saved.outline!.parts.map(p=>saved.nodes[p.nodeId!]!);
      expect(nodes.map(n=>n.content)).toEqual([1,2,3,4,5].map(i=>'独立讲解第'+i+'组'));
      expect(nodes.map(n=>n.parentId)).toEqual([null,...nodes.slice(0,-1).map(n=>n.id)]);
      expect(nodes.map(n=>n.childrenIds)).toEqual([...nodes.slice(1).map(n=>[n.id]),[]]);
      expect(nodes.every(n=>n.status==='ready'&&!n.generationToken)).toBe(true);
    } finally {for(const gate of gates)gate.resolve();}
  },'review');
});

it('旧章摘要要求按作业逐题串讲，空白超时后直接按原题开讲，后续同号题来自正确的作业',async()=>{
  await scenario(()=> '章节正文',async({store,post,calls})=>{
    const sheet=(prefix:string,n:number)=>Array.from({length:n},(_,i)=>
      '## Problem '+(i+1)+'\n'+prefix+' question number '+(i+1)+' about acceleration and gravity.').join('\n');
    const book=await store.createBook({
      title:'物理复习', learningMode:'review', overview:'',
      sources:[
        {title:'HW1',kind:'text',content:sheet('FIRST',5)},
        {title:'Science_HW2',kind:'text',content:sheet('SECOND',4)},
        {title:'HW1_solution',kind:'text',content:sheet('EXPLANATION',5)},
        {title:'Lecture 2',kind:'text',content:sheet('LECTURE',5)},
      ],
      chapters:[{title:'作业串讲',summary:'按照 HW1、HW2 的顺序逐题解析，HW2 第 1–4 题要给出推导。',keyConcepts:[],
        sourceRefs:['S1','S2','S3','S4']}],
    });
    const ch=book.chapters[0]!, path='/api/books/'+book.id+'/chapters/'+ch.id;
    await store.mutateBook(book.id,b=>{
      const c=b.chapters[0]!;
      c.status='error';
      c.rootNodeId='old';
      c.nodes.old={id:'old',kind:'lecture',title:c.title,content:'',parentId:null,childrenIds:[],
        status:'error',errorMessage:'The operation was aborted due to timeout',
        outlinePartId:'part_1',createdAt:b.createdAt,updatedAt:b.updatedAt};
      c.outline={createdAt:b.createdAt,parts:[{id:'part_1',nodeId:'old',index:1,title:c.title,goal:c.summary}],
        review:{restricted:true,methods:[{name:c.title,queries:[],scope:[],sourceIds:c.sourceRefs!}],scopeSourceIds:[],excluded:[]}};
    });
    const events=await post(path+'/nodes/old/retry');
    const done=events.at(-1);
    expect(done).toMatchObject({type:'done',node:{id:'old',status:'ready',content:'章节正文'}});
    expect(calls).toHaveLength(1);
    expect(events.findIndex((e:any)=>e.type==='outline')).toBeGreaterThan(0);
    expect(events.findIndex((e:any)=>e.type==='outline')).toBeLessThan(events.findIndex((e:any)=>e.type==='delta'));
    const parts=done.outline.parts;
    expect(parts.map((p:any)=>p.exercise.numbers)).toEqual([[1,2,3],[4,5],[1,2,3],[4]]);
    const evidence=(i:number)=>calls[i]!.messages[0]!.content.split('与本节相关的参考资料').at(-1)!;
    expect(evidence(0)).toContain('FIRST question number 1');
    expect(evidence(0)).toContain('EXPLANATION question number 2');
    expect(evidence(0)).not.toMatch(/SECOND question|LECTURE question|FIRST question number 4/);
    const third=(await post(path+'/parts/'+parts[2].id+'/generate')).at(-1);
    expect(third.type).toBe('done');
    expect(evidence(1)).toContain('SECOND question number 1');
    expect(evidence(1)).not.toMatch(/EXPLANATION question|LECTURE question|FIRST question|SECOND question number 4/);
    const tail=(await post(path+'/parts/'+parts[3].id+'/generate')).at(-1);
    expect(tail.type).toBe('done');
    expect(evidence(2)).toContain('SECOND question number 4');
    const saved=(await store.exportBackup(book.id))!;
    const copy=await store.restoreBackup(saved);
    expect(copy.chapters[0]?.outline?.parts[2]?.exercise).toEqual(parts[2].exercise);
    await store.deleteBookSource(book.id,book.sources![1]!.id);
    const after=(await store.exportBackup(book.id))!;
    expect(after.chapters[0]!.outline!.parts[2]!.exercise?.sourceIds).toEqual([]);
    const refusal=await post(path+'/nodes/'+third.node.id+'/retry',{regenerate:true}).catch(()=>null);
    expect(refusal?.at(-1)?.type).not.toBe('done');
    expect(calls).toHaveLength(3);
  },'review');
});

it('指定一份作业的范围不追加同章其他作业，课程不同的同号文件不自动配对',async()=>{
  await scenario(()=>'',async({store})=>{
    const content=Array.from({length:6},(_,i)=>'## Problem '+(i+1)+'\nQuestion body').join('\n');
    const book=await store.createBook({title:'通用复习',learningMode:'review',overview:'',
      sources:['HW1','HW2','HW3','2026_Physics_HW1','2025_History_HW1_solution'].map(title=>({title,kind:'text',content})),
      chapters:[{title:'逐题讲解 HW2 第 2–5 题',summary:'',keyConcepts:[],sourceRefs:['S1','S2','S3']}]});
    const chapter=book.chapters[0]!;
    const plan=store.planExercises(book,chapter,18000);
    expect(plan?.parts.map(p=>p.exercise)).toEqual([[2,3,4],[5]].map(numbers=>({sourceIds:[book.sources![1]!.id],numbers})));
    const other={...chapter,title:'逐题讲解全部作业',sourceRefs:book.sources!.slice(3).map(s=>s.id)};
    expect(store.planExercises(book,other,18000)).toBeUndefined();
    expect(store.planExercises(book,{...chapter,title:'不用逐题讲解，仅比较几种思路'},18000)).toBeUndefined();
  });
});

it('定位原题随正文等待保护，真实进度可刷新，上游不响应时读者仍可停止',async()=>{
  const parent=new AbortController();
  let updates=0;
  const session=qualitySession({streamText:async p=>{
    expect(p.signal).toBe(parent.signal);
    p.onDelta?.('first');
    p.onDelta?.('');
    p.onDelta?.('next');
    return new Promise<never>(()=>{});
  }},parent.signal,()=>updates++,1,'generation');
  const pending=session.send({instructions:'查找',messages:[]});
  expect(updates).toBe(3);
  parent.abort(new Error('stop'));
  await expect(pending).rejects.toThrow('stop');
});

function choices(p: StreamTextParams, indexes: number[]) {
  const { items } = JSON.parse(p.messages[0]!.content);
  return JSON.stringify({
    items: items.map((item: { id: string }, i: number) => ({
      id: item.id,
      unique: true,
      answerIndex: indexes[i],
      reason: '按题面独立计算。',
    })),
  });
}
const triple = { ...basic, question: '1+1+2 等于几？', explanation: '原始解析保密文本。' };
const other = { ...basic, question: '1+3 等于多少？' };
const reading = {
  foreign: true,
  points: [
    {role:'goal',text:'要找最少需要的座位数。',quote:'what is the fewest you can use?'},
    {role:'constraint',text:'至少要有四个座位。',quote:'at least four seats'},
  ],
  steps: [
    {quote:'at least',prompt:'是否包括界限本身？',options:['包括','不包括'],answerLetter:'A',answerText:'包括',why:'at least 表示至少，可以取等号。'},
    {quote:'fewest',prompt:'取哪一端？',options:['最大','最小'],answerLetter:'B',answerText:'最小',why:'fewest 问满足条件的最小数量。'},
  ],
  feedback:['正好符合','也符合，但还可以更少。'],
};
const guided = { ...basic, question:'If you need at least four seats, what is the fewest you can use?',guide:reading,explanation:'正好四个就够用。' };

it('读题辅助独立校验，缺失原文、重复歧义或泄题的步骤不影响主问题、题号和核验', () => {
  const parse = (guide: unknown) => parseQuizPayload(JSON.stringify({...guided,guide}))[0]!.item!;
  const original = parse(undefined);
  expect(quizKey(parse(reading))).toBe(quizKey(original));
  expect(parse(reading).guide).toEqual(reading);
  const [first,second] = reading.steps;
  for(const change of [{quote:'at most'},{quote:'you'},{quote:'fewest'},{answerText:'不包括'},
    {options:['同一','同一']},{prompt:'正确答案是 A'},{why:'The correct answer is A.'},{options:['4','5'],answerText:'4'},
    {why:'正确答案是 4。'},{why:'The correct answer is 4.'},{why:'Correct answer: B'},{why:'答案是 **B**'}]) {
    const item=parse({steps:[second,{...first,...change}], feedback:['没有对齐']});
    expect(item.guide?.steps).toEqual([second]);
    expect(item.guide?.feedback).toBeUndefined();
    expect(item.conflict).toBeUndefined();
  }
  expect(parse({steps:[first,second,first,second]}).guide).toBeUndefined();
  expect(parse({steps:[{...first,prompt:'Choose a direction for this inequality.'}]}).guide?.steps).toHaveLength(1);
  for (const prompt of ['选 $a$ 还是 $b$？', '选择 $f(x)$ 的定义域。']) {
    expect(parse({steps:[{...first,prompt}]}).guide?.steps).toHaveLength(1);
  }
});

it('长题按所求、已知、限制排列，过滤错误原句、数字、单位和泄题，局部缺失不丢题', () => {
  const question = 'At least 10 of the bags are damaged.\n  The flag is at $(2,8)$. Weight must be at least 15 kg. ' +
    'Discard 50% of boxes. Dose is not less than 50 mg.\nWhat is the\n  smallest number of bags?';
  const goal = {role:'goal',text:'求最少的袋数。',quote:'What is the smallest number of bags?'};
  const given = {role:'given',text:'At least 10 bags are damaged.',quote:'At least 10 of the bags are damaged.'};
  const coord = {role:'given',text:'旗子位于 $(2, 8)$。',quote:'The flag is at $(2,8)$.'};
  const limit = {role:'constraint',text:'至少 15 kg。',quote:'at least 15 kg'};
  const parse = (points:unknown[])=>parseQuizPayload(JSON.stringify({...basic,question,guide:{points}}))[0]!.item!;
  const ok=parse([limit, given, goal, given, coord]);
  expect(ok.guide).toEqual({foreign:false, steps:[], points:[{...goal,quote:'What is the\n  smallest number of bags?'},given,coord,limit]});
  for (const bad of [
    {...limit,quote:'15 kg'}, {...limit,quote:'less than 50 mg',text:'小于 50 mg。'},
    {...limit,quote:'Discard 50% of boxes.',text:'丢掉 50 箱。'},
    {...limit,quote:'must be at most 15 kg'}, {...limit,role:'method'},
    ...['最多 15 kg。','至少 15 g。','至少 51 kg。','正确答案是 B。','B is the correct answer.', 'B 是正确选项。','5'].map(text=>({...limit,text})),
  ]) {
    const item = parse([given,bad]);
    expect(item.guide?.points,JSON.stringify(bad)).toEqual([given]);
    expect(quizKey(item)).toBe(quizKey(ok));
  }
});

it('旧题已有步骤时只补要点，今日复习按错题快照核对归属，补读不改排期或原题',async()=>{
  const previous = {...reading,points:undefined};
  await scenario((p,i)=>i===0 ? block({...guided,guide:previous}) : i===1 ? choices(p,[0])
    : JSON.stringify({points:reading.points, steps:reading.steps.slice(1), feedback:['改动','改动']}),
    async ({post,raw,calls,path,bookId,chapterId,store})=>{
      const done=(await post(path+'/generate')).at(-1);
      const id=done.node.quality.quizzes[0].id;
      const url=path+'/nodes/'+done.nodeId+'/quiz';
      const first=await post(url,{action:'guide',from:1,questionHash:id});
      expect(first.guide).toEqual(reading);
      expect(calls[2]!.instructions).toContain('guide.points');
      expect(JSON.parse(calls[2]!.messages[0]!.content)).toEqual({question:guided.question,options:guided.options});
      await post('/api/books/'+bookId+'/quiz-attempts',{nodeId:done.nodeId,chapterId,questionHash:id,
        questionText:guided.question,options:guided.options,selectedIndex:1,correctIndex:0});
      const before=store.reviewEngine.getDueSummary().cards;
      const input={action:'review-guide',cardId:before[0]!.id,questionHash:hashQuizQuestion(guided.question,guided.options)};
      expect((await raw(url,{...input,questionHash:'changed'})).ok).toBe(false);
      expect((await raw(path+'/nodes/wrong/quiz',input)).ok).toBe(false);
      expect(calls).toHaveLength(3);
      expect((await post(url,input)).guide).toEqual(reading);
      expect(JSON.parse(calls[3]!.messages[0]!.content)).toEqual({question:guided.question,options:guided.options});
      expect(store.reviewEngine.getDueSummary().cards).toEqual(before);
      expect(before[0]?.prompt.guide?.points).toBeUndefined();
      expect(await store.listQuizAttempts(bookId)).toHaveLength(1);
    });
});

it('独立盲解完全隔离阅读引导，错题快照和单书恢复保留经解析的引导', async () => {
  await scenario((p,i)=>i===0 ? block(guided) : choices(p,[0]), async ({post,calls,store,path,bookId,chapterId})=>{
    const result=(await post(path+'/generate')).at(-1);
    expect(result.type).toBe('done');
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[1]!.messages[0]!.content).items).toEqual([{id:'q1',question:guided.question,options:guided.options}]);
    expect(calls[1]!.messages[0]!.content).not.toMatch(/包括界限|正好符合|feedback|steps|points|座位数/);
    const [hit] = await store.searchNodes('fewest');
    for (const preview of [hit?.snippet,condenseMarkdownContext(result.node.content,2000)]) {
      expect(preview).toContain('fewest');
      expect(preview).not.toMatch(/answerLetter|answerText|正好符合|feedback|steps|points|座位数|hint|正好四个/);
    }
    const id=result.node.quality.quizzes[0].id;
    await post('/api/books/'+bookId+'/quiz-attempts',{nodeId:result.nodeId,chapterId,questionHash:id,
      questionText:guided.question,options:guided.options,selectedIndex:1,correctIndex:0});
    expect(store.reviewEngine.getDueSummary().cards[0]?.prompt.guide).toEqual(reading);
    const copy=await store.restoreBackup(await store.exportBackup(bookId));
    expect(store.reviewEngine.getDueSummary({bookId:copy.id}).cards[0]?.prompt.guide).toEqual(reading);
    expect(exportBookMarkdown(copy)).toContain('是否包括界限本身');
    expect(exportBookMarkdown(copy)).toContain('要找最少需要的座位数');
    expect(store.reviewEngine.exportAnkiTsv(bookId)).toContain('至少要有四个座位');
    const answer=await post(path+'/nodes/'+result.nodeId+'/quiz',{action:'guide',from:1,questionHash:id});
    expect(answer.guide).toEqual(reading);
    expect(calls).toHaveLength(2);
  });
});

it('复习档仅补题意，不出步骤、不允许改题，导出直接展示题目和解析，切回后恢复练习',async()=>{
  await scenario((p,i)=>i===0 ? block({...guided,guide:{...reading,points:undefined}}) : i===1 ? choices(p,[0]) : JSON.stringify(reading),
    async ({post,raw,calls,store,path,bookId})=>{
      const done=(await post(path+'/generate')).at(-1);
      const target={from:1,questionHash:done.node.quality.quizzes[0].id};
      const url=path+'/nodes/'+done.nodeId+'/quiz';
      const book=await store.setBookLearningMode(bookId,'review');
      const text=exportBookMarkdown(book);
      expect(text).toContain(guided.question);
      expect(text).toContain(guided.explanation);
      expect(text).not.toMatch(/分步读题|是否包括界限|随堂小测/);
      expect((await raw(url,{...target,action:'replace'})).ok).toBe(false);
      expect((await raw(url,{...target,action:'confirm',index:0})).ok).toBe(false);
      const result=await post(url,{...target,action:'guide'});
      expect(result.guide).toEqual({foreign:true,steps:[],points:reading.points});
      expect(calls).toHaveLength(3);
      expect(calls[2]!.instructions).not.toContain('answerLetter');
      expect(await store.listQuizAttempts(bookId)).toHaveLength(0);
      const deep=await store.setBookLearningMode(bookId,'deep');
      expect(exportBookMarkdown(deep)).toContain('是否包括界限本身');
    });
});

it('旧题由读者主动补读，不发答案与书本资料，不改题、不记分、不重写版本',async()=>{
  await scenario((p,i)=>i===0 ? block({...guided,guide:undefined}) : i===1 ? choices(p,[0]) : JSON.stringify(reading),
    async ({post,raw,calls,path,bookId,store})=>{
      const done=(await post(path+'/generate')).at(-1);
      const id=done.node.quality.quizzes[0].id;
      const url=path+'/nodes/'+done.nodeId+'/quiz';
      const input={action:'guide',from:1,questionHash:id};
      const before=await store.exportBackup(bookId);
      expect((await raw(url,{...input,from:2})).ok).toBe(false);
      expect((await raw(url,{...input,question:'不能从浏览器任意出题'})).ok).toBe(false);
      expect(calls).toHaveLength(2);
      const result=await post(url,input);
      expect(result.guide).toEqual({foreign:true,points:reading.points,steps:reading.steps});
      expect(JSON.parse(calls[2]!.messages[0]!.content)).toEqual({question:guided.question,options:guided.options});
      expect((await store.exportBackup(bookId))?.chapters).toEqual(before?.chapters);
      expect(await store.listQuizAttempts(bookId)).toHaveLength(0);
    });
});
it('模型生成的同轮三个题块仅盲解一次，分歧题复核一次，本地硬冲突不能绕过，旧成绩用原快照', async () => {
  const wrong = { ...other, answerLetter: 'B', answerText: '5', explanation: '先计算，故选 A。' };
  await scenario(
    (p, i) =>
      i === 0
        ? ['讲解', block(basic), block(triple), block(wrong)].join('\n\n')
        : choices(p, i === 1 ? [0, 1, 0] : [1]),
    async ({ calls, post, store, path, chapterId, bookId, raw }) => {
      const events = await post(path + '/generate');
      const done = events.at(-1);
      expect(done.type).toBe('done');
      expect(calls).toHaveLength(3);
      const blind = calls[1]!.messages[0]!.content;
      expect(blind).not.toMatch(/answerLetter|原始解析保密文本|explanation|hint|answerIndex/);
      expect(blind).toContain('末尾才出现的重要限定');
      expect(JSON.parse(calls[2]!.messages[0]!.content).items).toHaveLength(1);
      expect(done.node.usage.inputTokens).toBe(150);
      const checks = done.node.quality.quizzes;
      expect(checks.map((q: any) => q.status)).toEqual(['verified', 'conflict', 'conflict']);
      const endpoint = '/api/books/' + bookId + '/quiz-attempts';
      const attempt = {
        chapterId,
        nodeId: done.nodeId,
        questionText: basic.question,
        options: basic.options,
        selectedIndex: 1,
        correctIndex: 0,
        questionHash: checks[0].id,
      };
      for (const payload of [
        { ...attempt, correctIndex: 1 },
        { ...attempt, questionText: other.question, questionHash: checks[2].id, correctIndex: 1 },
        { ...attempt, questionText: triple.question, questionHash: checks[1].id, verified: true },
        {
          ...attempt,
          questionText: triple.question,
          questionHash: hashQuizQuestion(triple.question, triple.options),
        },
        { ...attempt, options: ['9', '5'] },
        { ...attempt, questionHash: 'qh_fake' },
      ])
        expect((await raw(endpoint, payload)).ok).toBe(false);
      expect(await store.listQuizAttempts(bookId)).toHaveLength(0);
      expect(store.reviewEngine.getDueSummary().totalCards).toBe(0);
      expect((await post(endpoint, attempt)).attempt).toMatchObject({ isCorrect: false, correctIndex: 0 });
      expect((await post('/api/books/' + bookId + '/quiz-answers', {}, 'GET')).answers[0]).toMatchObject({
        correctIndex: 0,
        selectedIndex: 1,
        isCorrect: false,
      });
      expect(store.reviewEngine.getDueSummary().totalCards).toBe(1);
      const copy = await store.restoreBackup(await store.exportBackup(bookId));
      expect(copy.chapters[0]!.nodes[done.nodeId]!.quality.quizzes).toEqual(checks);
      expect(calls).toHaveLength(3);
    },
  );
});

it('手动确认只改冲突题并归档，切换版本仍隔离，同组第二题保存结果不变', async () => {
  const wrong = { ...basic, answerLetter: 'B', answerText: '5' };
  await scenario(
    (p, i) => (i === 0 ? block({ items: [wrong, other] }) : choices(p, [0, 0])),
    async ({ post, raw, path, bookId, chapterId, store, calls }) => {
      const original = (await post(path + '/generate')).at(-1).node;
      const base = path + '/nodes/' + original.id;
      const [first, second] = original.quality.quizzes;
      expect(first.status).toBe('conflict');
      const submit = '/api/books/' + bookId + '/quiz-attempts';
      const fields = {
        chapterId,
        nodeId: original.id,
        questionHash: second.id,
        questionText: other.question,
        options: other.options,
        selectedIndex: 1,
        correctIndex: 0,
      };
      await post(submit, fields);
      const fix = { action: 'confirm', questionHash: first.id, from: 1, index: 0 };
      const { node } = await post(base + '/quiz', fix);
      expect(node).toMatchObject({ version: 2, versionCount: 2 });
      const rows = quizzesIn(node.content);
      expect(rows[0]!.item.answerIndex).toBe(0);
      expect(rows[0]!.item.conflict).toBeUndefined();
      expect(rows[1]!.item.question).toBe(other.question);
      const check = node.quality.quizzes.find((q: any) => q.status === 'confirmed');
      expect(check.id).not.toBe(first.id);
      expect(node.quality.quizzes).toContainEqual(second);
      expect((await raw(base + '/quiz', fix)).ok).toBe(false);
      await post(submit, {
        ...fields,
        questionHash: check.id,
        questionText: basic.question,
        selectedIndex: 0,
        version: 2,
      });
      const old = await post(base + '/version', { from: 2, version: 1 }, 'PATCH');
      expect(old.node.quality).toEqual(original.quality);
      expect((await raw(submit, { ...fields, version: 2 })).ok).toBe(false);
      expect(
        (await raw(submit, { ...fields, questionHash: first.id, questionText: basic.question, correctIndex: 1 })).ok,
      ).toBe(false);
      expect(await store.listQuizAttempts(bookId)).toHaveLength(2);
      expect((await store.exportBackup(bookId))!.answerVersions![0]!.answer.quality?.quizzes).toContainEqual(check);
      expect(calls).toHaveLength(2);
    },
  );
});

it('只重出指定一题并再次盲解，不改变其他正文、引用和同组题', async () => {
  const wrong = { ...basic, answerLetter: 'B', answerText: '5' };
  const next = { ...basic, question: '2 的两倍为多少？' };
  await scenario(
    (p, i) =>
      [
        () => '开头\n\n' + block([wrong, other]) + '\n\n结尾 [S1:L1]',
        () => choices(p, [0, 0]),
        () => JSON.stringify(next),
        () => choices(p, [0]),
      ][i]!(),
    async ({ post, path, calls }) => {
      const old = (await post(path + '/generate')).at(-1).node;
      const { node } = await post(path + '/nodes/' + old.id + '/quiz', {
        action: 'replace',
        from: 1,
        questionHash: old.quality.quizzes[0].id,
      });
      expect(node.content.startsWith('开头')).toBe(true);
      expect(node.content.endsWith('结尾 [S1:L1]')).toBe(true);
      expect(node.citations).toEqual(old.citations);
      expect(quizzesIn(node.content).map(q => q.item.question)).toEqual([next.question, other.question]);
      expect(node.quality.quizzes.map((x: any) => x.status)).toEqual(['verified', 'verified']);
      expect(calls).toHaveLength(4);
    },
  );
});

const lesson = [
  '### 平均数',
  '**题目** 自拟。三次观测值的总和为 12，平均数是多少？',
  '**怎么想** 平均数表示把总量平均分给每一次观测。三次同等重要，所以把总和分成三份。[S1:L1]',
  '**卷面答案** 平均数等于总和除以观测次数，12 ÷ 3 = 4。',
].join('\n');
function judgement(p: StreamTextParams, status: string, reason = '已重新计算。') {
  const { items } = JSON.parse(p.messages[0]!.content);
  return JSON.stringify(items.map((item: { id: string }) => ({ id: item.id, status, reason })));
}
it('审校使用本轮完整摘录，算错或证据反转只修一次，合并模型消耗，核对状态跟随版本和备份', async () => {
  await scenario(
    (p, i) =>
      i === 0 ? lesson.replace('= 4', '= 5') : i === 1 ? judgement(p, 'conflict', '平均数计算错误。') : lesson,
    async ({ calls, post, path, store, bookId }) => {
      const response = await post(path + '/generate');
      const done = response.at(-1);
      expect(calls).toHaveLength(3);
      expect(calls[1]!.messages).toHaveLength(1);
      expect(calls[1]!.messages[0]!.content).toContain('末尾才出现的重要限定');
      expect(calls[1]!.messages[0]!.content).not.toContain('本章清单');
      expect(calls[2]!.messages.at(-1)!.content).toContain('只修正');
      expect(done.type).toBe('done');
      expect(done.node.content).toBe(lesson);
      expect(done.node.quality.review).toMatchObject([{ status: 'corrected', name: '平均数' }]);
      expect(done.node.usage.inputTokens).toBe(150);
      const copy = await store.restoreBackup(await store.exportBackup(bookId));
      expect(copy.chapters[0]!.nodes[done.nodeId]!.quality).toEqual(done.node.quality);
    },
    'review',
  );
});
it.each(['uncertain', 'bad-json', 'outage', 'clear'])('摘录不足或服务失败保留原文，不自动重写 (%s)', async status => {
  await scenario(
    (p, i) => {
      if (!i) return lesson;
      if (status === 'outage') throw Error('offline');
      if (status === 'bad-json') return 'unknown';
      return judgement(p, status);
    },
    async ({ post, path, calls }) => {
      const done = (await post(path + '/generate')).at(-1);
      expect(done.type).toBe('done');
      expect(done.node.content).toBe(lesson);
      expect(calls).toHaveLength(2);
      expect(done.node.quality.review[0].status).toBe(
        ['uncertain', 'clear'].includes(status) ? status : 'unverified',
      );
    },
    'review',
  );
});
it.each(['删成缺口', '只换措辞'])('补稿%s不能解除原题的核对提示', async kind => {
  const wrong = lesson.replace('12 ÷ 3 = 4', '平均数应为 6');
  const edit = kind === '删成缺口'
    ? '### 平均数\n**材料缺口** 资料里没有说明如何计算平均数，请核对原始材料。'
    : wrong.replace('应为 6', '所以是 6');
  await scenario(
    (p, i) => i === 0 ? wrong : i === 1 ? judgement(p, 'conflict', '总和除以三应为四。') : edit,
    async ({ post, path, calls }) => {
      const done = (await post(path + '/generate')).at(-1);
      expect(calls).toHaveLength(3);
      expect(done.node.content).toContain('三次观测值');
      const note = done.node.quality.review[0];
      expect(note.reason).toContain('总和除以三应为四');
      if (kind === '删成缺口') expect(note.status).toBe('conflict');
    },
    'review',
  );
});
it('复核冲突且修正服务失败时保留可读原稿，局部提示存疑', async () => {
  await scenario(
    (p, i) => {
      if (!i) return lesson;
      if (i === 1) return judgement(p, 'conflict', '定义与材料不一致。');
      throw Error('provider unavailable');
    },
    async ({ post, path, calls }) => {
      const done = (await post(path + '/generate')).at(-1);
      expect(done.type).toBe('done');
      expect(done.node.content).toBe(lesson);
      expect(calls).toHaveLength(3);
      expect(done.node.quality.review[0].status).toBe('conflict');
    },
    'review',
  );
});
it('手动核对失败时提供连接指引，不回显服务原始报错或更改原文', async () => {
  const lesson = '已经生成的原稿 [S1:L1]。';
  await scenario(
    (_p, i) => {
      if (!i) return lesson;
      throw new Error('private service detail');
    },
    async ({ post, path, store, bookId }) => {
      const done = (await post(path + '/generate')).at(-1);
      const result = await post(path + '/nodes/' + done.nodeId + '/check', { from: 1 });
      expect(result.note).toMatchObject({ status: 'unverified', reason: expect.stringMatching(/连接.*重试/) });
      expect(JSON.stringify(result)).not.toContain('private service detail');
      expect((await store.getBook(bookId))?.chapters[0]?.nodes[done.nodeId]?.content).toBe(lesson);
    },
  );
});

it('普通速查默认不审校，手动核对只取已引用原文并跳过草稿，状态独立于旧版本', async () => {
  await scenario(
    (p, i) => (!i ? '解释 [S1:L1]。' : judgement(p, 'clear')),
    async ({ post, path, calls, raw }) => {
      const done = (await post(path + '/generate')).at(-1);
      expect(calls).toHaveLength(1);
      const url = path + '/nodes/' + done.nodeId + '/check';
      const result = await post(url, { from: 1 });
      expect(result.note.status).toBe('clear');
      expect(calls[1]!.messages[0]!.content).toContain('末尾才出现的重要限定');
      expect((await raw(url, { from: 3 })).ok).toBe(false);
      expect(calls).toHaveLength(2);
    },
  );
});

it('多轮问答独立核对，版本／原题与追问隔离，Markdown 不把存疑答案写成参考答案', async () => {
  await scenario(
    (p, i) => {
      if (p.instructions.startsWith('小测盲解')) return choices(p, [0]);
      if (p.instructions.startsWith('小测仲裁')) return choices(p, [0]);
      if (i === 0) return '讲解内容。';
      if (i === 1) return '旁支正文。\n\n' + block(basic);
      return (
        '追问回复。\n\n~~~quiz\n' +
        JSON.stringify({ ...basic, answerLetter: 'B', answerText: '5', explanation: '这里选 B。' }) +
        '\n~~~'
      );
    },
    async ({ post, path, raw, bookId, store, chapterId }) => {
      const root = (await post(path + '/generate')).at(-1).node;
      const leaf = (await post(path + '/nodes/' + root.id + '/ask', { role: 'leaf', question: '解释一道题' })).at(
        -1,
      ).node;
      const base = path + '/nodes/' + leaf.id;
      const node = (await post(base + '/turns', { question: '再举一例' })).at(-1).node;
      const turn = node.turns[0],
        pending = turn.quality.quizzes[0],
        ok = node.quality.quizzes[0];
      expect(ok.status).toBe('verified');
      expect(pending.status).toBe('conflict');
      expect(ok.id).not.toBe(pending.id);
      const body = {
        chapterId,
        nodeId: leaf.id,
        version: 1,
        selectedIndex: 0,
        questionHash: ok.id,
        questionText: basic.question,
        options: basic.options,
        correctIndex: 0,
      };
      const endpoint = '/api/books/' + bookId + '/quiz-attempts';
      for (const data of [
        { ...body, turnId: turn.id },
        { ...body, questionHash: pending.id, correctIndex: 1 },
        { ...body, turnId: turn.id, questionHash: pending.id, correctIndex: 1 },
      ]) {
        expect((await raw(endpoint, data)).ok).toBe(false);
      }
      const md = exportBookMarkdown((await store.getBook(bookId))!);
      expect(md).toContain('答案存疑');
      expect(md).not.toContain('这里选 B');
      const result = await post(base + '/quiz', {
        action: 'confirm',
        from: 1,
        turnId: turn.id,
        index: 0,
        questionHash: pending.id,
      });
      expect(result.node.quality).toEqual(node.quality);
      expect(result.node.turns[0].version).toBe(2);
      expect(result.node.turns[0].quality.quizzes[0].status).toBe('confirmed');
      expect((await post(endpoint, body)).attempt.isCorrect).toBe(true);
    },
  );
});

it('核对服务异常时显示未核验但可以作答，本地明确冲突仍不能放行', async () => {
  await scenario(
    (_p, i) => {
      if (!i) return block([basic, { ...other, answerText: '5' }]);
      throw Error('offline');
    },
    async ({ post, raw, path, bookId, chapterId, calls }) => {
      const events = await post(path + '/generate');
      expect(events.map((e: any) => e.type)).toContain('checking');
      const node = events.at(-1).node;
      const [one, two] = node.quality.quizzes;
      expect([one.status, two.status]).toEqual(['unverified', 'conflict']);
      const url = '/api/books/' + bookId + '/quiz-attempts';
      const data = {
        chapterId,
        nodeId: node.id,
        questionHash: one.id,
        questionText: basic.question,
        options: basic.options,
        selectedIndex: 0,
        correctIndex: 0,
      };
      expect((await post(url, data)).attempt.isCorrect).toBe(true);
      expect((await raw(url, { ...data, questionHash: two.id, questionText: other.question })).ok).toBe(false);
      expect(calls.length).toBe(2);
    },
  );
});
it('复习讲解校正后即使夹带旧式题卡，也不触发额外小测判分', async () => {
  const draft = lesson + '\n\n' + block(basic);
  await scenario(
    (p, i) => {
      if (i === 0) return draft;
      if (i === 1) return judgement(p, 'conflict', '方法有误');
      if (i === 2) return draft.replace('三次同等重要', '三次采用同一尺度且同等重要');
      return choices(p, [0]);
    },
    async ({ post, path, calls }) => {
      const events = await post(path + '/generate');
      expect(calls).toHaveLength(3);
      expect(events.at(-1).node.quality?.quizzes).toBeUndefined();
      expect(events.some((e: {kind?:string})=>e.kind==='quiz')).toBe(false);
    },
    'review',
  );
});
it('重出途中切换版本或手动修正，迟到的新题不能覆盖当前版本', async () => {
  const wrong = { ...basic, answerLetter: 'B', answerText: '5' };
  let notify!: () => void, finish!: () => void;
  const started = new Promise<void>(r => {
    notify = r;
  });
  const held = new Promise<void>(r => {
    finish = r;
  });
  await scenario(
    async (p, i) => {
      if (i === 0) return block(wrong);
      if (p.instructions.startsWith('重新出一道')) {
        notify();
        await held;
        return JSON.stringify({ ...basic, question: '另一题' });
      }
      return choices(p, [0]);
    },
    async ({ post, path, raw, bookId, chapterId, store }) => {
      const old = (await post(path + '/generate')).at(-1).node;
      const url = path + '/nodes/' + old.id + '/quiz';
      const params = { from: 1, questionHash: old.quality.quizzes[0].id };
      const late = raw(url, { ...params, action: 'replace' });
      await started;
      try {
        expect((await raw(url, { ...params, action: 'confirm', index: 0 })).status).toBe(409);
        await store.mutateBook(bookId, b => {
          b.chapters[0]!.nodes[old.id]!.content = '独立新稿';
        });
      } finally {
        finish();
      }
      expect((await late).ok).toBe(false);
      const saved = (await store.getBook(bookId))!.chapters.find(c => c.id === chapterId)!.nodes[old.id]!;
      expect(saved.content).toBe('独立新稿');
      expect(saved.versionCount).toBeUndefined();
    },
  );
});
it('备份里的核验结果不能移植到别的题目或重复使用题号', async () => {
  await scenario(
    (p, i) => (i === 0 ? block([basic, other]) : choices(p, [0, 0])),
    async ({ post, path, bookId, store }) => {
      const old = (await post(path + '/generate')).at(-1).node;
      const backup = (await store.exportBackup(bookId))!;
      const quizzes = backup.chapters[0]!.nodes[old.id]!.quality!.quizzes!;
      const id = quizzes[0]!.id;
      quizzes[0]!.id = quizzes[1]!.id;
      await expect(store.restoreBackup(backup)).rejects.toThrow(/核验|题号/);
      quizzes[0]!.id = id;
      backup.chapters[0]!.nodes[old.id]!.content = block({ ...basic, question: '替换题' });
      await expect(store.restoreBackup(backup)).rejects.toThrow(/核验|题目/);
    },
  );
});

it('重写期间停止盲解，即便上游忽略取消，仍保留原稿和旧题核验记录', async () => {
  let notify!: () => void, finish!: () => void;
  const started = new Promise<void>(r => {
    notify = r;
  });
  const held = new Promise<void>(r => {
    finish = r;
  });
  await scenario(
    async (p, i) => {
      if (i === 0) return '第一稿\n\n' + block(basic);
      if (i === 2) return '第二稿\n\n' + block(other);
      if (i === 3) {
        notify();
        await held;
      }
      return choices(p, [0]);
    },
    async ({ calls, post, raw, path, bookId, store }) => {
      const previous = (await post(path + '/generate')).at(-1).node;
      const read = async () => (await store.getBook(bookId))!.chapters[0]!.nodes[previous.id]!;
      try {
        const response = await raw(path + '/generate', { regenerate: true });
        await started;
        expect((await read()).generationToken).toBeTruthy();
        await response.body!.cancel();
        await expect.poll(async () => (await read()).generationToken).toBeUndefined();
        expect(calls[3]?.signal?.aborted).toBe(true);
      } finally {
        finish();
      }
      const current = await read();
      expect(current.quality).toEqual(previous.quality);
      expect(current.content).toEqual(previous.content);
      expect(current.status).toBe('ready');
      expect(current.versionCount).toBeUndefined();
      expect(calls).toHaveLength(4);
    },
  );
});

it('用波浪线围起的小测含术语标记时，导出不能丢失存疑状态', async () => {
  const raw = JSON.stringify({ ...basic, question: '求[[平均数]]时该如何处理？' });
  await scenario(
    (p, i) => (!i ? ['~~~quiz', raw, '~~~'].join('\n') : choices(p, [1])),
    async ({ post, path, store, bookId }) => {
      const node = (await post(path + '/generate')).at(-1).node;
      expect(node.quality.quizzes[0].status).toBe('conflict');
      const md = exportBookMarkdown((await store.getBook(bookId))!);
      expect(md).toContain('答案存疑');
      expect(md).not.toContain('参考答案');
    },
  );
});

it.each(['unavailable', 'arithmetic'])('补写未完成时保留通过的讲解，为漏项保留明确占位 (%s)', async kind => {
  const task = (name: string) => ({ name, scope: [name], examples: [] as string[], support: [] as string[] });
  const reading = lesson.replace('[S1:L1]', '');
  const prompt = { instructions: '按考法讲解', messages: [], evidence: '', availableCitations: [] };
  let attempts = 0;
  const session = qualitySession(
    {
      async streamText(p) {
        attempts++;
        if (attempts === 2 && kind === 'unavailable') throw Error('上游超时');
        const text =
          attempts === 1 ? judgement(p, 'uncertain') : reading.replace('平均数', '样本均值').replace('= 4', '= 9');
        return { text, modelUsed: 'fixture', providerUsed: 'api-key' };
      },
    },
    new AbortController().signal,
  );
  const pending = checkReviewLesson(
    reading,
    prompt,
    { tasks: [task('平均数'), task('样本均值')], hasSources: false },
    session,
  );
  await expect(pending).rejects.toMatchObject({
    code: 'review_incomplete',
    partial: expect.stringContaining(reading + '\n\n### 样本均值\n\n**讲解待核**'),
  });
  expect(attempts).toBe(2);
});

it.each([true, false])('旧题同题面有不同解析，修正另一题后仍能逐题辨认、恢复备份，答案分歧为 %s', async disagree => {
  const wrong = { question: basic.question, options: basic.options, answer: 1, explanation: '应选 A。' };
  const example = { question: '五减一得几？', options: basic.options, answer: 0, explanation: '5 - 1 = 4。' };
  const extra = { ...example, answer: disagree ? 1 : 0, explanation: '用减法。' };
  await scenario(
    () => '已有讲解',
    async ({ post, path, store, bookId, chapterId, calls }) => {
      const old = (await post(path + '/generate')).at(-1).node;
      await store.mutateBook(bookId, b => {
        b.chapters[0]!.nodes[old.id]!.content = block([wrong, example, extra]);
      });
      const { node } = await post(path + '/nodes/' + old.id + '/quiz', {
        action: 'confirm',
        from: 1,
        index: 0,
        questionHash: hashQuizQuestion(wrong.question, wrong.options),
      });
      const checks = node.quality.quizzes;
      const backup = (await store.exportBackup(bookId))!;
      const copy = await store.restoreBackup(backup);
      expect(copy.chapters[0]!.nodes[old.id]!.quality?.quizzes).toEqual(checks);
      expect(new Set(checks.map((c: { id: string }) => c.id)).size).toBe(3);
      expect(checks[1].id).toBe(hashQuizQuestion(example.question, example.options));
      expect(checks.slice(1).map((c: { status: string }) => c.status)).toEqual(
        Array(2).fill(disagree ? 'conflict' : 'unverified'),
      );
      const attempt = store.saveQuizAttempt({
        bookId,
        chapterId,
        nodeId: old.id,
        questionHash: checks[1].id,
        questionText: example.question,
        options: example.options,
        selectedIndex: 0,
        correctIndex: 0,
      });
      if (disagree) await expect(attempt).rejects.toThrow(/存疑/);
      else await expect(attempt).resolves.toMatchObject({ isCorrect: true });
      expect(calls).toHaveLength(1);
    },
  );
});
