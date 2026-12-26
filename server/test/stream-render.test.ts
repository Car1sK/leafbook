import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

browserTest('流式追加只重新排版尾段，已完成段落仍使用最新引用、划线和小测状态', `
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import katex from 'katex';
  import { MarkdownArticle } from './components/MarkdownArticle';
  import { hashQuizQuestion } from './components/StudyBlocks';
  import { setLanguagePreferences } from './lib/language';
  const root = createRoot(document.getElementById('root'));
  const render = katex.renderToString;
  window.formulas = [];
  katex.renderToString = (expr, options) => {
    window.formulas.push(expr);
    return render(expr, options);
  };
  const quiz = {question:'选择甲 $q$', options:['甲', '乙'], answer:0};
  const hash = hashQuizQuestion(quiz.question, quiz.options);
  const children = [{id:'leaf', title:'旧标题', anchor:{quote:'划线'}}];
  const sources = [{tag:'S1', sourceTitle:'原资料'}];
  const context = {bookId:'b', chapterId:'c', nodeId:'n', version:1};
  window.events = [];
  function show(frame, {childNodes=children, citations=sources, quizContext=context, streaming=true, event=frame}={}) {
    const markdown = ['已完成 $x$ [[术语]] 划线 [S1]', '~~~quiz\\n'+JSON.stringify(quiz)+'\\n~~~', '尾段 $y$'+'文'.repeat(frame)].join('\\n\\n');
    flushSync(() => root.render(<MarkdownArticle markdown={markdown} childNodes={childNodes}
      citations={citations} isStreaming={streaming} quizContext={quizContext}
      onTermClick={a=>events.push([event, a.quote])} onHighlightClick={nodes=>events.push([event, nodes[0].title])}
      onCitationClick={c=>events.push([event, c.sourceTitle])}/>));
  }
  show(0);
  // 分开替换小测对象和追问列表，模拟主线和追问两个入口。
  for (let i=1; i<=4; i++) show(i, {quizContext:{...context, onSaved:()=>{}}});
  for (let i=5; i<=7; i++) show(i, {childNodes:[...children]});
  show(8);
  show(8, {event:9});
  const renamed = [{...children[0], title:'新标题'}];
  window.rename = () => show(8, {childNodes:renamed});
  const revised = [{...sources[0], sourceTitle:'新资料'}];
  const savedAnswers = {[hash]:0};
  window.finish = () => show(8, {streaming:false, childNodes:renamed, citations:revised,
    quizContext:{...context, savedAnswers, onSaved:()=>{}}});
  window.moveHighlight = () => show(8, {streaming:false, childNodes:[{...renamed[0], anchor:{quote:'术语'}}],
    citations:revised, quizContext:{...context, savedAnswers}});
  window.translate = () => setLanguagePreferences({uiLanguage:'en'});
`, async page => {
  const formulas: string[] = await page.evaluate('formulas');
  expect.soft(formulas.filter(expr => expr === 'x')).toHaveLength(1);
  expect(formulas.filter(expr => expr === 'y')).toHaveLength(9);
  expect(await page.locator('.study-card--skeleton').count()).toBe(1);
  await page.locator('.term-anchor').click();
  await page.locator('.citation-pill').click();
  await page.evaluate('rename()');
  await page.locator('mark').click();
  await page.locator('.margin-note-btn').click();
  expect(await page.evaluate("formulas.filter(s=>s==='x').length")).toBe(1);
  await page.evaluate('finish()');
  await page.locator('.citation-pill').first().click();
  expect(await page.evaluate('events')).toEqual([[9, '术语'], [9, '原资料'], [8, '新标题'], [8, '新标题'], [8, '新资料']]);
  await page.getByText('答对了', {exact:true}).waitFor();
  // 相邻小节仍在生成，已完成的小测收到新的回调，但题面和作答未变。
  await page.evaluate('for (let i=0;i<4;i++) finish()');
  expect(await page.evaluate("formulas.filter(s=>s==='q').length")).toBe(1);
  await page.evaluate('moveHighlight()');
  expect(await page.locator('mark').textContent()).toBe('术语');
  await page.evaluate('translate()');
  await page.getByRole('region', {name:'Interactive quiz'}).waitFor();
  expect(await page.locator('mark').getAttribute('title')).toContain('side question');
});

