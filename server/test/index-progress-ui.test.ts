import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

browserTest(
  '原文侧栏只轮询状态，完成后展示可检索页数和图表，不反复下载原文',
  `
  import { createRoot } from 'react-dom/client';
  import { SourceInspectorPane } from './components/SourceInspectorPane';
  import { api } from './lib/api';
  import './styles/themes.css';
  import './styles/app.css';
  const source={kind:'file',id:'s',title:'Materials',meta:{docFormat:'pptx',slideCount:4},charCount:200,
    pageCheck:{markedPages:4,totalPages:4,textPages:3,indexedPages:3,blank:'4'}};
  api.getSourceIndex=async()=>{
    window.checks=(window.checks||0)+1;
    return {sources:[{id:'s',semantic:window.ready?'ready':'building',figures:window.ready?'ready':'reading',
      pageCheck:window.ready?{...source.pageCheck,blank:undefined,indexedPages:4,figures:'4'}:source.pageCheck}]};
  }
  api.getBookSource=async()=>{
    window.downloads=(window.downloads||0)+1;
    return {source:{...source,content:'<!-- page:1 -->第一张<!-- page:4 -->',figures:window.ready?[{page:4,text:'Temperature | 13'}]:undefined}};
  };
  const noop=()=>{};
  createRoot(document.getElementById('root')).render(<div style={{height:680,width:'min(380px, 100%)'}}>
    <SourceInspectorPane book={{id:'book',sources:[source]}} activeCitation={null} onSelectSource={noop}
      onBackToTree={noop} onOpenSourcesModal={noop} onBookUpdated={noop} onToast={noop} onOriginalAttached={noop}/>
  </div>);
`,
  async (page) => {
    const status = page.locator('.source-page-status');
    await status
      .getByText(/正在识别图表/)
      .first()
      .waitFor();
    expect(await status.innerText()).toContain('可检索 3 张');
    await page.evaluate(() => {
      (window as any).ready = true;
    });
    await status
      .getByText(/可检索 4 张/)
      .first()
      .waitFor();
    await page.getByText('图表识别文字', { exact: false }).first().waitFor();
    expect(await status.innerText()).toContain('语义检索已就绪');
    expect(await page.evaluate(() => (window as any).downloads)).toBe(2);
  },
);
