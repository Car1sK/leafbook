import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

browserTest('原文从无到有可切换，过期的源码快照和移除的引用不会误指其他资料', `
  import {createRoot} from 'react-dom/client';
  import {SourceInspectorPane} from './components/SourceInspectorPane';
  import {api} from './lib/api';
  const root = createRoot(document.getElementById('root'));
  const first = {id:'a', title:'第一份', kind:'file', charCount:100, meta:{contentHash:'after'}};
  const second = {id:'b', title:'第二份', kind:'file', charCount:10};
  const cite = {sourceId:'a', tag:'S1:L2', sourceTitle:'第一份', sourceHash:'before', lineStart:2, snippet:'旧版第二行'};
  api.getBookSource = async (_, id) => ({source: id==='a'
    ? {...first,content:'新首行\\n新第二行'} : {...second,content:'第二份正文'}});
  const show = (sources, activeCitation=null) => root.render(<SourceInspectorPane
    book={{id:'demo',sources}} activeCitation={activeCitation} onSelectSource={()=>show(sources)} />);
  window.attach = () => show([first, second],cite);
  window.restore = () => show([first, second],{...cite,sourceHash:'after'});
  window.remove = () => show([second],cite);
  show([]);
`, async page => {
  await page.getByText('暂未挂载', { exact: false }).waitFor();
  await page.evaluate('attach()');
  await page.getByText('原文有变化', { exact: false }).waitFor();
  expect(await page.locator('.is-highlighted').count()).toBe(0);
  await page.evaluate('restore()');
  await page.getByText('已定位至引用', { exact: false }).waitFor();
  await page.getByRole('tab', { name: /第二份/ }).click();
  await page.getByText('第二份正文').waitFor();
  expect(await page.locator('.source-inspector__cite-banner').count()).toBe(0);
  await page.evaluate('remove()');
  await page.getByText('原资料已移除').waitFor();
  expect(await page.locator('body').innerText()).toContain('旧版第二行');
  expect(await page.locator('body').innerText()).not.toContain('第二份正文');
});

browserTest('复习答题前隐藏上次错因和提示，评分未保存可原地重试，不提前累计进度', `
  import {createRoot} from 'react-dom/client';
  import {ReviewSessionModal} from './components/ReviewSessionModal';
  import {api} from './lib/api';
  const root = createRoot(document.getElementById('root'));
  const card = {id:'card', cardType:'quiz', bookTitle:'测试', concept:'答案线索', misconception:'上次的错因',
    prompt:{question:'选择一个选项',options:['选项甲','选项乙'],correctIndex:1,explanation:'正确解析'}};
  api.getDueReviews = async () => ({cards:[card],totalCards:1,deferredCount:0,completedToday:0,dailyCap:10});
  let calls=0;
  api.rateReviewCard = async () => { if(!calls++) throw new Error('没有保存评分'); return {card}; };
  root.render(<ReviewSessionModal open onClose={()=>{}} />);
`, async page => {
  const choice = page.getByText('选项甲');
  await choice.waitFor();
  const text = () => page.locator('body').innerText();
  expect(await text()).not.toMatch(/正确解析|上次的错因|答案线索/);
  await choice.click();
  expect(await text()).toContain('正确解析');
  const rate = page.getByRole('button', { name: /记住了/ });
  await rate.click();
  await page.getByText('没有保存评分').waitFor();
  expect(await text()).toContain('已完成 0 题');
  await rate.click();
  await page.getByText('今日复习已完成！').waitFor();
  expect(await text()).toContain('已完成 1 题');
});

