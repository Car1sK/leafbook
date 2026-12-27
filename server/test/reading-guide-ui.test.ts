import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Page } from 'playwright-core';
import { browserTest } from './browser-fixture.js';
import { quizzesIn } from '../src/ai/quiz-blocks.js';
import { workedReadingBlocks } from '../../web/src/lib/worked-reading';

function sample(language: string) {
  const file = new URL('../../examples/bounds/study-book' + language + '.json', import.meta.url);
  const book = JSON.parse(readFileSync(file, 'utf8'));
  return quizzesIn(book.chapters[1].nodes.half.content)[0]!.raw;
}

it('原题和要点可以跨段落，未匹配题干、跨题和普通列表保留原文',()=>{
  const q = ['**Question**', 'Each crate holds at most 12 kg.', 'What is the limit?'];
  const key = ['**Key information**', '- **Goal** Find the limit. — “What is the limit?”\n- **Limits** Up to 12 kg. — “at most 12 kg”'];
  expect(workedReadingBlocks([...q,...key])).toEqual([...q,[
    {role:'goal',text:'Find the limit.',quote:'What is the limit?'},
    {role:'constraint',text:'Up to 12 kg.',quote:'at most 12 kg'},
  ]]);
  for (const blocks of [[...q, '**Reasoning**', ...key], [...q,'**Question** New problem', ...key],
    [...q,'**Key information**\n- **Given** A fact without a quote.'], [...q,'### Next',...key]]) {
    expect(workedReadingBlocks(blocks)).toEqual(blocks);
  }
});

browserTest('切换复习档只读题干与解析，原句可查，冲突不泄题，切回恢复练习', `
  import {createRoot} from 'react-dom/client';
  import {MarkdownArticle} from './components/MarkdownArticle';
  import {api} from './lib/api';
  const root=createRoot(document.getElementById('root'));
  const item=${JSON.stringify(sample(''))};
  const text=[
    '**题目**', 'Each bin holds at most 12 kg. Which bin fits?',
    '**读题要点**\\n- **问什么** 找出合适的箱子。 — “Which bin fits?”\\n- **限制** 每箱最多 12 kg。 — “Each bin holds at most 12 kg.”',
    '**怎么想** 上限本身也符合条件。', '**卷面答案** 正好装满的箱子也可以。',
    '~~~quiz\\n'+JSON.stringify(item)+'\\n~~~',
    '~~~think\\n'+JSON.stringify({title:'先自己想想：为什么包含左端？',prompt:'区间左侧为方括号。',answer:'左方括号表示包含。'})+'\\n~~~',
    '~~~quiz\\n'+JSON.stringify({...item,question:'旧冲突题',answerLetter:'A',explanation:'不能信的解析'})+'\\n~~~',
  ].join('\\n\\n');
  window.calls=0;
  api.readQuiz=api.saveQuizAttempt=()=>{calls++;throw Error('unexpected request')};
  window.display=examReview=>root.render(<MarkdownArticle markdown={text} childNodes={[]}
    quizContext={{bookId:'b',chapterId:'c',nodeId:'n',ready:true,examReview}}/>);
  display(false);
`,async(page:Page)=>{
  const practice=page.locator('.study-quiz__option, .read-guide, .study-reveal__toggle, .choice-row, .study-quiz__pager, .request-reading');
  await page.locator('.read-guide').waitFor();
  await page.evaluate('display(true)');
  await page.getByText('左方括号表示包含。').waitFor();
  expect(await practice.count()).toBe(0);
  expect(await page.locator('.worked-example__options').count()).toBe(2);
  expect(await page.locator('.read-points').count()).toBe(2);
  await page.locator('.read-points__row').nth(1).click();
  expect(await page.locator('.read-points__source').innerText()).toBe('Each bin holds at most 12 kg.');
  const body = await page.locator('body').innerText();
  expect(body).toContain('参考答案');
  expect(body).toContain('为什么包含左端？');
  expect(body).toContain('区间左侧为方括号。');
  expect(body).toContain('答案与解析有分歧');
  expect(body).not.toMatch(/不能信的解析|排除选项|先自己想想|点击揭晓|分步读题|重做|确认答案/);
  await page.evaluate('display(false)');
  await page.locator('.read-guide').waitFor();
  expect(await page.locator('.study-reveal__toggle').count()).toBe(1);
  expect(await page.evaluate('calls')).toBe(0);
});
const card = `
  import {createRoot} from 'react-dom/client';
  import {QuizCard} from './components/StudyBlocks';
  import {ReviewSessionModal} from './components/ReviewSessionModal';
  import {api} from './lib/api';
  import {setLanguagePreferences} from './lib/language';
  import './styles/themes.css';
  import './styles/app.css';
  const item = ${JSON.stringify(sample(''))};
  const english = ${JSON.stringify(sample('.en'))};
  const old = {...item, guide:undefined, question:'What does half-open mean?'};
  const legacy = {...item,guide:{...item.guide,points:undefined}};
  const summary = {...english,question:'The display refreshed after a pause. '.repeat(6)+english.question,
    guide:{foreign:false,points:english.guide.points.slice(0,2)}};
  const root = createRoot(document.getElementById('root'));
  window.saves=[]; window.requests=[]; window.rates=[];
  api.saveQuizAttempt=async(id,data)=>{saves.push(data);return {attempt:{id:'attempt'}}};
  api.readQuiz=async(_,__,___,data,signal)=>new Promise(resolve=>{
    requests.push({data,signal,complete:()=>resolve({guide:{foreign:true,steps:[{...item.guide.steps[1],quote:'half-open'}]}})});
  });
  api.readReviewQuiz=async(_,__,___,id,hash,signal)=>new Promise(resolve=>{
    requests.push({id,hash,signal,complete:()=>resolve({guide:{...item.guide,steps:[]}})});
  });
  let due=item;
  api.getDueReviews=async()=>({cards:[{id:'one',cardType:'quiz',concept:'界限',prompt:{...due,correctIndex:1}}],totalCards:1,completedToday:0,deferredCount:0,dailyCap:10});
  api.rateReviewCard=async(id,rating)=>{rates.push(rating);return {card:{id}}};
  window.review=(previous=false)=>{due=previous?legacy:item;root.render(<ReviewSessionModal open onClose={()=>{}}/>);};
  window.plain=()=>{setLanguagePreferences({uiLanguage:'en'});root.render(<QuizCard rawJson={JSON.stringify([summary,{...summary,question:english.question}])}/>);};
  window.render=(multilingual=false, version=1)=>{
    setLanguagePreferences({uiLanguage:multilingual?'en':'zh-CN'});
    root.render(<div style={{height:'100vh',overflow:'auto',padding:12}}>
      <QuizCard rawJson={JSON.stringify([multilingual?english:item,old])}
        quizContext={{bookId:'book',chapterId:'ch',nodeId:'n',ready:true,version}}/>
    </div>);
  };
  render();
`;

