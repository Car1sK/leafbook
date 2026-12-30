import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const reader = String.raw`
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {MarkdownArticle} from './components/MarkdownArticle';
  import './styles/themes.css';
  import './styles/app.css';
  const root=createRoot(document.getElementById('root'));
  const body=Array.from({length:260},(_,i)=>
    '正文第'+i+'段，'+'保留可核对的条件和引用，'.repeat(5)+' $x_{'+i+'}^2+1$ '+
    (i===241?'远处唯一的回跳目标 [[术语]] [S1:p3]':i===185?'规范的**计算结果**与截图相符':'')).join('\n\n');
  const citations=[{tag:'S1:p3',sourceId:'s',sourceIndex:1,sourceTitle:'练习册',sourceKind:'file',pageNum:3,snippet:'原文'}];
  window.show=(quote,tail='')=>flushSync(()=>root.render(
    <div className="reader-scroll" style={{width:580,height:500,overflowY:'auto',padding:0}}>
      <MarkdownArticle markdown={body+tail} childNodes={[]} citations={citations}
        onTermClick={()=>window.clicked='term'} onTextSelect={()=>{}} onHighlightClick={()=>{}}
        onCitationClick={c=>window.clicked=c.tag} flashQuote={quote}/>
    </div>));
  document.documentElement.dataset.theme='folio';
  window.show();
`;

browserTest('长文只排版附近的公式，滚到两端和跳到远处原句时引用、术语和位置仍然可用',reader,async page=>{
  const article=page.locator('.reader-scroll');
  const near=page.locator('.prose p').filter({hasText:'正文第0段，'});
  await near.waitFor();
  expect(await article.locator('.katex').count()).toBeLessThan(120);
  await article.evaluate((el:HTMLElement)=>{el.scrollTop=el.scrollHeight;});
  await page.locator('.prose p').filter({hasText:'正文第259段，'}).waitFor();
  await page.waitForFunction("!document.querySelector('.prose p')?.textContent.includes('正文第0段，')");
  await page.waitForFunction(() => {
    const el = document.querySelector('.reader-scroll')!;
    return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) < 2;
  });
  expect(await article.locator('.katex').count()).toBeLessThan(120);
  await article.evaluate((el:HTMLElement)=>{el.scrollTop=0;});
  await near.waitFor();
  await page.evaluate("show('远处唯一的回跳目标')");
  const target=page.locator('.prose p').filter({hasText:'远处唯一的回跳目标'});
  await target.locator('.citation-pill').waitFor();
  await page.waitForFunction("!!document.querySelector('.is-flashing')");
  await target.locator('.term-anchor').click();
  expect(await page.evaluate('window.clicked')).toBe('term');
  await target.locator('.citation-pill').click();
  expect(await page.evaluate('window.clicked')).toBe('S1:p3');
  const top=async()=> (await target.boundingBox())!.y;
  const y=await top();
  await page.evaluate("show(undefined,'新增文字')");
  expect(Math.abs((await top())-y)).toBeLessThan(3);
});

browserTest('长文全选复制包含未滚到的段落和结尾，复制后只保留附近的公式',reader,async page=>{
  await page.locator('.prose p').first().waitFor();
  await page.locator('.prose-window[data-pending]').first().waitFor({state:'attached'});
  await page.keyboard.press('ControlOrMeta+a');
  expect(await page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(false);
  const text = await page.evaluate(() => {
    // Read the browser's selection during copying without touching the system clipboard.
    document.dispatchEvent(new Event('copy'));
    return window.getSelection()?.toString();
  });
  expect(text).toContain('正文第0段，');
  expect(text).toContain('正文第259段，');
  expect(text).toContain('规范的计算结果与截图相符');
  expect(text).not.toContain('**计算结果**');
  await page.waitForFunction("document.querySelectorAll('.katex').length < 120");
});

browserTest('长文跳回跨格式划选，前后页完成测量时目标仍在视口中央',reader,async page=>{
  await page.locator('.prose p').first().waitFor();
  await page.evaluate("show('的计算结果与截图')");
  const item=page.locator('.prose p.is-flashing');
  await item.waitFor();
  await page.waitForFunction("document.querySelectorAll('.prose p').length>=24");
  await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  const delta=await item.evaluate((el:Element)=>{
    const view=el.closest('.reader-scroll')!.getBoundingClientRect();
    const box=el.getBoundingClientRect();
    return (box.top+box.bottom-view.top-view.bottom)/2;
  });
  expect(Math.abs(delta)).toBeLessThan(6);
});

browserTest('流式讲解增长为长文时保留已展开的卡片，换版本后独立显示', String.raw`
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {MarkdownArticle} from './components/MarkdownArticle';
  const root=createRoot(document.getElementById('root'));
  const card='~~~reveal\n{"title":"为什么？","answer":"卡片中的解释"}\n~~~\n\n';
  const text='说明文字'.repeat(24)+'\n\n';
  window.show=(n,version=1)=>flushSync(()=>root.render(
    <div className="reader-scroll" style={{width:500,height:460,overflowY:'auto'}}>
      <MarkdownArticle markdown={card+text.repeat(n)} childNodes={[]} isStreaming={true}
        quizContext={{bookId:'b',chapterId:'c',nodeId:'n',version}} onTermClick={()=>{}}
        onTextSelect={()=>{}} onHighlightClick={()=>{}}/>
    </div>));
  window.show(4);
`,async page=>{
  const button=page.locator('.study-reveal__toggle');
  await button.click();
  expect(await button.getAttribute('aria-expanded')).toBe('true');
  await page.evaluate('show(130)');
  await page.locator('.prose-window').first().waitFor();
  expect(await button.getAttribute('aria-expanded')).toBe('true');
  await page.evaluate('show(130,2)');
  expect(await button.getAttribute('aria-expanded')).toBe('false');
});
