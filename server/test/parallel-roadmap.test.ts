import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const reader = String.raw`
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { BookWorkspace } from './components/BookWorkspace';
  import { setLanguagePreferences } from './lib/language';
  import { api } from './lib/api';
  import './styles/themes.css';
  import './styles/app.css';
  import './styles/languages.css';
  const noop = () => {};
  const count=window.count || 5;
  const parts=Array.from({length:count},(_,i)=>({
    id:'p'+(i+1),index:i+1,title:'HW2 · 第 '+(3*i+1)+'、'+(3*i+2)+'、'+(3*i+3)+' 题',
    goal:'按原题顺序讲解本组各小问，解释关键步骤并核对答案。',
    exercise:{sourceIds:['work'],numbers:[3*i+1,3*i+2,3*i+3]},
  }));
  const lesson={id:'hw',index:1,title:'作业逐题精讲',summary:'',keyConcepts:[],rootNodeId:'n1',
    status:window.busy?'generating':'ready',nodes:{},outline:{createdAt:'original',parts}};
  const other={id:'other',index:2,title:'另一个章节',summary:'',keyConcepts:[],nodes:{},status:'pending'};
  const book={id:'book',title:'物理复习',learningMode:'review',chapters:[lesson,other]};
  function add(i,status,content){
    const p=parts[i-1], id=p.nodeId='n'+i;
    lesson.nodes[id]={id,parentId:null,childrenIds:[],kind:i===1?'lecture':'trunk',
      status,content,outlinePartId:p.id,title:p.title};
    const ids=parts.flatMap(p=>p.nodeId?[p.nodeId]:[]);
    ids.forEach((k,j)=>Object.assign(lesson.nodes[k],{parentId:ids[j-1]||null,childrenIds:ids.slice(j+1,j+2)}));
    return structuredClone(lesson.nodes[id]);
  }
  add(1,window.busy?'streaming':'ready','第一节原文。');
  if(window.draft) add(window.draft,'error','需要保留的断点原文');
  window.requests=[];
  window.stopped=[];
  window.controls={};
  api.latestQuizAnswers=async()=>({answers:[]});
  window.reads=0;
  let previous;
  api.getBook=async()=>{
    window.reads++;
    const snapshot = previous || structuredClone(book);
    previous=undefined;
    return {book:snapshot};
  };
  api.streamGenerateChapterPart=(_,chapterId,partId,{onEvent,signal})=>new Promise(resolve=>{
    const i=Number(partId.slice(1));
    window.requests.push(i);
    const initial=add(i,'streaming','');
    const nodeId=initial.id;
    window.controls[i]={
      start(){
        onEvent({type:'started',nodeId,chapterId,node:initial});
        onEvent({type:'delta',nodeId,delta:'正在讲解 '+i});
      },
      finish(fail=false){
        const n=lesson.nodes[nodeId];
        Object.assign(n,{status:fail?'error':'ready',content:(fail?'部分讲解 ':'完成讲解 ')+i});
        onEvent({type:fail?'error':'done',message:fail?'测试中断':'',chapterId,nodeId,node:structuredClone(n),chapterStatus:lesson.status});
        resolve();
      }
    };
    signal.addEventListener('abort',()=>{
      window.stopped.push(i);
      if (window.slowStop) previous=structuredClone(book);
      Object.assign(lesson.nodes[nodeId],{status:'error',content:'停止保留 '+i});
      resolve();
    });
  });
  function Demo(){
    const [data,set]=useState(()=>structuredClone(book));
    window.current=data.chapters[0];
    window.reopen=()=>set(structuredClone(book));
    window.english=()=>setLanguagePreferences({uiLanguage:'en'});
    return <div className="app-shell">
      <BookWorkspace book={data} theme="folio" layoutMode="read" sidebarOpen={window.innerWidth>=960}
        onBookChange={set} onToast={noop} onBackToShelf={noop} onHeaderTitleChange={noop}
        onLayoutModeChange={noop} onOpenSettings={noop}/>
    </div>;
  }
  document.documentElement.dataset.theme='folio';
  createRoot(document.getElementById('root')).render(<Demo/>);
`;

const step = (page:any,i:number) => page.locator('.chapter-roadmap__item').nth(i-1);
const toggle = (page:any) => page.locator('.chapter-roadmap__toggle');
const generate = (page:any,i:number) => step(page,i).getByRole('button',{name:'讲这一节'});

