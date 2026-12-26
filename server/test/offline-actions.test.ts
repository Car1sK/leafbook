import { expect } from 'vitest';
import type { Page } from 'playwright-core';
import { browserTest } from './browser-fixture.js';

// Exercise the real App, settings drawer and streaming parser, entirely in the offline page.
const reader = (connected = false) => `
  import {createRoot} from 'react-dom/client';
  import {App} from './App';
  import {api} from './lib/api';
  import {quizKey,parseQuizPayload} from '../../server/src/shared/quiz';
  import '@xyflow/react/dist/style.css';
  import './styles/themes.css';
  import './styles/app.css';
  import './styles/login.css';
  import './styles/discussion.css';
  const raw=JSON.stringify([{question:'甲题',options:['甲','乙'],answer:0},{question:'乙题',options:['丙','丁'],answer:1}]);
  const quizzes=parseQuizPayload(raw).map(({item},i)=>({id:'qv_'+i,key:quizKey(item),status:i?'verified':'conflict'}));
  const root={id:'root',title:'起点',kind:'lecture',parentId:null,childrenIds:['a','b'],status:'ready',
    content:'已存正文。\\n\\n概念甲与概念乙。\\n\\n~~~quiz\\n'+raw+'\\n~~~',quality:{quizzes}};
  const leaf=(id,title)=>({id,title,parentId:'root',childrenIds:[],kind:'leaf',status:'ready',
    anchor:{quote:title},content:'已存旁支'+id});
  const nodes={root,a:leaf('a','概念甲'),b:leaf('b','概念乙')};
  const book={id:'demo',title:'离线样书',chapters:[{id:'ch',title:'第一章',index:1,status:'ready',
    summary:'',keyConcepts:[],rootNodeId:'root',nodes}]};
  let settings={providerMode:'api-key',apiKey:${connected} ? {model:'sample',localOllama:true,baseUrl:'http://127.0.0.1:11434/v1'} : {},
    chatgpt:{available:false,session:{status:'disconnected'}}};
  api.getSettings=async()=>settings;
  api.saveApiKey=async input=>({settings:settings={...settings,apiKey:input}});
  api.updateProvider=async patch=>(settings={...settings,...patch});
  api.getSearchConfig=async()=>({provider:'off',configured:{}});
  api.getReviewCounts = async () => ({dueToday:0,totalCards:0,completedToday:0,deferredCount:0});
  api.latestQuizAnswers=async()=>({answers:[]});
  api.listBooks=async()=>({books:[book]});
  api.getBook=async()=>({book:structuredClone(book)});
  window.calls=[];
  api.changeQuiz=async (_,__,id,edit)=>{calls.push(edit.action);return {node:nodes[id]}};
  api.checkAnswer=async()=>{calls.push('check');return {note:{status:'clear'}}};
  api.saveQuizAttempt=async()=>{calls.push('save');return {attempt:{id:'ok'}}};
  api.runFeynmanCheck=async(_,__,id,text)=>{
    calls.push('retell');
    if(!window.pass) throw Error('检验请求被拒绝');
    const feynman={userExplanation:text,passed:true,feedback:'通过'};
    return {node:{...nodes[id],feynman},feynman};
  };
  window.fetch=async(url,init)=>{
    const [,id,action]=url.match(/nodes\\/(\\w+)\\/(ask|turns)$/);
    const input=JSON.parse(init.body);
    calls.push({id,action,...input});
    if(window.fail==='reject')return Response.json({error:{message:'请求被拒绝'}},{status:409});
    if(window.fail==='empty')return new Response('');
    const stream=new ReadableStream({start(controller){
      const emit=event=>controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(event)+'\\n\\n'));
      const turnId=action==='turns'?'turn'+calls.length:undefined;
      const nodeId=turnId?id:'new'+calls.length;
      const node=turnId?{...nodes[id],turns:[...(nodes[id].turns||[]),{id:turnId,question:input.question,status:'streaming',content:''}]}:
        {id:nodeId,title:input.question,question:input.question,kind:input.role,parentId:id,childrenIds:[],status:'streaming',content:''};
      window.start=()=>emit({type:'started',chapterId:'ch',nodeId,turnId,node});
      window.finish=()=>{
        Object.assign(turnId?node.turns.at(-1):node,{status:'ready',content:'新回答'});
        nodes[nodeId]=node;
        if(!turnId)nodes[id].childrenIds.push(nodeId);
        emit({type:'done',chapterId:'ch',nodeId,turnId,node});
        controller.close();
      };
      window.refuse=()=>{emit({type:'error',nodeId,turnId,partialContent:'',message:'未开始生成'});controller.close()};
    }});
    return new Response(stream,{headers:{'Content-Type':'text/event-stream'}});
  };
  location.hash='#/book/demo';
  createRoot(document.getElementById('root')).render(<App/>);
`;