browserTest('英文题先读原文、改选、分步判断和排除，只有最终选择计入成绩，重做清空草稿',card,async(page:Page)=>{
  const btn = (name:string)=>page.getByRole('button',{name,exact:true});
  const options=page.locator('.study-quiz__option');
  await btn('Which interval remains').waitFor();
  const toggle=btn('读题要点');
  expect(await toggle.getAttribute('aria-expanded')).toBe('true');
  expect(await page.locator('.read-points__row').count()).toBe(4);
  await page.locator('.read-points__row').last().press('Enter');
  expect(await page.locator('.read-points__source').innerText()).toContain('half-open interval');
  expect(await page.locator('.read-points__source .katex').count()).toBe(1);
  await toggle.click();
  expect(await page.locator('.read-points__source').count()).toBe(0);
  expect(await options.count()).toBe(0);
  expect(await page.locator('.study-quiz__question .katex').count()).toBe(2);
  expect(await page.locator('.study-quiz__explain').count()).toBe(0);
  await btn('这轮比较的中点').click();
  expect(await page.locator('.read-guide__reason').innerText()).toContain('再看这句');
  await btn('下一轮要搜索的范围').click();
  expect(await page.locator('.read-guide__reason').innerText()).toContain('读对了');
  await btn('下一步').click();
  await btn('不在，只包含左端点').click();
  await btn('第 2 题').click();
  await btn('第 1 题').click();
  expect(await btn('不在，只包含左端点').getAttribute('aria-pressed')).toBe('true');
  await btn('too small').click();
  await btn('中点和它左边的位置').click();
  await btn('去作答').click();
  await btn('排除选项 A').press('Enter');
  expect(await options.first().isDisabled()).toBe(true);
  await btn('排除选项 C').click();
  expect(await btn('排除选项 B').isDisabled()).toBe(true);
  await btn('恢复选项 A').click();
  expect(await page.evaluate('saves.length+requests.length')).toBe(0);
  await options.first().click();
  await page.locator('.study-quiz__explain.is-wrong').waitFor();
  expect(await page.locator('.read-miss').innerText()).toContain('重复检查');
  expect(await page.evaluate('saves')).toMatchObject([{selectedIndex:0,correctIndex:1,version:1}]);
  await btn('重做').click();
  expect(await page.locator('.read-guide__reason').count()).toBe(0);
  await btn('直接作答').click();
  expect(await page.locator('.choice-row.is-out').count()).toBe(0);
  await options.nth(1).click();
  await page.locator('.study-quiz__explain.is-correct').waitFor();
  expect(await page.evaluate('saves.length')).toBe(2);
});