browserTest('同一小测刷新勘误、作答限制和回调，迟到的保存只通知原回答', `
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { api } from './lib/api';
  import { MarkdownArticle } from './components/MarkdownArticle';
  import { parseQuizPayload, quizKey } from '../../server/src/shared/quiz';
  const root = createRoot(document.getElementById('root'));
  const raw = JSON.stringify({question:'选择甲', options:['甲','乙'], answer:0});
  const key = quizKey(parseQuizPayload(raw)[0].item);
  const quality = {quizzes:[{id:'q1', key, status:'conflict'}]};
  api.saveQuizAttempt = (_, data) => new Promise(resolve => {
    window.submitted = data;
    window.complete = () => resolve({attempt:{id:'saved'}});
  });
  window.show = (label, props={}) => {
    const quizContext = {bookId:'b', chapterId:'c', nodeId:'n', version:1, nodeTitle:'标题',
      onSaved:()=>window.saved=label, onEdit:async()=>window.edited=label, ...props};
    flushSync(() => root.render(<MarkdownArticle markdown={'~~~quiz\\n'+raw+'\\n~~~'}
      childNodes={[]} quizContext={quizContext}/>));
  };
  show('初稿');
  show('勘误', {quality});
  show('更新', {quality});
`, async page => {
  await page.getByText('重出此题').click();
  expect(await page.evaluate('edited')).toBe('更新');
  await page.evaluate("show('忙碌', {busy:true})");
  expect(await page.locator('.study-quiz__option:disabled').count()).toBe(2);
  await page.evaluate("show('就绪'); show('改名', {nodeTitle:'新标题'}); show('当前', {nodeTitle:'新标题'})");
  await page.locator('.study-quiz__option').first().click();
  expect(await page.evaluate('submitted')).toMatchObject({concept:'新标题', nodeId:'n', version:1});
  await page.evaluate("show('其他回答', {nodeId:'other'}); complete()");
  expect(await page.evaluate('saved')).toBe('当前');
  expect(await page.locator('.study-quiz__option:enabled').count()).toBe(2);
});

browserTest('知识树在正文和追问追加期间复用布局，保留最新操作及节点、主题和语言变化', `
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import '@xyflow/react/dist/style.css';
  import './styles/themes.css';
  import './styles/app.css';
  import { MindMapPane } from './components/MindMapPane';
  import { setLanguagePreferences } from './lib/language';
  const root = createRoot(document.getElementById('root'));
  const parts = [{id:'first', nodeId:'trunk'}, {id:'next'}];
  // 这棵树只有一节主干，每次布局都会查找一次该节的下一段提纲。
  window.lookups = 0;
  parts.findIndex = predicate => { window.lookups++; return Array.prototype.findIndex.call(parts, predicate); };
  const outline = {parts};
  const trunk = {id:'trunk', title:'主线', kind:'lecture', parentId:null, outlinePartId:'first',
    childrenIds:['leaf'], status:'streaming', turns:[{id:'discussion', content:''}]};
  const leaf = {id:'leaf', title:'旁支', kind:'leaf', parentId:'trunk', childrenIds:[], status:'ready'};
  function show(frame, section=trunk, side=leaf, theme='folio', live=[], visible=['trunk']) {
    const chapter = {id:'ch', rootNodeId:'trunk', outline, nodes:{trunk:section, leaf:side}};
    const select = id => window.selected = [frame, id];
    flushSync(() => root.render(<div style={{width:600,height:400}}>
      <MindMapPane chapter={chapter} activeTrunkId="trunk" visibleTrunkIds={new Set(visible)}
        streamingNodeIds={new Set(live)} theme={theme} onSelectLeaf={select} onSelectTrunk={select}
        onForkFromTrunk={select} onRegenerateNode={select}/>
    </div>));
  }
  show(0);
  window.append = () => {
    for (let i=1; i<=4; i++) show(i, {...trunk, content:'文'.repeat(i)});
    for (let i=5; i<=8; i++) show(i, {...trunk, content:'文'.repeat(4),
      turns:trunk.turns.map(t=>({...t, content:'问'.repeat(i-4)}))});
  };
  const revised = {...trunk, title:'New section title', status:'error', question:'原问题'};
  const mastered = {...leaf, mastery:'mastered', branchStyle:'divergent', anchor:{quote:'新出处'}};
  window.update = (theme, live, visible) => show(9, revised, mastered, theme, live, visible);
  window.translate = () => setLanguagePreferences({uiLanguage:'en'});
`, async page => {
  const edge = page.locator('.react-flow__edge');
  await edge.waitFor({state:'attached'});
  expect(await page.evaluate('lookups')).toBe(1);
  await page.evaluate('append()');
  expect.soft(await page.evaluate('lookups')).toBe(1);
  const leaf = page.locator('.tree-leaf-pill');
  await leaf.click();
  expect(await page.evaluate('selected')).toEqual([8, 'leaf']);
  await page.evaluate('update()');
  await page.locator('.tree-trunk-card.is-interrupted[data-wrap-title]').waitFor();
  expect(await page.locator('.tree-live-dot').count()).toBe(0);
  expect(await leaf.getAttribute('title')).toContain('新出处');
  expect(await leaf.getAttribute('class')).toContain('is-mastered');
  await page.evaluate("update('swiss')");
  await page.locator('.react-flow__edge-smoothstep').waitFor({state:'attached'});
  await page.evaluate("update('swiss', ['leaf'])");
  await leaf.locator('.tree-live-dot').waitFor();
  await page.evaluate("update('swiss', ['leaf'], [])");
  await page.locator('.tree-trunk-card.is-inactive-branch').waitFor();
  await page.evaluate('translate()');
  await page.getByText('All mastered (1)').waitFor();
  expect(await edge.getAttribute('aria-label')).toBe('From “New section title” to “旁支”');
});
