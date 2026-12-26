import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const shelf = `
  import { createRoot } from 'react-dom/client';
  import { App } from './App';
  import { api } from './lib/api';
  import './styles/themes.css';
  import './styles/app.css';
  import '@xyflow/react/dist/style.css';
  const saved = (id,title) => ({id,title,overview:'内容',updatedAt:'2026-01-01',totalNodes:1,chapterCount:1,generatedChapterCount:1,
    chapters:[{id:'chapter',index:1,title,summary:'',keyConcepts:[],status:'ready',rootNodeId:'root',
      nodes:{root:{id:'root',title,kind:'lecture',status:'ready',content:title+'的正文',parentId:null,childrenIds:[]}}}]});
  const books = [saved('original','原书')];
  api.listBooks = async () => ({books:[...books]});
  api.getReviewCounts = async () => ({dueToday:0,totalCards:0,completedToday:0,deferredCount:0});
  api.latestQuizAnswers = async () => ({answers:[]});
  api.getSettings = async () => ({providerMode:'api-key',apiKey:{localOllama:true,model:'demo',baseUrl:'http://127.0.0.1:11434/v1'},
    chatgpt:{session:{status:'disconnected'}}});
  window.reads = 0;
  api.getBook = async () => {
    reads++;
    if(window.slowOpen) await new Promise(done => window.opened=done);
    return {book:books[0]};
  };
  api.generateOutline = api.createManualBook = async input => {
    window.payload = input;
    await new Promise(done => window.finish=done);
    const book = saved('created',input.title);
    books.push(book);
    return {book};
  };
  api.generateDiagnosticQuestions = async (input,signal) => {
    window.signal = signal;
    if(window.delay) await new Promise(done => window.answer=done);
    return {questions:[{id:'q',topicTag:'主题',question:input.title+'问题',options:['已掌握','不了解']}]};
  };
  api.discoverSources = async () => ({candidates:[],referenceAnchors:[{kind:'course',name:'旧课',role:'入门'}]});
  createRoot(document.getElementById('root')).render(<App/>);
`;

browserTest('改书名、关闭公开匹配或切换复习时，不把旧题、迟到的摸底结果和隐藏的教材发给模型', shelf, async page => {
  const topic = page.locator('.create-main-row input');
  const quiz = page.getByRole('button', { name:'先做 3 题摸底' });
  const discover = page.locator('.discover-opt-toggle input');
  const submit = page.locator('.create-submit-btn');
  await topic.fill('物理');
  await discover.check();
  await quiz.click();
  await page.locator('.diagnostic-opt').first().click();
  const preference = page.getByPlaceholder(/指定想参照/);
  await preference.fill('物理教材');
  await topic.fill('历史');
  expect(await page.locator('.diagnostic-q').count()).toBe(0);
  await submit.click();
  expect(await preference.inputValue()).toBe('');
  await preference.fill('历史教材');
  await discover.uncheck();
  await page.evaluate('window.delay=true');
  await quiz.click();
  await page.waitForFunction('!!window.answer');
  await page.locator('.mode-pill-group--shelf button').filter({hasText:'复习'}).click();
  expect(await page.evaluate('window.signal.aborted')).toBe(true);
  await page.evaluate('window.answer()');
  await submit.click();
  await page.waitForFunction('!!window.payload');
  const input = await page.evaluate('window.payload');
  expect(input).toMatchObject({ title:'历史', learningMode:'review' });
  for (const key of ['diagnostic','diagnosticSummary','preferredReference','referenceAnchors','sources']) {
    expect(input).not.toHaveProperty(key);
  }
  await page.evaluate('window.finish()');
  await page.getByText('历史的正文').waitFor();
});

for (const slowOpen of [false, true]) {
  browserTest('新书在打开原书' + (slowOpen ? '之前' : '之后') + '保存成功也不抢走阅读位置', shelf, async page => {
    await page.setViewportSize({width:1440,height:900});
    const card = page.locator('.book-card').first();
    await card.getByRole('button',{name:'删除 原书'}).press('Enter');
    await card.getByRole('button',{name:'取消'}).press('Space');
    expect(await page.evaluate('window.reads')).toBe(0);
    await page.locator('.create-main-row input').fill('新书');
    if (slowOpen) {
      await page.evaluate('window.slowOpen=true');
      await page.getByRole('button',{name:'手动输目录'}).click();
      await page.locator('#manual-chapters').fill('新章节');
    }
    await page.locator('.create-submit-btn').click();
    await page.waitForFunction('!!window.finish');
    if (slowOpen) expect(await page.getByRole('button',{name:/正在创建/}).isDisabled()).toBe(true);
    await card.click();
    if (slowOpen) await page.waitForFunction('!!window.opened');
    else await page.getByText('原书的正文').waitFor();
    await page.evaluate('window.finish()');
    await page.locator('.toast').filter({hasText:'新书'}).waitFor();
    if (slowOpen) await page.evaluate('window.opened()');
    await page.getByText('原书的正文').waitFor();
    expect(await page.evaluate('location.hash')).toBe('#/book/original');
    await page.locator('.sidebar__footer button').first().click();
    await page.locator('.book-card__title').filter({hasText:'新书'}).waitFor();
  });
}
