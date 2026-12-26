import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const fixture = `
import {createRoot} from 'react-dom/client';
import {App} from './App';
import {api} from './lib/api';
import {setLanguagePreferences} from './lib/language';
import './styles/themes.css';
import './styles/app.css';
import './styles/login.css';
import '@xyflow/react/dist/style.css';
let preferences={uiLanguage:'system',systemLanguage:'en',defaultExplanationLanguage:'interface'};
setLanguagePreferences(preferences);
api.setLanguages=async patch=>preferences={...preferences,...patch};
api.getSettings=async()=>({
  ...preferences, supportsCredentialStorage:false,providerMode:'api-key',
  apiKey:{configured:false,baseUrl:'',model:''},
  chatgpt:{available:false,session:{status:'disconnected'}}
});
api.getSearchConfig=async()=>({provider:'off',configured:{}});
api.getReviewCounts = async () => ({dueToday:0,totalCards:0,completedToday:0,deferredCount:0});
api.latestQuizAnswers=async()=>({answers:[]});
api.listBooks=async()=>({books:[]});
api.createManualBook=async input=>{
  window.submitted=input;
  const root={id:'root',title:'Original',parentId:null,childrenIds:[],kind:'lecture',status:'ready',content:'The imported quote stays intact.'};
  return {book:{...input,id:'book_demo',chapters:[{...input.chapters[0],id:'ch',index:1,status:'ready',rootNodeId:'root',nodes:{root}}]}};
};
api.setBookLanguages=async (id,patch)=>{window.updated=patch;return {...patch,updatedAt:new Date().toISOString()}};
createRoot(document.getElementById('root')).render(<App/>);
`;
browserTest('language controls preserve a draft and distinguish the UI, book and exam answer defaults',fixture,async page=>{
  await page.setViewportSize({width:1440,height:900});
  const ui=page.locator('.language-shortcut select');
  await page.getByRole('button',{name:'Exam review',exact:true}).click();
  const form=page.locator('.create-panel form');
  const topic=form.locator('.create-main-row input');
  await topic.fill('原题 · Mechanics');
  const teaching=form.getByRole('combobox').first();
  const exam=form.getByRole('combobox').nth(1);
  expect(await teaching.inputValue()).toBe('en');
  await teaching.selectOption('zh-CN');
  await exam.selectOption('other');
  await form.locator('.language-field input').fill('Français');
  await ui.selectOption('zh-CN');
  await page.getByRole('button',{name:'手动输目录'}).click();
  expect(await topic.inputValue()).toBe('原题 · Mechanics');
  expect(await form.locator('.language-field input').inputValue()).toBe('Français');
  await page.locator('#manual-chapters').fill('Kinetic energy');
  await ui.selectOption('en');
  await page.getByRole('button',{name:'Create book',exact:true}).click();
  await page.getByText('The imported quote stays intact.').waitFor();
  expect(await page.evaluate(()=>(window as any).submitted)).toMatchObject({
    explanationLanguage:'zh-CN',examAnswerLanguage:'Français',learningMode:'review',title:'原题 · Mechanics',
  });
  await page.getByRole('button',{name:'Book languages'}).click();
  const editor=page.locator('.book-languages');
  await editor.getByRole('combobox').first().selectOption('en');
  await editor.getByRole('combobox').nth(1).selectOption('same');
  await editor.getByRole('button',{name:'Save',exact:true}).click();
  await page.getByRole('button',{name:'Book languages'}).waitFor();
  expect(await page.evaluate(()=>(window as any).updated)).toEqual({explanationLanguage:'en'});
  await ui.selectOption('zh-CN');
  await page.getByRole('button',{name:'本书语言'}).waitFor();
  expect(await page.locator('html').getAttribute('lang')).toBe('zh-CN');
  expect(await page.getByText('The imported quote stays intact.').count()).toBe(1);
});