browserTest('从分栏切到阅读后点击页码，自动重新展开原文并定位到正确页', `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {BookWorkspace} from './components/BookWorkspace';
  import {api} from './lib/api';
  import './styles/app.css';
  import '@xyflow/react/dist/style.css';
  const source={id:'s', title:'Worksheet', kind:'file', meta:{docFormat:'pdf',pageCount:2}};
  const citation={tag:'S1:p2',sourceId:'s',sourceIndex:1,pageNum:2,sourceTitle:source.title};
  const node={id:'n',title:'题目',parentId:null,childrenIds:[],kind:'lecture',
    content:'请见 [S1:p2]。',citations:[citation],status:'ready'};
  const book={id:'b', title:'测试', sources:[source], chapters:[{id:'ch',title:'例题',index:1,status:'ready',
    summary:'',keyConcepts:[],rootNodeId:'n',nodes:{n:node}}]};
  api.getBookSource=async () => ({source:{...source,content:'<!-- page:1 -->\\n第一题\\n<!-- page:2 -->\\n第二题'}});
  api.latestQuizAnswers=async () => ({answers:[]});
  const noop=()=>{};
  function Reader(){
    const [mode,set]=useState('split');
    return <div className="app-shell"><button onClick={()=>set('read')}>阅读模式</button>
      <BookWorkspace book={book} theme="folio" layoutMode={mode} onLayoutModeChange={set}
        onBookChange={noop} onHeaderTitleChange={noop} onBackToShelf={noop} onToast={noop} onOpenSettings={noop} />
    </div>;
  }
  createRoot(document.getElementById('root')).render(<Reader/>);
`, async page => {
  await page.getByRole('button',{name:'阅读模式'}).click();
  await page.locator('.citation-pill:not(.citation-pill--footer)').click();
  expect(await page.locator('.workspace').getAttribute('data-view')).toBe('split');
  await page.locator('.source-inspector__page.is-highlighted').getByText('第二题').waitFor();
});

browserTest(
  '复习对照表区分计划和实际引用，缺材料不报完成，按考法直达，敏感状态不影响老书',
  `
  import {createRoot} from 'react-dom/client';
  import {BookWorkspace} from './components/BookWorkspace';
  import {api} from './lib/api';
  import './styles/themes.css';
  import './styles/app.css';
  import '@xyflow/react/dist/style.css';
  api.latestQuizAnswers=async()=>({answers:[]});
  const noop=()=>{};
  const guide={scopeSourceIds:['a'],conflicts:['折现率'],excluded:['折现率','资本结构'],methods:[{
    name:'判定边界',scope:['边界选择'],sourceIds:['b'],queries:['条件'],questions:[{label:'例题 3',pageNum:4,sourceId:'b'}]}]};
  const chapter={id:'c1',index:1,title:'判定条件',summary:'比较两种判据。',status:'pending',keyConcepts:[],sourceRefs:['a','b'],nodes:{},
    outline:{parts:[{id:'p1',index:1,title:'判定条件',goal:'条件'}],review:guide}};
  const two={...chapter,id:'c2',index:2,title:'判断偏差',status:'ready',rootNodeId:'n',
    outline:{parts:[{id:'p1',index:1,title:'偏差',goal:'偏差',nodeId:'n'}],
    review:{...guide,methods:[{name:'校对答案',scope:['证据核验'],queries:[],sourceIds:[]}]}},
    nodes:{n:{id:'n',kind:'lecture',title:'判断偏差',outlinePartId:'p1',content:'### 校对答案\\n\\n**材料缺口** 这一页只有标题。',status:'ready',parentId:null,childrenIds:[]}}};
  const book={id:'b',learningMode:'review',title:'独立样例',chapters:[chapter,two],sources:[
    {id:'a',title:'考核要求',kind:'text'},{id:'b',title:'题库',kind:'text'},{id:'c',title:'参考',kind:'text'}]};
  createRoot(document.getElementById('root')).render(<div className="app-shell"><div/>
    <BookWorkspace book={book} theme="folio" sidebarOpen={true} layoutMode="read"
    onLayoutModeChange={noop} onBookChange={noop} onHeaderTitleChange={noop}
    onBackToShelf={noop} onToast={noop} onOpenSettings={noop}/></div>);
`,
  async page => {
    await page.locator('.review-map summary').click();
    const map = page.locator('.review-map');
    expect(await map.innerText()).toContain('边界选择');
    expect(await map.innerText()).toContain('折现率');
    expect(await map.innerText()).toContain('S2');
    expect(await map.innerText()).toContain('例题 3');
    expect(await map.innerText()).not.toContain('已引用');
    expect(await page.locator('.sidebar__uncovered').count()).toBe(0);
    await map.getByRole('button', { name: /证据核验/ }).click();
    await page.getByRole('heading', { name: '判断偏差' }).waitFor();
    expect(await page.locator('.reader-scroll').innerText()).not.toContain('提纲已全部讲完');
    expect(await page.locator('.reader-scroll').innerText()).toContain('材料缺口');
    expect(await page.locator('.chapter-complete-card').innerText()).toContain('本轮未定位到足够的原文');
    expect(await page.locator('.chapter-complete-card').innerText()).not.toContain('补充缺失资料后');
  },
);
