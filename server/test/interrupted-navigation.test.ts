import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

browserTest('生成准备时防止重复提交，切到别章后首条回复不抢位置，其他页面的生成可刷新', `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {BookWorkspace} from './components/BookWorkspace';
  import {api} from './lib/api';
  import './styles/themes.css';
  import './styles/app.css';
  const noop=()=>{};
  const pending={id:'pending',title:'等待',status:'pending',index:1,summary:'',keyConcepts:[],nodes:{}};
  const reading={...pending,id:'saved',index:2,status:'ready',rootNodeId:'n1',title:'已保存',nodes:{}};
  for(let n=1;n<=4;n++) {
    reading.nodes['n'+n]={id:'n'+n,title:'第'+n+'节',content:'讲解'+n,kind:n===1?'lecture':'trunk',
      status:'ready',parentId:n===1?null:'n'+(n-1),childrenIds:n===4?[]:['n'+(n+1)]};
  }
  const remote={...pending,id:'remote',index:3,title:'另页',rootNodeId:'third',status:'generating',
    nodes:{third:{id:'third',parentId:null,childrenIds:[],kind:'lecture',status:'streaming',title:'另页',content:'进度'}}};
  const book={id:'book',title:'课程',chapters:[pending,reading,remote]};
  api.latestQuizAnswers=async()=>({answers:[]});
  let saved=pending;
  api.getBook=async()=>{
    const first=saved;
    if(first===pending) await new Promise(resolve=>window.releaseRead=resolve);
    return {book:{...book,chapters:[first,reading,{...remote,status:'ready',
      nodes:{third:{...remote.nodes.third,status:'ready',content:'另页写好了'}}}]}};
  };
  window.count=0;
  api.streamGenerateChapter=async (_,chapterId,{onEvent})=>{
    window.count++;
    await new Promise(resolve=>window.emit=resolve);
    const node={id:'fresh',title:'新回答',parentId:null,childrenIds:[],kind:'lecture',content:'已开始',status:'streaming'};
    onEvent({type:'started',nodeId:node.id,chapterId,node});
    await new Promise(resolve=>window.finish=resolve);
    const done={...node,status:'ready',content:'已完成'};
    saved={...pending,rootNodeId:node.id,status:'ready',nodes:{fresh:done}};
    onEvent({type:'done',nodeId:node.id,chapterId,chapterStatus:'ready',node:done});
  };
  function Demo(){
    const [data,set]=useState(book);
    return <div className="app-shell"><BookWorkspace book={data} sidebarOpen theme="folio" layoutMode="read"
      onBookChange={set} onHeaderTitleChange={noop} onLayoutModeChange={noop}
      onBackToShelf={noop} onToast={noop} onOpenSettings={noop}/></div>;
  }
  createRoot(document.getElementById('root')).render(<Demo/>);
`, async page=>{
  const toc = page.locator('.toc-item');
  await page.getByRole('button',{name:'开始本章'}).dblclick();
  expect(await page.evaluate('window.count')).toBe(1);
  expect(await page.locator('.chapter-empty-minimal .primary-btn').isDisabled()).toBe(true);
  await toc.nth(1).click();
  await page.locator('.reading-group-next').click();
  await page.getByText('讲解4',{exact:true}).waitFor();
  await page.evaluate('window.emit()');
  await page.waitForFunction('!!window.finish');
  await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
  expect(await page.getByText('讲解4',{exact:true}).isVisible()).toBe(true);
  await toc.nth(2).click();
  expect(await page.getByRole('button',{name:'停止生成'}).count()).toBe(0);
  await page.getByRole('button',{name:'刷新进度'}).click();
  await page.waitForFunction('!!window.releaseRead');
  await page.evaluate('window.finish()');
  await toc.first().locator('.toc-dot').waitFor();
  await page.evaluate('window.releaseRead()');
  await page.getByText('另页写好了').waitFor();
  await toc.first().click();
  await page.getByText('已完成',{exact:true}).waitFor();
});

