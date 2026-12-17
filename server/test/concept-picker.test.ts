import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

browserTest(
  '跨书引用预览接收方，切换来源清空选择，只在当次提问附带，复习档不提供',
  `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {BookWorkspace} from './components/BookWorkspace';
  import {api} from './lib/api';
  import './styles/app.css';
  import './styles/themes.css';
  const noop=()=>{};
  api.latestQuizAnswers=async()=>({answers:[]});
  window.requests=[];
  api.conceptPreview=async()=>({ticket:'demo',to:'本地示例服务',books:[
    {id:'one',title:'基础',concepts:['斜率']},
    {id:'two',title:'复习方法',concepts:['间隔','曲线','反馈','变化','分类']},
  ]});
  const ch={id:'ch',title:'练习',index:1,summary:'',keyConcepts:[],status:'ready',rootNodeId:'n',
    nodes:{n:{id:'n',status:'ready',parentId:null,childrenIds:[],title:'例题',content:'本章内容',kind:'lecture'}}};
  const book={id:'b',title:'课程',learningMode:'deep',chapters:[ch]};
  api.getBook=async()=>({book:structuredClone(book)});
  api.streamAskFollowup=async(_,chapterId,parentId,opts)=>{
    if (!window.rejected) {
      window.rejected=true;
      throw Error('未接收提问');
    }
    window.requests.push(opts.concepts??null);
    const nodeId='leaf'+window.requests.length;
    const node={id:nodeId,kind:'leaf',parentId,childrenIds:[],title:opts.question,status:'streaming',content:''};
    await new Promise(done=>{window.accept=done});
    opts.onEvent({type:'started',nodeId,chapterId,node});
    opts.onEvent({type:'done',nodeId,chapterId,node:{...node,status:'ready',content:'新回答'}});
  };
  const root=createRoot(document.getElementById('root'));
  function Reader({mode}) {
    const [current,change]=useState(book);
    return <div className="app-shell"><BookWorkspace book={{...current,learningMode:mode}} theme="folio" layoutMode="read"
      hasOtherConcepts onBookChange={change} onHeaderTitleChange={noop} onLayoutModeChange={noop}
      onBackToShelf={noop} onToast={noop} onOpenSettings={noop}/></div>;
  }
  window.review=()=>root.render(<Reader mode="review"/>);
  root.render(<Reader mode="deep"/>);
`,
  async page => {
    const dialog = page.getByRole('dialog');
    const open = page.getByRole('button', { name: '引用其他书' });
    await open.click();
    await dialog.getByText('本地示例服务').waitFor();
    await dialog.getByLabel('斜率').check();
    await dialog.getByRole('combobox').selectOption('two');
    const apply = dialog.getByRole('button', { name: '仅这次使用' });
    expect(await apply.isDisabled()).toBe(true);
    for (const label of ['间隔', '曲线', '反馈', '变化']) await dialog.getByLabel(label).check();
    expect(await dialog.getByLabel('分类').isDisabled()).toBe(true);
    await apply.click();
    const input = page.locator('.composer-box input');
    const send = page.getByRole('button', { name: '旁支提问', exact: true });
    await input.fill('第一次');
    await send.click();
    expect(await input.inputValue()).toBe('第一次');
    await page.getByText('已选 4 个概念').waitFor();
    await send.click();
    await input.fill('第二次');
    await page.evaluate('accept()');
    await open.waitFor();
    expect(await input.inputValue()).toBe('第二次');
    await send.click();
    await page.evaluate('accept()');
    await page.getByText('返回章节').click();
    expect(await input.inputValue()).toBe('');
    expect(await page.evaluate('window.requests')).toEqual([
      { ticket: 'demo', sourceId: 'two', labels: ['间隔', '曲线', '反馈', '变化'] },
      null,
    ]);
    await page.evaluate('window.review()');
    await open.waitFor({ state: 'detached' });
  },
);
