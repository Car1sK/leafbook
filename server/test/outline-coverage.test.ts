import { expect, it } from 'vitest';
import { generateReviewOutline, reviewGaps } from '../src/ai/outline-coverage.js';
import { reviewInventory } from '../src/ai/review-materials.js';
import { buildReviewOutlinePrompt, compileReviewPlan } from '../src/ai/review-plan.js';
import type { StreamTextParams } from '../src/ai/provider.js';

const source = (title:string, content:string) => ({title, content});
const lessons = Array.from({length:8}, (_,i) => source('Lecture '+(i+1),'Chapter '+(i+1)+'\nTopic '+(i+1)+' and worked examples.'));
const one = { title:'判别样本', summary:'抽样误差', methods:[{name:'判断样本',sourceRefs:['S1']}] };
const early = { ...one, summary:'简略复习分布', methods:[{name:'识别分布',sourceRefs:['S1','S2','S3','S4']}] };
const later = { title:'估计参数', summary:'详细讲解估计量',methods:[{name:'估计总体',sourceRefs:['S5','S6','S7','S8']}] };

it('局部考试措辞、网页标签和推导中的排除不产生全局范围，也不影响真的考纲',()=>{
  const notes = source('Lecture notes','<html><style>.q{color:red}</style><body><h4>两种变形（考试范围）</h4><p>若 \\(x=4\\)，取 \\(a\\,dx\\)</p><p>不要求你找更复杂的解法</p><p>排除该点。</p></body></html>');
  const req = {title:'跨学科课程',sources:[notes,source('Lab','本章主要考查光源\n排除分母为零的情况。'),source('Lab 2','Use this for the exam (exam scope)\nDistance') ]};
  const inv=reviewInventory(req);
  expect(inv.scopeDocs).toEqual([]);
  expect(inv.required).toEqual([]);
  expect(inv.excluded).toEqual([]);
  expect(inv.digest).not.toMatch(/<h4|<\/p>|color:red/);
  const scoped = reviewInventory({...req,sources:[...req.sources,source('考试通知','本次考试范围：抽样误差、置信区间。\n不考：假设检验')]});
  expect(scoped.required.map(t=>t.label)).toEqual(['抽样误差','置信区间']);
  expect(scoped.excluded.map(t=>t.label)).toEqual(['假设检验']);
});

it('不同考试的考点和排除互不污染，明确点名的目标优先',()=>{
  const sources=[source('Midterm 1 Topics','1. Heat\n2. Flow\nExcluded: Energy'),source('mid2topic','Topics for Engineering Mid-Term 2\nEnergy\nPower'),source('Final exam scope','Exam scope: Work')];
  for(const [title,want] of [['只复习期中二',['Energy','Power']],['Final exam',['Work']],['Midterm 1',['Heat','Flow']]] as const){
    const inv=reviewInventory({title,sources});
    expect(inv.required.map(r=>r.label)).toEqual(want);
    if(title!=='Midterm 1')expect(inv.excluded).toEqual([]);
  }
  const all=reviewInventory({title:'Mid1、Mid2之前简略，Mid2之后详细',sources});
  expect(all.required).toHaveLength(0);
  expect(all.excluded).toHaveLength(0);
  expect(all.intent.splitDepth).toBe(true);
  const specified=reviewInventory({title:'Midterm 1',focusDirective:'只考：Energy。',sources});
  expect(specified.required.map(r=>r.label)).toEqual(['Energy']);
  expect(specified.excluded).toEqual([]);
});

it('用户排除的文件不被方法或题号重新挂回，缩小复习范围时不按文件数凑章',()=>{
  const input={title:'只看 S1，忽略 S2',sources:[source('Quiz','Question 1: Area?'),source('Quiz 2','Question 2: Range?'),...lessons]};
  const inv=reviewInventory(input);
  const plan=compileReviewPlan(inv,{chapters:[{title:'例题',methods:[{name:'求面积',sourceRefs:['S2','S3'],questions:['S2Q1']}]}]});
  expect(plan.chapters[0]?.sourceRefs).toEqual(['S1']);
  expect(reviewGaps(input,inv,plan)).toEqual([]);
  for(const docs of [[...lessons, source('考纲','考试范围：抽样误差。')],Array(20).fill(lessons[0])]){
    const req={title:'课程备考',sources:docs};
    const inventory=reviewInventory(req);
    expect(reviewGaps(req, inventory,compileReviewPlan(inventory,{chapters:[one]}))).toEqual([]);
  }
});

it('只读指定文件时，其余考纲不得覆盖读者要求，单独复习考后内容不补之前的阶段',()=>{
  const input={title:'只看 S1',sources:[source('Lecture 1','传热方程'),source('考试范围','考试范围：税收弹性。')]};
  const inv=reviewInventory(input);
  expect(inv.required).toEqual([]);
  expect(inv.digest).not.toContain('税收弹性');
  expect(compileReviewPlan(inv,{chapters:[{title:'传热方程',sourceRefs:['S1']}]}).chapters.map(c=>c.title)).toEqual(['传热方程']);
  const after = {title:'只复习 Mid2 之后的内容',sources:[source('Lecture 20','Pricing'),source('Midterm 1 Topics','1. Utility'),
    source('Midterm 2 Topics','1. Demand'),source('Final exam scope','Exam scope: Pricing')]};
  const assigned=reviewInventory(after);
  expect(reviewGaps(after,assigned,compileReviewPlan(assigned,{chapters:[one]}))).toEqual([]);
});

it('大量讲义中不同作业的中间题号和题意仍可核对，整行保留且不跨页拼接',()=>{
  const sheets = Array.from({length:3},(_,i)=>source('HW '+(i+1),
    Array.from({length:14},(_,n)=>'## Problem '+(n+1)+'\n情境 '+i+' 的描述。\n给定一个条件，第 '+(n+1)+' 个考法。'+'补充'.repeat(37)).join('\n')));
  const inv=reviewInventory({title:'按题目顺序复习',sources:[...lessons,...sheets,...lessons]});
  for (const entry of inv.entries.slice(8,11)) {
    expect(entry.questions).toHaveLength(14);
    for (const q of entry.questions) {
      expect(q.excerpt).toContain('考法');
      expect(inv.digest).toContain(q.code+' '+q.excerpt);
    }
  }
});

it('漏掉大批独立讲义或阶段详略未落实，只再规划一次，依然缺失时不保存',async()=>{
  const input={title:'Brief review before Midterm II, detailed walkthrough after Midterm II', explanationLanguage:'en' as const, sources:lessons};
  const inv=reviewInventory(input);
  expect(buildReviewOutlinePrompt(input,inv).instructions).toContain('Brief review');
  expect(reviewGaps(input,inv,compileReviewPlan(inv,{chapters:[early,{...later,summary:'仅列名'}]}))).not.toEqual([]);
  for(const fixed of [true,false]){
    const calls:StreamTextParams[]=[];
    const provider={streamText:async(p:StreamTextParams)=>{
      calls.push(p);
      return {providerUsed:'api-key' as const,modelUsed:'mock',text:JSON.stringify({chapters:calls.length===2&&fixed?[early,later]:[one]})};
    }};
    const task=generateReviewOutline(input,inv,provider,new AbortController().signal);
    if(fixed) expect((await task).parsed.chapters).toHaveLength(2);
    else await expect(task).rejects.toThrow(/仍有遗漏|still incomplete/);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.messages.at(-1)!.content).toContain('S8');
  }
});