browserTest('中断的小节保留重试入口，同时可继续下一节，直到没有未讲小节再引导补救', `
  import {createRoot} from 'react-dom/client';
  import {BookWorkspace} from './components/BookWorkspace';
  import {api} from './lib/api';
  import './styles/app.css';
  import '@xyflow/react/dist/style.css';
  const noop=()=>{};
  api.latestQuizAnswers=async()=>({answers:[]});
  const root=createRoot(document.getElementById('root'));
  const parts=[1,2,3].map(index=>({id:'p'+index,index,title:'主题'+index,goal:'内容'}));
  const nodes={};
  const ch={id:'ch',title:'练习',index:1,summary:'',keyConcepts:[],nodes,rootNodeId:'n1',outline:{parts},status:'ready'};
  const book={id:'b',title:'课程',chapters:[ch]};
  function add(i,status){
    const part=parts[i-1],id='n'+i,parentId=i===1?null:'n'+(i-1);
    part.nodeId=id;
    nodes[id]={id,status,parentId,childrenIds:[],title:part.title,content:'保留正文'+i,kind:i===1?'lecture':'trunk',outlinePartId:part.id};
    if(parentId)nodes[parentId].childrenIds.push(id);
  }
  add(1,'ready');add(2,'error');
  api.streamGenerateChapterPart=async(_,__,id)=>{
    window.sent=id;
    if(id==='p3'){
      add(3,'ready');
      nodes.n3.childrenIds.push('f');
      nodes.f={id:'f',parentId:'n3',childrenIds:[],kind:'trunk',status:'ready',title:'末节平行路线',question:'末节平行路线',content:'末节分支正文'};
    }
  };
  api.getBook=async()=>({book:structuredClone(book)});
  api.streamAskFollowup=async(_,__,id,opts)=>{window.asked=[id,opts.role,opts.anchor.quote];window.askText=opts.question;};
  function Demo(){
    const [current,change]=React.useState(structuredClone(book));
    return <div className="app-shell"><BookWorkspace book={current} theme="folio" layoutMode="read"
      onBookChange={change} onHeaderTitleChange={noop} onLayoutModeChange={noop}
      onBackToShelf={noop} onToast={noop} onOpenSettings={noop}/></div>;
  }
  import React from 'react';
  root.render(<Demo/>);
`,async page=>{
  const retry=page.getByRole('button',{name:'重试',exact:true});
  await retry.waitFor();
  const partial = page.getByText('保留正文2',{exact:true});
  await partial.evaluate((el: HTMLElement) => {
    const range = document.createRange();
    range.setStart(el.firstChild!,0);
    range.setEnd(el.firstChild!,4);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  });
  await page.getByRole('button',{name:'这是什么',exact:true}).click();
  expect(await page.evaluate('window.asked')).toEqual(['n2','leaf','保留正文']);
  // 拖出段落松手时，mouseup 落在正文容器外，仍应针对起点小节。
  await partial.evaluate((el: HTMLElement) => {
    el.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));
    const sel = window.getSelection()!;
    sel.setBaseAndExtent(el.firstChild!,1,el.firstChild!,2);
    document.body.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,button:0}));
  });
  await page.getByRole('button',{name:'画图讲',exact:true}).click();
  expect(await page.evaluate('window.asked')).toEqual(['n2','leaf','留']);
  expect(await page.evaluate('window.askText')).toContain('图');
  const bar=page.getByRole('region',{name:'继续本节或创建分支'});
  expect(await bar.innerText()).toContain('继续生成第 3 节');
  await bar.getByRole('button',{name:/继续生成第 3 节/}).click();
  await page.getByText('保留正文3',{exact:true}).waitFor();
  expect(await page.evaluate('window.sent')).toBe('p3');
  expect(await page.getByText('保留正文2',{exact:true}).isVisible()).toBe(true);
  expect(await retry.isVisible()).toBe(true);
  expect(await bar.innerText()).toContain('重试第 2 节');
  const fork=page.locator('.trunk-tail-forks button');
  expect(await fork.count()).toBe(1);
  await fork.click();
  await page.getByText('末节分支正文',{exact:true}).waitFor();
  expect(await page.locator('[data-trunk-id]').count()).toBe(1);
  await page.getByRole('button',{name:'回到原主线',exact:true}).click();
  expect(await fork.count()).toBe(1);
  expect(await bar.innerText()).toContain('重试第 2 节');
});