async function openLeaf(page: Page) {
  await page.locator('mark').filter({hasText:'概念甲'}).click();
  await page.locator('.leaf-composer-box').waitFor();
}

async function openSettings(page: Page, form: string) {
  const toast = page.locator('.toast');
  const open = toast.getByRole('button', { name: '打开设置' });
  await open.waitFor();
  const box = (await toast.boundingBox())!;
  const controls = (await page.locator(form).boundingBox())!;
  const topbar = (await page.locator('.topbar').boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(topbar.y + topbar.height);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(box.y + box.height <= controls.y || box.y >= controls.y + controls.height).toBe(true);
  await open.click();
  await page.locator('.drawer').waitFor();
  expect(await toast.isVisible()).toBe(false);
}

async function connect(page: Page) {
  await page.getByRole('button',{name:'本地 Ollama',exact:true}).click();
  await page.locator('#api-model-input').fill('sample');
  await page.getByRole('button',{name:'保存并启用'}).click();
  await page.locator('.conn-btn:not(.is-warn)').waitFor();
  await page.getByRole('button',{name:'关闭设置'}).click();
}

browserTest('未连接时主干、平行分支和旁支三种问法都保留草稿，提示避开桌面和窄屏操作', reader(), async (page: Page) => {
  const side = page.locator('.composer-box input');
  await side.fill('主干问题');
  await side.press('Enter');
  await openSettings(page, '.composer-box');
  await page.keyboard.press('Escape');
  expect(await side.inputValue()).toBe('主干问题');
  await page.setViewportSize({width:360,height:740});
  await page.locator('.seam-fork-btn').click();
  const fork = page.locator('.fork-inline-composer input');
  await fork.fill('换条路线');
  await fork.press('Enter');
  await openSettings(page, '.fork-inline-composer');
  await page.keyboard.press('Escape');
  expect(await fork.inputValue()).toBe('换条路线');
  await openLeaf(page);
  const input = page.getByLabel('分支追问');
  await input.fill('旁支问题');
  for (const name of ['接着问','另开分支','另开发散分支']) {
    await page.locator('.leaf-composer-box').getByRole('button',{name,exact:true}).click();
    expect(await input.inputValue()).toBe('旁支问题');
    await openSettings(page, '.leaf-composer-box');
    await page.getByRole('button',{name:'关闭设置'}).click();
  }
  expect(await page.evaluate('calls')).toEqual([]);
  await page.getByRole('tab',{name:'概念乙'}).click();
  expect(await input.inputValue()).toBe('');
  await page.getByRole('tab',{name:'概念甲'}).click();
  expect(await input.inputValue()).toBe('旁支问题');
});

browserTest('八秒提示仍在时从正文切到旁支，避开小测选项、顶栏和旁支操作', reader(), async (page: Page) => {
  const side = page.locator('.composer-box input');
  await side.waitFor();
  await page.setViewportSize({width:320,height:640});
  await page.locator('.sidebar').waitFor({state:'hidden'});
  await side.fill('主干问题');
  await side.press('Enter');
  await page.locator('.toast-settings').waitFor();
  const covered = () => page.evaluate(() => {
    const toast = document.querySelector('.toast')!.getBoundingClientRect();
    return Array.from(document.querySelectorAll('.topbar, .study-quiz__option, .leaf-panel__top, .leaf-panel__composer'))
      .filter(el => {
        const box = el.getBoundingClientRect();
        return box.height && box.bottom > toast.top && box.top < toast.bottom && box.right > toast.left && box.left < toast.right;
      }).map(el => el.className);
  });
  expect(await covered()).toEqual([]);
  await openLeaf(page);
  await page.getByLabel('分支追问').fill('新问题');
  await page.getByLabel('分支追问').press('Enter');
  expect(await covered()).toEqual([]);
  await openSettings(page, '.leaf-composer-box');
});

browserTest('划词发散和预设在离线、打开设置和拒绝后仍可用，收到开始事件才关闭弹窗', reader(), async (page: Page) => {
  await page.getByText('已存正文。',{exact:true}).evaluate(el=>{
    window.getSelection()!.setBaseAndExtent(el.firstChild!,0,el.firstChild!,4);
    el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  });
  const popover = page.locator('.ask-popover');
  const input = popover.locator('input');
  await popover.getByText(/跳出本章/).click();
  await input.fill('我的问题');
  await popover.getByText('跨界类比').click();
  await openSettings(page, '.ask-popover');
  await page.keyboard.press('Escape');
  expect(await input.inputValue()).toBe('我的问题');
  await page.locator('.conn-btn').click();
  await page.getByRole('button',{name:'关闭设置'}).click();
  expect(await input.inputValue()).toBe('我的问题');
  await page.setViewportSize({width:360,height:740});
  await input.press('Enter');
  await openSettings(page, '.ask-popover');
  expect(await page.evaluate('calls')).toEqual([]);
  await connect(page);
  expect(await input.inputValue()).toBe('我的问题');
  await input.press('Enter');
  await page.evaluate('refuse()');
  await page.getByText('未开始生成').waitFor();
  expect(await input.inputValue()).toBe('我的问题');
  await input.press('Enter');
  await input.press('Enter');
  await input.fill('我又补了一句');
  await page.evaluate('start();finish()');
  await page.getByText('本节 3 条旁支笔记').waitFor();
  expect(await input.inputValue()).toBe('我又补了一句');
  await input.press('Enter');
  expect(await popover.isVisible()).toBe(true);
  await page.evaluate('start()');
  await popover.waitFor({state:'hidden'});
  expect(await page.evaluate('calls')).toHaveLength(3);
  expect(await page.evaluate('calls.at(-1)')).toMatchObject({id:'root',question:'我又补了一句',branchStyle:'divergent',anchor:{quote:'已存正文'}});
  await page.evaluate('finish()');
  await page.getByText('新回答').waitFor();
});

browserTest('发出快捷问题时保留未提交的手写草稿', reader(true), async (page: Page) => {
  await page.getByRole('button', {name: '阅读', exact: true}).click();
  await page.getByText('已存正文。',{exact:true}).evaluate(el => {
    window.getSelection()!.setBaseAndExtent(el.firstChild!,0,el.firstChild!,4);
    el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  });
  const popover = page.locator('.ask-popover');
  const input = popover.locator('input');
  await popover.getByText(/跳出本章/).click();
  await input.fill('还没写完的追问');
  await popover.getByText('跨界类比').click();
  await page.evaluate('start();finish()');
  await page.getByText('本节 3 条旁支笔记').waitFor();
  expect(await popover.isVisible()).toBe(true);
  expect(await input.inputValue()).toBe('还没写完的追问');
  expect(await page.evaluate('calls[0].question')).not.toBe('还没写完的追问');
});

browserTest('离线核对、重出和复述引导设置，仍可手动确认和答题，连接后能原地重试', reader(), async (page: Page) => {
  const check = page.getByRole('button',{name:'核对出处与推导'}).first();
  await check.click();
  await openSettings(page, '.lesson-check');
  await page.keyboard.press('Escape');
  const replace=page.getByRole('button',{name:'重出此题'});
  await replace.click();
  await openSettings(page, '.quiz-conflict .check-actions');
  await page.keyboard.press('Escape');
  await page.getByText('手动确认答案').click();
  await page.getByRole('button',{name:'选 A',exact:true}).click();
  await page.getByText('确认选 A').click();
  await page.locator('.study-quiz__dot').last().click();
  await page.locator('.study-quiz__option').last().click();
  await page.getByText('答对了',{exact:true}).waitFor();
  await openLeaf(page);
  await page.locator('.feynman-trigger').click();
  const retell = page.locator('.feynman-textarea');
  await retell.fill('我的复述');
  const submit = page.getByText('提交检验');
  await submit.click();
  await openSettings(page, '.feynman-form');
  expect(await page.evaluate('calls')).toEqual(['confirm','save']);
  await connect(page);
  await submit.click();
  await page.getByText('检验请求被拒绝').waitFor();
  expect(await retell.inputValue()).toBe('我的复述');
  await page.evaluate('window.pass=true');
  await submit.click();
  await page.getByText('「我的复述」').waitFor();
  await page.getByText('返回章节').click();
  await check.click();
  await page.locator('.study-quiz__dot').first().click();
  await replace.click();
  expect(await page.evaluate('calls')).toEqual(['confirm','save','retell','retell','check','replace']);
});

browserTest('旁支拒绝、断流、等待和切换节点时保护草稿，只清除已开始的原问题', reader(true), async (page: Page) => {
  await openLeaf(page);
  const input=page.getByLabel('分支追问');
  const child=page.locator('.leaf-composer-box .secondary-btn');
  await input.fill('追问甲');
  await page.evaluate('window.fail="reject"');
  await input.press('Enter');
  await page.getByText('请求被拒绝').waitFor();
  expect(await input.inputValue()).toBe('追问甲');
  await page.evaluate('window.fail="empty"');
  await child.click();
  await page.getByText('生成连接意外断开，请重试。').waitFor();
  expect(await input.inputValue()).toBe('追问甲');
  await page.evaluate('window.fail=null');
  await input.press('Enter');
  await page.evaluate('refuse()');
  await page.getByText('未开始生成').waitFor();
  expect(await page.getByText('已存旁支a').isVisible()).toBe(true);
  expect(await input.inputValue()).toBe('追问甲');
  await input.press('Enter');
  await input.press('Enter');
  expect(await input.inputValue()).toBe('追问甲');
  await page.evaluate('start()');
  await page.locator('.discussion-question').waitFor();
  expect(await input.inputValue()).toBe('');
  await page.evaluate('finish()');
  await input.fill('另开');
  await child.click();
  await input.press('Enter');
  await input.fill('更新的问题');
  await page.evaluate('start();finish()');
  expect(await input.inputValue()).toBe('更新的问题');
  await page.getByRole('button',{name:'另开发散分支'}).click();
  await page.getByRole('tab',{name:'概念乙'}).click();
  await input.fill('乙的问题');
  await page.evaluate('start();finish()');
  await page.getByRole('tab',{name:'更新的问题'}).waitFor();
  expect(await input.inputValue()).toBe('乙的问题');
  expect(await page.evaluate('calls')).toHaveLength(6);
  expect(await page.evaluate('calls.at(-1)')).toMatchObject({id:'a',branchStyle:'divergent'});
});

browserTest('主干旁支和平行分支可在失败后重试，等待期间防重，成功后进入新节点', reader(true), async (page: Page) => {
  const side = page.locator('.composer-box input');
  await side.fill('主干问题');
  await side.press('Enter');
  await side.press('Enter');
  await page.evaluate('refuse()');
  await page.getByText('未开始生成').waitFor();
  expect(await side.inputValue()).toBe('主干问题');
  await side.press('Enter');
  await page.evaluate('start()');
  await page.locator('.leaf-composer-box').waitFor();
  await page.evaluate('finish()');
  await page.getByText('返回章节').click();
  expect(await side.inputValue()).toBe('');
  await page.locator('.seam-fork-btn').click();
  const fork = page.locator('.fork-inline-composer input');
  await fork.fill('新路线');
  await page.evaluate('window.fail="reject"');
  await fork.press('Enter');
  await page.getByText('请求被拒绝').waitFor();
  expect(await fork.inputValue()).toBe('新路线');
  await page.evaluate('window.fail=null');
  await fork.press('Enter');
  await fork.press('Enter');
  expect(await fork.inputValue()).toBe('新路线');
  await page.evaluate('start();finish()');
  await fork.waitFor({state:'hidden'});
  await page.getByText('新回答').waitFor();
  expect(await page.evaluate('calls')).toHaveLength(4);
  expect(await page.evaluate('calls.at(-1)')).toMatchObject({id:'root',role:'trunk',question:'新路线'});
});