browserTest('首组还在生成时能同时点其他组，迟到的开头和完成事件不打乱阅读顺序', reader, async page=>{
  await toggle(page).click();
  expect(await generate(page,4).isEnabled()).toBe(true);
  await generate(page,4).click();
  await generate(page,2).click();
  await generate(page,3).click();
  await page.waitForFunction('window.requests.length===3');
  expect(await page.evaluate('window.requests')).toEqual([4,2,3]);
  await page.evaluate('window.controls[3].start(); window.controls[4].start(); window.controls[2].start()');
  await page.waitForFunction('Object.keys(window.current.nodes).length===4');
  expect(await page.evaluate('window.current.nodes.n1.childrenIds')).toEqual(['n2']);
  expect(await page.evaluate('window.current.nodes.n2.childrenIds')).toEqual(['n3']);
  expect(await page.evaluate('window.current.nodes.n3.childrenIds')).toEqual(['n4']);
  expect(await page.evaluate('window.current.nodes.n4.parentId')).toBe('n3');
  expect(await toggle(page).getAttribute('aria-expanded')).toBe('true');
  expect(await step(page,1).getAttribute('aria-current')).toBe('step');
  await page.evaluate('window.controls[4].finish();window.controls[2].finish()');
  await step(page,4).getByText('定位',{exact:true}).waitFor();
  expect(await step(page,3).innerText()).toContain('生成中');
  await page.evaluate('window.controls[3].finish()');
  await page.waitForFunction("window.current.nodes.n3.status==='ready'");
  expect(await page.evaluate('window.requests')).toEqual([4,2,3]);
  expect(await generate(page,5).isEnabled()).toBe(true);
},async page=>{await page.evaluate('window.busy=true');});

browserTest('一键生成未讲作业，首组继续、草稿保留，单独停止或失败不影响其他组',reader,async page=>{
  await toggle(page).click();
  const batch=page.getByRole('button',{name:'生成剩余 4 节', exact:true});
  await batch.click();
  await page.waitForFunction('window.requests.length===4');
  expect(await page.evaluate('window.requests')).toEqual([2,3,4,5]);
  await page.evaluate('[2,3,4,5].forEach(i=>window.controls[i].start())');
  await step(page,3).getByRole('button',{name:'停止',exact:true}).click();
  await step(page,3).getByText('重试这一节',{exact:true}).waitFor();
  expect(await page.evaluate('window.stopped')).toEqual([3]);
  await page.evaluate('window.controls[4].finish(true);window.controls[5].finish();window.controls[2].finish()');
  await step(page,4).getByText('重试这一节',{exact:true}).waitFor();
  await page.waitForFunction("window.current.nodes.n2.status==='ready' && window.current.nodes.n5.status==='ready'");
  expect(await page.evaluate('window.current.nodes.n6.content')).toBe('需要保留的断点原文');
  expect(await page.evaluate('window.current.nodes.n3.content')).toBe('停止保留 3');
  expect(await page.evaluate('window.current.nodes.n1.status')).toBe('streaming');
  expect(await batch.count()).toBe(0);
  await step(page,4).getByText('重试这一节').click();
  await page.waitForFunction('window.requests.length===5');
  await page.evaluate('window.controls[4].start();window.controls[4].finish()');
  await page.waitForFunction("window.current.nodes.n4.status==='ready'");
  expect(await page.evaluate('window.requests')).toEqual([2,3,4,5,4]);
  await step(page,5).getByRole('button',{name:'定位'}).click();
  await page.getByText('完成讲解 5',{exact:true}).waitFor();
  expect(await toggle(page).count()).toBe(1);
},async page=>{await page.evaluate('window.count=6;window.busy=true;window.draft=6');});

browserTest('长提纲分批补位，取消等待不发请求，切到别章后进度不抢阅读位置',reader,async page=>{
  await toggle(page).click();
  await page.getByRole('button',{name:'生成剩余 7 节'}).click();
  await page.waitForFunction('window.requests.length===5');
  expect(await page.evaluate('window.requests')).toEqual([2,3,4,5,6]);
  await step(page,7).getByRole('button',{name:'取消排队'}).click();
  await generate(page,7).waitFor();
  await page.evaluate('[2,3,4,5,6].forEach(i=>window.controls[i].start())');
  await page.locator('.toc-item').nth(1).click();
  await page.evaluate('window.controls[4].finish()');
  await page.waitForFunction('window.requests.length===6');
  expect(await page.evaluate('window.requests')).toEqual([2,3,4,5,6,8]);
  await page.evaluate('window.controls[8].start();[6,8,2,5,3].forEach(i=>window.controls[i].finish())');
  await page.waitForFunction("window.current.nodes.n3.status==='ready'");
  expect(await page.getByRole('button',{name:'开始本章'}).isVisible()).toBe(true);
  await page.locator('.toc-item').first().click();
  await toggle(page).click();
  await generate(page,7).waitFor();
  expect(await page.locator('.chapter-roadmap__summary').innerText()).toContain('7 / 8');
  expect(await page.locator('.sidebar__meta').innerText()).toContain('0 / 2');
},async page=>{await page.evaluate('window.count=8');});

