import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

browserTest(
  '待核讲解可切换原版本，点击合并角标能核对具体原页和缺失页',
  String.raw`
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {BookWorkspace} from './components/BookWorkspace';
  import {api} from './lib/api';
  import '@xyflow/react/dist/style.css';
  import './styles/themes.css';
  import './styles/app.css';
  import './styles/source-search.css';
  import './styles/pdf-original.css';
  import './styles/discussion.css';
  const source={id:'s',title:'课程讲义',kind:'file',meta:{docFormat:'pdf',pageCount:25},charCount:400,
    pageCheck:{totalPages:25,markedPages:24,textPages:22,indexedPages:22,missing:'23',blank:'10、24',titleOnly:'17–18',sparse:'3'}};
  const citations=[14,15,16,19,20].map(pageNum=>({tag:'S1:p'+pageNum,sourceId:'s',pageNum,sourceIndex:1,sourceTitle:source.title,sourceKind:'file'}));
  const content='### 生产与边际产量\n\n**原题出处** [S1:p14][S1:p15][S1:p16][S1:p19][S1:p20]\n\n**题目** 多雇用一名工人，产量如何变化？\n\n**怎么想** 对比增加工人前后的总产量，就能知道这一名工人多生产了多少。\n\n### 计算成本\n\n**讲解待核** 缺少成本数据。';
  const node={id:'n',title:'生产和成本',parentId:null,childrenIds:[],kind:'lecture',content,citations,
    status:'error',errorMessage:'计算成本仍待核对。',version:2,versionCount:2};
  const first={...node,status:'ready',content:'初次生成时的回答',citations:[],version:1};
  const outline={parts:[{id:'part_1',index:1,title:node.title,nodeId:'n',goal:''}],
    review:{scopeSourceIds:[],excluded:[],methods:[{name:'计算成本',sourceIds:['s'],scope:[],queries:[]}]}};
  const book={id:'b',title:'复习',learningMode:'review',sources:[source],
    chapters:[{id:'ch',title:node.title,index:1,status:node.status,summary:'',keyConcepts:[],rootNodeId:'n',outline,nodes:{n:node}}]};
  api.getBookSource=async()=>({source:{...source,figures:[{page:19,text:'Q | Cost\n1 | 51'}],content:citations.map(c=>'<!-- page:'+c.pageNum+' -->\n讲义第 '+c.pageNum+' 页').join('\n')}});
  api.latestQuizAnswers=async()=>({answers:[]});
  api.selectVersion=async(_,__,id,v)=>({node:v.version===1?first:node});
  const noop=()=>{};
  function Reader(){
    const [mode,set]=useState('read');
    const [current,change]=useState(book);
    return <div className="app-shell"><div style={{height:46}}/>
      <BookWorkspace book={current} theme="folio" layoutMode={mode} onLayoutModeChange={set} onBookChange={change}
        onHeaderTitleChange={noop} onBackToShelf={noop} onToast={noop} onOpenSettings={noop}/>
    </div>;
  }
  createRoot(document.getElementById('root')).render(<Reader/>);
`,
  async page => {
    await page.setViewportSize({ width: 1280, height: 810 });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'folio';
    });
    await page.getByRole('button', { name: '上一版', exact: true }).click();
    await page.getByText('初次生成时的回答', { exact: true }).waitFor();
    await page.getByRole('button', { name: '下一版', exact: true }).click();
    await page.getByText('讲解待核', { exact: true }).waitFor();
    expect(await page.getByText('从断点继续', { exact: true }).count()).toBe(0);
    const pill = page.locator('.citation-pill:not(.citation-pill--footer)').first();
    await pill.click();
    await page.getByRole('button', { name: '第 19 页', exact: true }).click();
    await page.locator('.source-inspector__page.is-highlighted').getByText('讲义第 19 页').waitFor();
    const figure=page.locator('.source-inspector__page.is-highlighted .source-inspector__figure');
    expect(await figure.innerText()).toContain('1 | 51');
    const status = page.locator('.source-inspector .source-page-status');
    expect(await status.innerText()).toContain('可检索 22');
    await status.locator('summary').click();
    expect(await status.innerText()).toContain('第 23 页');
    expect(await status.innerText()).toContain('第 17–18 页');
    for (const theme of ['folio', 'obsidian', 'swiss']) {
      await page.evaluate((t: string) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      await pill.click();
      const panel = page.getByRole('dialog', { name: /选择引用页/ });
      await panel.waitFor();
      expect(await panel.getByRole('button').count()).toBe(5);
      if (process.env.LEAFBOOK_VERIFY_UI)
        await page.screenshot({ path: process.env.LEAFBOOK_VERIFY_UI + '/' + theme + '.png' });
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
    }
  },
);