browserTest('普通题可直接答，旧题主动拆读可以取消，迟到数据不替换其他题或新版本',card,async(page:Page)=>{
  const btn = (name:string)=>page.getByRole('button',{name,exact:true});
  await page.evaluate('render(true)');
  await btn('Read in steps').waitFor();
  expect(await page.locator('.study-quiz__option').count()).toBe(3);
  await btn('Read in steps').click();
  await btn('Skip to question').click();
  await btn('Q2').click();
  await btn('Summarize with AI').click();
  await btn('Preparing guide · Cancel').waitFor();
  await btn('Q1').click();
  await page.waitForFunction('requests[0].signal.aborted');
  await page.evaluate('requests[0].complete()');
  expect(await page.locator('.read-guide__body').count()).toBe(0);
  await btn('Q2').click();
  await btn('Summarize with AI').click();
  await btn('Eliminate option C').click();
  await page.evaluate('requests[1].complete()');
  await page.locator('.read-guide__body').waitFor();
  await btn('Skip to question').click();
  expect(await btn('Restore option C').count()).toBe(1);
  await page.evaluate('render(true,2)');
  await btn('Summarize with AI').waitFor();
  expect(await page.evaluate('saves.length')).toBe(0);
});

browserTest('长题自动整理在题干前，无步骤时也能直接作答，短题可手动展开',card,async(page:Page)=>{
  await page.evaluate('plain()');
  const toggle = page.getByRole('button',{name:'Key information',exact:true});
  await toggle.waitFor();
  expect(await toggle.getAttribute('aria-expanded')).toBe('true');
  expect(await page.locator('.read-points').evaluate(el=>el.nextElementSibling?.className)).toBe('study-quiz__question');
  expect(await page.locator('.read-points__row').count()).toBe(2);
  expect(await page.locator('.read-guide').count()).toBe(0);
  expect(await page.locator('.study-quiz__option').count()).toBe(3);
  await page.getByRole('button',{name:'Q2'}).click();
  expect(await toggle.getAttribute('aria-expanded')).toBe('false');
  await toggle.click();
  await page.locator('.read-points__row').first().click();
  expect(await page.locator('.read-points__source').innerText()).toContain('Which interval remains');
  expect(await page.evaluate('saves.length+requests.length')).toBe(0);
});

browserTest('旧错题补要点保留已经完成的步骤、改选和排除，不提前揭晓',card,async(page:Page)=>{
  await page.evaluate('review(true)');
  const btn = (name:string)=>page.getByRole('button',{name,exact:true});
  await btn('下一轮要搜索的范围').click();
  await btn('下一步').click();
  await btn('不在，只包含左端点').click();
  await btn('直接作答').click();
  await btn('排除选项 A').click();
  await btn('用 AI 整理要点').click();
  await page.evaluate('requests[0].complete()');
  await page.locator('.read-points__row').first().waitFor();
  expect(await btn('恢复选项 A').count()).toBe(1);
  await btn('分步读题').click();
  expect(await btn('不在，只包含左端点').getAttribute('aria-pressed')).toBe('true');
  expect(await page.locator('.review-rate-btn').count()).toBe(0);
  expect(await page.evaluate('rates.length+saves.length')).toBe(0);
});

browserTest('今日复习同样能读题和排除，读题不进入自评，不改变长期排期',card,async(page:Page)=>{
  await page.evaluate('review()');
  await page.locator('.read-guide__choices button').first().click();
  expect(await page.locator('.review-rate-btn').count()).toBe(0);
  await page.getByRole('button',{name:'直接作答'}).click();
  await page.getByRole('button',{name:'排除选项 A'}).click();
  await page.locator('.study-quiz__option').last().click();
  await page.locator('.read-miss').waitFor();
  expect(await page.evaluate('rates.length + saves.length')).toBe(0);
  await page.locator('.review-rate-btn').nth(2).click();
  await page.waitForFunction('rates.length===1');
});