browserTest('停止后第一次回读仍在写时等待保存，排队的小节自动补位，完成不逐节重读书库', reader, async page=>{
  await page.getByRole('button',{name:'生成剩余 6 节'}).click();
  await page.waitForFunction('window.requests.length===5');
  await page.evaluate('[2,3,4,5,6].forEach(i=>window.controls[i].start())');
  await step(page,2).getByRole('button',{name:'停止',exact:true}).click();
  await page.waitForFunction('window.requests.includes(7)');
  await step(page,2).getByText('重试这一节').waitFor();
  expect(await page.evaluate('window.current.nodes.n2.content')).toBe('停止保留 2');
  const reads=await page.evaluate('window.reads');
  await page.evaluate('window.controls[7].start(); [3,4,5,6,7].forEach(i=>window.controls[i].finish())');
  await page.waitForFunction("window.current.nodes.n7.status==='ready'");
  expect(await page.evaluate('window.reads')).toBeLessThanOrEqual(reads+1);
},async page=>{await page.evaluate('window.count=7;window.slowStop=true');});

browserTest('排队重试占用本节的所有生成入口，取消后可从断点继续',reader,async page=>{
  await toggle(page).click();
  await page.getByRole('button',{name:'生成剩余 5 节'}).click();
  await page.waitForFunction('window.requests.length===5');
  const draft=page.locator('[data-trunk-id="n2"]');
  const resume=draft.getByRole('button',{name:'从断点继续'});
  expect(await resume.isEnabled()).toBe(true);
  await step(page,2).getByRole('button',{name:'重试这一节'}).click();
  await step(page,2).getByText('排队中',{exact:true}).waitFor();
  expect(await resume.count() && await resume.isEnabled()).toBeFalsy();
  expect(await draft.getByText('需要保留的断点原文').count()).toBe(1);
  await step(page,2).getByText('取消排队').click();
  expect(await resume.isEnabled()).toBe(true);
  expect(await page.evaluate('window.requests')).toEqual([3,4,5,6,7]);
},async page=>{await page.evaluate('window.count=7;window.draft=2');});

browserTest('长作业可取消尚未启动的组，不停止正在写的内容，三主题窄屏中英文操作均可见',reader,async page=>{
  await toggle(page).click();
  await page.getByRole('button',{name:'生成剩余 8 节'}).click();
  await page.waitForFunction('window.requests.length===5');
  await page.evaluate('window.requests.forEach(i=>window.controls[i].start())');
  await step(page,7).getByText('排队中').waitFor();
  await page.evaluate('window.english()');
  const cancel=page.getByRole('button',{name:'Cancel 3 queued sections'});
  await cancel.waitFor();
  for (const theme of ['folio','obsidian','swiss']){
    await page.evaluate((t:string)=>{document.documentElement.dataset.theme=t;},theme);
    await step(page,9).getByText('Queued',{exact:true}).scrollIntoViewIfNeeded();
    expect(await page.locator('.chapter-roadmap').evaluate((el:HTMLElement)=>
      [el,...el.querySelectorAll<HTMLElement>('.chapter-roadmap__list,li,button')].every(n=>n.scrollWidth<=n.clientWidth+1))).toBe(true);
  }
  await cancel.click();
  await page.evaluate('[6,4,3,5,2].forEach(i=>window.controls[i].finish())');
  await page.waitForFunction("window.current.nodes.n2.status==='ready'");
  expect(await page.evaluate('window.requests')).toEqual([2,3,4,5,6]);
  expect(await page.evaluate('window.stopped')).toEqual([]);
  await page.getByRole('button',{name:'Generate 3 remaining sections'}).waitFor();
},async page=>{await page.setViewportSize({width:360,height:740});await page.evaluate('window.count=9');});
