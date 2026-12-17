import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QuizCard, hashQuizQuestion } from '../../web/src/components/StudyBlocks.js';
import { browserTest } from './browser-fixture.js';

const old = { question: '2 + 2 = ?', options: ['4', '5'], answer: 1, explanation: '新版的另一份解析。' };
it('同题同选项改过答案时，重开仍显示当时的对错，不展示新版解析冒充旧答', () => {
  const hash = hashQuizQuestion(old.question, old.options);
  const html = renderToStaticMarkup(
    createElement(QuizCard, {
      rawJson: JSON.stringify(old),
      quizContext: {
        bookId: 'book',
        chapterId: 'ch',
        nodeId: 'n',
        savedAnswers: { [hash]: { selectedIndex: 0, correctIndex: 0, isCorrect: true } },
      },
    }),
  );
  expect(html).toContain('当时答对了');
  expect(html).not.toContain('新版的另一份解析');
  expect(html).not.toContain('正确答案是 B');
});
const fixture = `
 import {useState} from 'react';
 import {createRoot} from 'react-dom/client';
 import {api} from './lib/api';
 import {QuizCard} from './components/StudyBlocks';
 import {MarkdownArticle} from './components/MarkdownArticle';
 import {quizKey,parseQuizPayload} from '../../server/src/shared/quiz';
 import './styles/themes.css';
 import './styles/app.css';
 const a=${JSON.stringify(old)},b={...a,question:'3 + 2 = ?'};
 const rows=[a,b];
 const raw=JSON.stringify(rows);
 window.grades=[];window.edits=[];window.checks=0;
 api.saveQuizAttempt=async (_,p)=>{window.grades.push(p);return {attempt:{id:'ok',...p,isCorrect:p.selectedIndex===p.correctIndex}}};
 api.checkAnswer=async()=>{window.checks++;return {note:{name:'说明',status:'uncertain',reason:'只看到了题目，缺少相关评分依据。'}}};
 const quality={quizzes:parseQuizPayload(raw).map(({item},i)=>({id:'qv_'+i,key:quizKey(item),status:i?'unverified':'conflict',reason:'两份解答不一致。'}))};
 const context={bookId:'book',chapterId:'ch',nodeId:'n',version:1,turnId:'t',quality,allowCheck:true,
   onEdit:async edit=>{window.edits.push(edit)}};
 const noop=()=>{};
 function Demo(){
  const [stream,set]=useState(true);
  return <main style={{width:600}}>
   <button onClick={()=>set(false)}>完成生成</button>
   <MarkdownArticle markdown={'讲解正文。\\n\\n~~~quiz\\n'+raw+'\\n~~~\\n\\n后续文字'} isStreaming={stream}
     quizContext={context} childNodes={[]} onTermClick={noop} onHighlightClick={noop} onTextSelect={noop}/>
  </main>
 }
 createRoot(document.getElementById('root')).render(<Demo/>);
`;
browserTest('核验中不能抢答，冲突暂停计分，未核验可答，单题确认与手动核对都需主动触发', fixture, async page => {
  await page.getByText('完成生成').waitFor();
  expect(await page.locator('.study-quiz__option:not(:disabled)').count()).toBe(0);
  await page.getByText('完成生成').click();
  await page
    .getByText(/答案存疑/)
    .first()
    .waitFor();
  expect(await page.locator('.study-quiz__option:disabled').count()).toBe(2);
  await page.getByRole('button', { name: '手动确认答案' }).click();
  await page.getByRole('button', { name: '选 A', exact: true }).click();
  expect(await page.evaluate('window.edits')).toHaveLength(0);
  await page.getByRole('button', { name: '确认选 A' }).click();
  expect(await page.evaluate('window.edits')).toEqual([
    expect.objectContaining({ action: 'confirm', index: 0, questionHash: 'qv_0' }),
  ]);
  await page.getByRole('button', { name: '重出此题' }).click();
  expect(await page.evaluate('window.edits')).toHaveLength(2);
  await page.locator('.study-quiz__dot').last().click();
  await page
    .getByText(/未完成核验/)
    .first()
    .waitFor();
  await page.locator('.study-quiz__option').last().click();
  await page.getByText('答对了', { exact: true }).waitFor();
  expect(await page.evaluate('window.grades')).toEqual([
    expect.objectContaining({ turnId: 't', version: 1, questionHash: 'qv_1' }),
  ]);
  expect(await page.evaluate('window.checks')).toBe(0);
  await page.getByRole('button', { name: '核对出处与推导' }).click();
  await page
    .getByText(/缺少相关评分依据/)
    .first()
    .waitFor();
  expect(await page.evaluate('window.checks')).toBe(1);
});

const repairedGroup = `
 import {useState} from 'react';
 import {createRoot} from 'react-dom/client';
 import {QuizCard} from './components/StudyBlocks';
 import {quizKey,parseQuizPayload} from '../../server/src/shared/quiz';
 function Group() {
   const [version,setVersion] = useState(1);
   const raw=JSON.stringify([${JSON.stringify(old)}, {question:'确认这一题',options:['是','否'],answer: version===1?1:0}]);
   const quality={quizzes:parseQuizPayload(raw).map(({item},i)=>({id:'qv_'+i+'_'+(i===0?1:version),key:quizKey(item),status:i===0?'verified':version===1?'conflict':'confirmed'}))};
   return <QuizCard rawJson={raw} quizContext={{bookId:'b',chapterId:'c',nodeId:'n',version,quality,onEdit:async()=>setVersion(2)}}/>;
 }
 createRoot(document.getElementById('root')).render(<Group/>);
`;
browserTest('修正第二题后仍停在第二题，新版本不带入旧作答', repairedGroup, async page => {
  await page.getByText('第 2 题').click();
  await page.getByRole('button', { name: '手动确认答案' }).click();
  await page.getByRole('button', { name: '选 A', exact: true }).click();
  await page.getByRole('button', { name: '确认选 A' }).click();
  await page.locator('.quiz-conflict').waitFor({ state: 'detached' });
  expect(await page.getByText('确认这一题').count()).toBe(1);
  expect(await page.getByText('答案由你确认').count()).toBe(1);
  expect(await page.locator('.study-quiz__option:not(:disabled)').count()).toBe(2);
});
