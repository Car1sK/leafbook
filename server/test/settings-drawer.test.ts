import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

browserTest('设置抽屉隔离密钥、忽略过期回复、遮盖代理认证并续登原账号', `
  import {createRoot} from 'react-dom/client';
  import {SettingsDrawer} from './components/SettingsDrawer';
  import {api} from './lib/api';
  const root = createRoot(document.getElementById('root'));
  const legacy = {id: 'old', label: 'Legacy', status: 'reauth_required', requiresNewRegistration: true};
  const pending = {id: 'waiting', label: 'Pending', status: 'disconnected', pending: true};
  const settings = {
    providerMode: 'api-key', apiKey: {baseUrl: 'https://api.openai.com/v1', model: 'sample'},
    chatgpt: {available:true, session: {status: 'reauth_required', profileId: 'old'}, profiles: [legacy]},
    proxy: {mode: 'direct', customUrl: ''}
  };
  window.showAccounts = (includePending) => {
    settings.providerMode = 'chatgpt';
    settings.chatgpt.profiles = includePending ? [legacy, pending] : [legacy];
    render();
  };
  window.open = () => null;
  api.getSearchConfig = async () => ({provider: 'off'});
  api.signInChatGPT = async options => {
    window.login = options;
    return {session: settings.chatgpt.session, settings};
  };
  api.listApiKeyModels = () => new Promise(done => {
    window.finishList = () => done({models: [{slug: 'previous'}]});
  });
  api.testApiKey = input => new Promise(done => {
    window.sentKey = Boolean(input.apiKey);
    window.finishTest = () => done({model: 'old-reply'});
  });
  const render = () => root.render(<SettingsDrawer open settings={{...settings}} onSettingsChange={()=>{}} theme="folio" />);
  render();
`, async page => {
  const click = (name: string) => page.getByRole('button', { name }).click();
  const settle = () => page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
  const key = page.locator('#api-key-input');
  await key.fill('draft');
  await click('拉取模型列表');
  await click('DeepSeek');
  expect(await key.inputValue()).toBe('');
  await click('测试连接');
  expect(await page.evaluate('window.sentKey')).toBeUndefined();
  expect(await page.locator('body').innerText()).toMatch(/请.*API Key/);
  await key.fill('current-draft');
  await click('测试连接');
  expect(await page.evaluate('sentKey')).toBe(true);
  await page.evaluate('finishList()');
  await settle();
  expect(await page.locator('#api-model-suggestions').count()).toBe(0);
  expect(await page.getByRole('button', { name: '测试连接' }).isDisabled()).toBe(true);
  await key.fill('another-draft');
  await click('测试连接');
  await page.locator('#api-base-url').fill('https://model.invalid');
  await page.evaluate('finishTest()');
  await settle();
  expect(await key.inputValue()).toBe('');
  expect(await page.locator('#api-model-suggestions').count()).toBe(0);
  expect(await page.locator('body').innerText()).not.toMatch(/old-reply|已拉取/);
  await key.fill('current-draft');
  await click('拉取模型列表');
  await page.evaluate('finishList()');
  await settle();
  expect(await page.locator('#api-model-suggestions button').count()).toBe(1);
  await click('OpenRouter');
  expect(await page.locator('#api-model-suggestions').count()).toBe(0);
  expect(await page.locator('body').innerText()).not.toContain('已拉取');
  await click('自定义代理');
  const proxy = page.getByLabel('自定义代理地址');
  await proxy.fill('http://test:sample@proxy.invalid');
  expect(await proxy.getAttribute('type')).toBe('password');
  await page.evaluate('showAccounts(false)');
  await click('添加新账号');
  expect(await page.evaluate('login')).toEqual({ newProfile: true });
  await page.evaluate('showAccounts(true)');
  await click('继续登录');
  expect(await page.evaluate('login')).toEqual({ profileId: 'waiting' });
});

browserTest('未安装时登录入口仅展示独立安装说明，保留模型选择并隐藏未就绪的搜索', `
  import {createRoot} from 'react-dom/client';
  import {SettingsDrawer} from './components/SettingsDrawer';
  import {api} from './lib/api';
  window.actions=[];
  const settings={providerMode:'api-key',apiKey:{configured:true,needsActivation:true,keyMatchesBaseUrl:true,
    baseUrl:'https://model.invalid/v1',model:'fixture'},
    chatgpt:{available:false,installer:{state:'absent',filename:'demo.sb-login',downloadUrl:'https://github.com/example/component',licenseUrl:'https://github.com/example/license'},session:{status:'disconnected',sharing:false},profiles:[]}};
  api.getSearchConfig=async()=>({provider:'off',configured:{deepseek:false}});
  api.installChatGPT=async file=>{window.actions.push(file.name);throw Error('文件校验失败')};
  api.updateProvider=async input=>{window.actions.push(input.providerMode);return {...settings,apiKey:{...settings.apiKey,needsActivation:false}}};
  api.saveApiKey=async input=>{window.actions.push('save');return {settings}};
  createRoot(document.getElementById('root')).render(<SettingsDrawer open settings={settings}
    onSettingsChange={()=>{}} theme="folio" />);
`, async page=>{
  await page.locator('#api-key-input').waitFor();
  const loginTab=page.getByRole('button',{name:'ChatGPT 账号登录'});
  expect(await loginTab.count()).toBe(1);
  await loginTab.click();
  expect(await page.getByRole('link',{name:/下载组件/}).getAttribute('href')).toBe('https://github.com/example/component');
  expect(await page.locator('body').innerText()).toContain('非商业');
  expect(await page.evaluate('window.actions')).toEqual([]);
  expect(await page.locator('input[type=file]').getAttribute('accept')).toContain('.txt');
  await page.locator('input[type=file]').setInputFiles({name:'broken.sb-login',mimeType:'application/octet-stream',buffer:Buffer.from('broken')});
  await page.getByText(/文件校验失败/).waitFor();
  expect(await page.evaluate('window.actions.splice(0)')).toEqual(['broken.sb-login']);
  await page.getByRole('button',{name:'API Key / Ollama'}).click();
  expect(await page.locator('#source-search-provider option[value="chatgpt"]').count()).toBe(0);
  expect(await page.locator('#source-search-provider option[value="deepseek"]').count()).toBe(1);
  expect(await page.locator('body').innerText()).toContain('尚未启用');
  expect(await page.evaluate('window.actions')).toEqual([]);
  await page.getByRole('button',{name:'保存并启用'}).click();
  await page.getByText(/已加密保存/).waitFor();
  expect(await page.evaluate('window.actions')).toEqual(['save','api-key']);
});

browserTest('首次配置拦截空密钥，粘贴完整地址可纠正，Ollama 预设不会转发密钥', `
  import {createRoot} from 'react-dom/client';
  import {SettingsDrawer} from './components/SettingsDrawer';
  import {api} from './lib/api';
  import './styles/themes.css';
  import './styles/app.css';
  window.sent=[];
  let settings={providerMode:'api-key',apiKey:{configured:false,keyMatchesBaseUrl:false,
    baseUrl:'https://model.invalid/v1',model:'fixture'},chatgpt:{available:false,session:{status:'disconnected',sharing:false},profiles:[]}};
  api.getSearchConfig=async()=>({provider:'off',configured:{}});
  api.listApiKeyModels=async input=>{window.sent.push(input);return {models:[{slug:'local'}]}};
  api.testApiKey=async input=>{window.sent.push(input);return {ok:true,model:input.model,sampleReply:'OK'}};
  api.saveApiKey=async input=>{
    window.sent.push(input);
    settings={...settings,apiKey:{...settings.apiKey,...input}};
    return {settings};
  };
  api.updateProvider=async()=>settings;
  createRoot(document.getElementById('root')).render(<SettingsDrawer open settings={settings} onSettingsChange={()=>{}} theme="folio" />);
`,async page=>{
  const click = (name:string) => page.getByRole('button',{name}).click();
  const key = page.locator('#api-key-input');
  const url = page.locator('#api-base-url');
  await click('保存并启用');
  expect(await page.evaluate('sent')).toEqual([]);
  expect(await page.locator('body').innerText()).toMatch(/请.*API Key/);
  await url.fill('https://model.invalid/v1beta/openai/chat/completions/');
  await key.fill('draft');
  await click('测试连接');
  expect(await url.inputValue()).toBe('https://model.invalid/v1beta/openai');
  await click('本地 Ollama');
  expect(await key.isVisible()).toBe(false);
  await click('拉取模型列表');
  await click('测试连接');
  await click('保存并启用');
  await page.getByText(/已启用本机 Ollama/).waitFor();
  const requests = await page.evaluate('sent');
  expect(requests).toHaveLength(4);
  for(const input of requests.slice(1)){
    expect(input).toMatchObject({baseUrl:'http://127.0.0.1:11434/v1',localOllama:true});
    expect(input.apiKey).toBeUndefined();
  }
  await url.fill('https://other.invalid/v1');
  expect(await key.inputValue()).toBe('');
  await click('测试连接');
  expect(await page.evaluate('sent.length')).toBe(4);
  await key.fill('new-draft');
  await click('保存并启用');
  await page.getByText(/无法确认模型设置已保存/).waitFor();
  expect(await page.locator('body').innerText()).not.toContain('已加密保存');
});

browserTest('ChatGPT 只在共享成功时告知一次，模型旁始终保留额度归属和管理入口', `
  import {createRoot} from 'react-dom/client';
  import {SettingsDrawer} from './components/SettingsDrawer';
  import {api} from './lib/api';
  import {CHATGPT_LIMIT_MESSAGE} from '../../server/src/shared/model-connection';
  import './styles/themes.css';
  import './styles/app.css';
  import './styles/login.css';
  const root = createRoot(document.getElementById('root'));
  document.documentElement.dataset.theme = 'folio';
  const saved = new Map();
  Object.defineProperty(window, 'localStorage', { value: saved, configurable:true });
  saved.getItem = k=>saved.get(k);
  saved.setItem = (k,v)=>saved.set(k,v);
  window.opens=[];
  window.open=url=>window.opens.push(url);
  const settings={providerMode:'chatgpt',apiKey:{},chatgpt:{available:true,session:{status:'connected',sharing:false},
    usageUrl:'https://chatgpt.com/settings/usage',profiles:[],selectedModel:'previous'}};
  api.getSearchConfig=async()=>({provider:'off',configured:{}});
  api.getSettings=async()=>settings;
  api.listChatGPTModels=async()=>({models:[{slug:'sample',displayName:'Sample'}]});
  window.limit=()=>{api.listChatGPTModels=async()=>{throw new Error(CHATGPT_LIMIT_MESSAGE)}};
  window.show=(open,sharing)=>{settings.chatgpt.session.sharing=sharing;
    root.render(<SettingsDrawer open={open} settings={{...settings}}
      onSettingsChange={()=>{}} theme="folio" />)};
  show(true,false);
`,async page=>{
  await page.getByRole('dialog').waitFor();
  expect(await page.locator('body').innerText()).not.toContain('已开启额度共享');
  await page.evaluate('show(true,true)');
  await page.getByText(/已开启额度共享/).waitFor();
  const dismiss = page.getByRole('button',{name:'知道了'});
  expect(await dismiss.evaluate((button: HTMLElement) => getComputedStyle(button).borderStyle)).toBe('solid');
  await dismiss.click();
  expect(await page.getByText(/已开启额度共享/).count()).toBe(0);
  const selected = page.locator('select').filter({has:page.locator('option[value="sample"]')});
  expect(await selected.inputValue()).toBe('previous');
  await page.evaluate('show(false,true)');
  await page.getByRole('dialog').waitFor({state:'hidden'});
  await page.evaluate('show(true,true)');
  await page.getByText(/使用当前 ChatGPT 账号的套餐额度/).waitFor();
  expect(await page.locator('body').innerText()).not.toContain('已开启额度共享');
  expect(await page.evaluate('opens')).toEqual([]);
  await page.evaluate('limit()');
  await page.getByRole('button',{name:'刷新模型'}).click();
  await page.locator('.is-error').getByRole('button',{name:'管理套餐额度'}).waitFor();
  await page.getByRole('button',{name:'管理套餐额度'}).click();
  expect(await page.evaluate('opens')).toEqual(['https://chatgpt.com/settings/usage']);
});

browserTest('切换服务写入期间不允许改稿或关闭，延迟返回或启用失败后同步实际请求去向', `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {SettingsDrawer} from './components/SettingsDrawer';
  import {api} from './lib/api';
  let settings={providerMode:'api-key',supportsCredentialStorage:true,
    apiKey:{configured:false,localOllama:true,baseUrl:'http://127.0.0.1:11434/v1',model:'local'},
    chatgpt:{available:false,session:{status:'disconnected'},profiles:[]}};
  api.getSettings=async()=>settings;
  api.getSearchConfig=async()=>({provider:'off',configured:{}});
  api.saveApiKey=async input=>{
    await new Promise(res=>{ window.completeWrite=res; });
    settings={...settings,apiKey:{configured:true,baseUrl:input.baseUrl,model:input.model,keyMatchesBaseUrl:true}};
    return {settings};
  };
  api.updateProvider=async()=>{ if(window.failActivation) throw Error('未确认启用'); return settings };
  function Host(){
    const [current,set]=useState(settings);
    const [open,toggle]=useState(true);
    return <><output>{current.apiKey.baseUrl}</output><button onClick={()=>toggle(true)}>重开</button>
      <SettingsDrawer open={open} settings={current} onClose={()=>toggle(false)} onSettingsChange={set} theme="folio"/></>;
  }
  createRoot(document.getElementById('root')).render(<Host/>);
`, async page => {
  const close=page.getByRole('button',{name:'关闭设置'});
  const field=page.locator('#api-base-url');
  for(const domain of ['first','second']){
    const dest='https://'+domain+'.invalid/v1';
    await field.fill(dest);
    await page.locator('#api-key-input').fill('fixture');
    await page.locator('#api-model-input').fill(domain);
    await page.evaluate('window.completeWrite=null;window.failActivation='+(domain==='second'));
    await page.getByRole('button',{name:'保存并启用'}).click();
    await page.waitForFunction('typeof window.completeWrite === "function"');
    expect(await field.isEditable()).toBe(false);
    expect(await close.isDisabled()).toBe(true);
    await page.keyboard.press('Escape');
    expect(await close.isVisible()).toBe(true);
    await page.evaluate('completeWrite()');
    await page.waitForFunction((target:string)=>document.querySelector('output')?.textContent===target,dest);
    await close.click();
    await page.getByText('重开',{exact:true}).click();
    expect(await field.inputValue()).toBe(dest);
  }
});

browserTest('切换通道写入失败时保留原界面，提示不能确认切换', `
  import {createRoot} from 'react-dom/client';
  import {SettingsDrawer} from './components/SettingsDrawer';
  import {api} from './lib/api';
  const settings={providerMode:'api-key',apiKey:{configured:true,keyMatchesBaseUrl:true,
    baseUrl:'https://model.invalid/v1',model:'fixture'},chatgpt:{available:true,session:{status:'disconnected',sharing:false},profiles:[]}};
  api.getSearchConfig=async()=>({provider:'off',configured:{}});
  api.updateProvider=async()=>{throw Error('模拟写入失败')};
  api.getSettings=async()=>settings;
  createRoot(document.getElementById('root')).render(<SettingsDrawer open settings={settings}
    onSettingsChange={()=>{}} theme="folio" />);
`,async page=>{
  await page.locator('#api-key-input').waitFor();
  await page.getByRole('button',{name:'ChatGPT 账号登录'}).click();
  await page.getByRole('alert').filter({hasText:/切换/}).waitFor();
  expect(await page.locator('#api-key-input').isVisible()).toBe(true);
});

const storageFixture = `
  import {createRoot} from 'react-dom/client';
  import {SettingsDrawer} from './components/SettingsDrawer';
  import {api} from './lib/api';
  import './styles/themes.css';
  import './styles/app.css';
  import './styles/login.css';
  import './styles/source-search.css';
  const root = createRoot(document.getElementById('root'));
  document.documentElement.dataset.theme = 'folio';
  let settings = {
    supportsCredentialStorage:false, providerMode:'api-key',
    apiKey:{configured:true,keyMatchesBaseUrl:true,baseUrl:'https://model.invalid/v1',model:'sample'},
    chatgpt:{available:true,session:{status:'connected',sharing:true},profiles:[]},
    proxy:{mode:'direct',customUrl:''}
  };
  let search = {provider:'deepseek',configured:{deepseek:true,tavily:false,bocha:false}};
  window.calls = [];
  api.getSearchConfig = async () => search;
  api.updateSearch = async (provider,apiKey) => {
    calls.push({provider,apiKey});
    return search = {...search,provider};
  };
  api.updateProxy = async input => {
    calls.push(input);
    const customUrl = input.proxyUrl?.includes('@') ? new URL(input.proxyUrl).origin : input.proxyUrl ?? settings.proxy.customUrl;
    return {...settings,proxy:{mode:input.proxyMode,customUrl}};
  };
  api.listApiKeyModels = async input => { calls.push(input); return {models:[{slug:'sample'}]}; };
  window.emptyList = () => { api.listApiKeyModels = async () => ({models:[]}); };
  window.failList = () => { api.listApiKeyModels = async () => { throw Error('拉取失败'); }; };
  window.fullList = () => { api.listApiKeyModels = async input => {
    calls.push(input);
    return {models:[{slug:'local-a'},{slug:'local-b'}]};
  }; };
  api.testApiKey = async input => { calls.push(input); return {model:input.model}; };
  api.saveApiKey = async input => {
    calls.push(input);
    settings = {...settings,apiKey:input};
    return {settings};
  };
  api.updateProvider = async input => ({...settings,...input});
  const render = (open=true) => root.render(<SettingsDrawer open={open} settings={settings}
    theme="folio" onClose={()=>render(false)} onSettingsChange={next=>{settings=next;render()}}/>);
  window.reopen = (supportsCredentialStorage=false, apiKey=settings.apiKey) => {
    settings = {...settings,supportsCredentialStorage,apiKey};
    render();
  };
  render();
`;

browserTest('初次切换服务不把默认 OpenAI 模型带给其他平台或免密服务', storageFixture, async page => {
  const button = (name: string) => page.getByRole('button', { name, exact:true });
  await button('关闭设置').click();
  await page.evaluate("reopen(true,{configured:false,keyMatchesBaseUrl:false,baseUrl:'https://api.openai.com/v1',model:'gpt-4o-mini'})");
  const model = page.locator('#api-model-input');
  await button('DeepSeek').click();
  expect(await model.inputValue()).toBe('');
  await button('OpenAI').click();
  expect(await model.inputValue()).toBe('gpt-4o-mini');
  await button('本地 Ollama').click();
  expect(await model.inputValue()).toBe('');
  await button('保存并启用').click();
  expect(await model.evaluate((el:HTMLInputElement) => el.validity.valueMissing)).toBe(true);
  await button('测试连接').click();
  await page.getByText('请填写要使用的模型名称。').waitFor();
  expect(await page.evaluate('calls')).toEqual([]);
});

browserTest('Linux 首次仅预选本机，保留已有地址和模型，收到空列表或失败不显示成功', storageFixture, async page => {
  const button = (name: string) => page.getByRole('button', { name, exact:true });
  const url = page.locator('#api-base-url');
  const model = page.locator('#api-model-input');
  await url.waitFor();
  expect(await url.inputValue()).toBe('https://model.invalid/v1');
  expect(await model.inputValue()).toBe('sample');
  await button('关闭设置').click();
  await page.evaluate("reopen(false,{configured:false,keyMatchesBaseUrl:false,baseUrl:'https://api.openai.com/v1',model:'gpt-4o-mini'})");
  await url.waitFor();
  expect(await url.inputValue()).toBe('http://127.0.0.1:11434/v1');
  expect(await button('本地 Ollama').getAttribute('aria-pressed')).toBe('true');
  expect(await model.isEnabled()).toBe(true);
  expect(await button('拉取模型列表').isEnabled()).toBe(true);
  expect(await page.evaluate('calls')).toEqual([]);
  await model.fill('manual');
  await button('拉取模型列表').click();
  await button('sample').waitFor();
  expect(await model.inputValue()).toBe('manual');
  await page.evaluate("emptyList()");
  await button('拉取模型列表').click();
  await page.locator('.is-error').filter({hasText:/下载.*模型/}).waitFor();
  expect(await page.locator('#api-model-suggestions').count()).toBe(0);
  expect(await page.locator('body').innerText()).not.toContain('已拉取');
  await page.evaluate('failList()');
  await button('拉取模型列表').click();
  await page.locator('.is-error').filter({hasText:/拉取失败/}).waitFor();
  expect(await model.inputValue()).toBe('manual');
  await button('关闭设置').click();
  await page.evaluate("reopen(false,{configured:false,baseUrl:'https://model.invalid/v4',model:'existing'})");
  await url.waitFor();
  expect(await url.inputValue()).toBe('https://model.invalid/v4');
  expect(await model.inputValue()).toBe('existing');
  expect(await button('拉取模型列表').isDisabled()).toBe(true);
});

browserTest('本机回环根地址需明确免密并保留主机，列表不按手填内容过滤，点选后仍可手填', storageFixture, async page => {
  const button = (name: string) => page.getByRole('button', { name, exact:true });
  const url = page.locator('#api-base-url');
  const model = page.locator('#api-model-input');
  const optIn = button('切换到免密模式');
  for (const addr of ['http://localhost.invalid:11434', 'http://localhost:11435', 'http://127.0.0.2:11434',
    'http://127.1:11434', 'http://localhost:11434/other/../v1', 'https://localhost:11434']) {
    await url.fill(addr);
    await url.blur();
    expect(await optIn.count()).toBe(0);
  }
  for (const host of ['127.0.0.1','localhost','[::1]']) {
    const origin = 'http://' + host + ':11434';
    await url.fill(origin + '/');
    await url.blur();
    expect(await optIn.isVisible()).toBe(true);
    expect(await button('测试连接').isDisabled()).toBe(true);
    await optIn.click();
    expect(await url.inputValue()).toBe(origin + '/v1');
  }
  expect(await page.evaluate('calls')).toEqual([]);
  await model.fill('unrelated');
  await page.evaluate('fullList()');
  await button('拉取模型列表').click();
  await button('local-a').waitFor();
  expect(await model.inputValue()).toBe('unrelated');
  expect(await button('local-b').isVisible()).toBe(true);
  await button('local-b').click();
  expect(await model.inputValue()).toBe('local-b');
  expect(await button('local-b').getAttribute('aria-pressed')).toBe('true');
  await model.fill('manual');
  expect(await button('local-b').isVisible()).toBe(true);
  await button('测试连接').click();
  expect(await page.evaluate('calls')).toEqual([
    {baseUrl:'http://[::1]:11434/v1',localOllama:true},
    {baseUrl:'http://[::1]:11434/v1',localOllama:true,model:'manual'},
  ]);
});

browserTest('代理从首字符起遮挡，手动显隐，保存与重开只保留遮挡的公开地址', storageFixture, async page => {
  const button = (name: string) => page.getByRole('button', { name, exact:true });
  await page.evaluate('reopen(true)');
  await button('自定义代理').click();
  const proxy = page.getByLabel('自定义代理地址');
  expect(await proxy.getAttribute('type')).toBe('password');
  await proxy.fill('http://user:sample');
  expect(await proxy.getAttribute('type')).toBe('password');
  await proxy.fill('127.0.0.1:7890');
  await button('显示代理地址').click();
  expect(await proxy.getAttribute('type')).toBe('text');
  expect(await proxy.inputValue()).toBe('127.0.0.1:7890');
  await button('隐藏代理地址').click();
  expect(await proxy.getAttribute('type')).toBe('password');
  await proxy.fill('http://user:sample@proxy.invalid:7890');
  await button('显示代理地址').click();
  await button('保存').click();
  expect(await proxy.getAttribute('type')).toBe('password');
  expect(await proxy.inputValue()).toBe('http://proxy.invalid:7890');
  await button('显示代理地址').click();
  await button('保存').click();
  expect(await page.evaluate('calls[1]')).toEqual({proxyMode:'custom'});
  await button('显示代理地址').click();
  await proxy.fill('unsaved');
  await button('关闭设置').click();
  await page.evaluate('reopen(true)');
  expect(await proxy.getAttribute('type')).toBe('password');
  await button('显示代理地址').click();
  expect(await proxy.inputValue()).toBe('http://proxy.invalid:7890');
});

browserTest('完整对话地址仅允许同一基础路径复用密钥，远程空列表保留手输且无成功提示', storageFixture, async page => {
  const click = (name: string) => page.getByRole('button', {name, exact:true}).click();
  const url = page.locator('#api-base-url');
  const model = page.locator('#api-model-input');
  await click('关闭设置');
  await page.evaluate("reopen(true,{configured:true,keyMatchesBaseUrl:true,baseUrl:'https://model.invalid/v4',boundBaseUrl:'https://model.invalid/v4',model:'manual'})");
  await url.fill('https://model.invalid/v4/chat/completions/');
  await click('测试连接');
  expect(await url.inputValue()).toBe('https://model.invalid/v4');
  expect(await page.evaluate('calls.splice(0)')).toEqual([{baseUrl:'https://model.invalid/v4',model:'manual',localOllama:false}]);
  await page.evaluate('emptyList()');
  await click('拉取模型列表');
  await page.locator('.is-error').filter({hasText:/手动填写模型/}).waitFor();
  expect(await page.locator('body').innerText()).not.toContain('已拉取');
  expect(await model.inputValue()).toBe('manual');
  await url.fill('https://model.invalid/v4/other/chat/completions');
  for (const action of ['测试连接','保存并启用','拉取模型列表']) {
    await click(action);
    await page.locator('.is-error').filter({hasText:/API Key/}).waitFor();
  }
  expect(await page.evaluate('calls')).toEqual([]);
  await click('本地 Ollama');
  expect(await model.inputValue()).toBe('manual');
});

browserTest('无法安全保存时不接受密钥或登录，旧搜索可退回公开资料，代理仍可保存无认证地址', storageFixture, async page => {
  const button = (name: string) => page.getByRole('button', { name, exact:true });
  const search = page.locator('#source-search-provider');
  await search.locator('option:checked[value="deepseek"]').waitFor({state:'attached'});
  expect(await page.locator('body').innerText()).not.toMatch(/加密保存|已保存.*密钥/);
  expect(await page.locator('#api-key-input:enabled, .search-settings input:enabled, input[type=file]').count()).toBe(0);
  for (const name of ['ChatGPT 账号登录','保存并启用','测试连接','拉取模型列表','保存搜索设置','清除搜索密钥']) {
    expect(await button(name).and(page.locator(':enabled')).count(), name).toBe(0);
  }
  expect(await search.locator('option:enabled').allTextContents()).toEqual(['仅用免密钥公开资料']);
  await search.selectOption('off');
  await button('保存搜索设置').click();
  await page.getByText('搜索设置已保存。').waitFor();
  expect(await page.evaluate('calls.splice(0)')).toEqual([{provider:'off'}]);

  await button('自定义代理').click();
  const proxy = page.getByLabel('自定义代理地址');
  await proxy.fill('user:sample@proxy.invalid:8080');
  expect(await button('保存').isDisabled()).toBe(true);
  await proxy.press('Enter');
  expect(await page.evaluate('calls')).toEqual([]);
  await proxy.fill('127.0.0.1:8080');
  await button('保存').click();
  expect(await page.evaluate('calls')).toEqual([{proxyMode:'custom',proxyUrl:'127.0.0.1:8080'}]);
  await button('关闭设置').click();
  await page.evaluate('reopen()');
  await search.waitFor();
  expect(await search.inputValue()).toBe('off');
  expect(await proxy.inputValue()).toBe('127.0.0.1:8080');
});

browserTest('手填本机地址需确认免密，确认后可拉取、测试、保存并重开，改地址后重新确认', storageFixture, async page => {
  const button = (name: string) => page.getByRole('button', { name, exact:true });
  const url = page.locator('#api-base-url');
  const local = 'http://localhost:11434/v1';
  await url.fill(local + '/');
  await url.blur();
  await button('切换到免密模式').waitFor();
  expect(await button('保存并启用').isDisabled()).toBe(true);
  expect(await button('测试连接').isDisabled()).toBe(true);
  expect(await button('拉取模型列表').isDisabled()).toBe(true);
  await url.press('Enter');
  expect(await page.evaluate('calls')).toEqual([]);
  await button('切换到免密模式').click();
  await button('拉取模型列表').click();
  await button('测试连接').click();
  await button('保存并启用').click();
  await page.getByText('已启用本机 Ollama。').waitFor();
  const requests = await page.evaluate('calls');
  expect(requests).toHaveLength(3);
  for (const request of requests) {
    expect(request).toMatchObject({baseUrl:local,localOllama:true});
    expect(request.apiKey).toBeUndefined();
  }
  await button('关闭设置').click();
  await page.evaluate('reopen()');
  await page.getByText(/本机 Ollama 无需 API Key/).waitFor();
  expect(await url.inputValue()).toBe(local);
  await url.fill('http://[::1]:11434/v1');
  expect(await button('保存并启用').isDisabled()).toBe(true);
  await button('本地 Ollama').click();
  expect(await button('保存并启用').isEnabled()).toBe(true);
});

browserTest('支持安全保存时手填本机地址保留密钥模式，搜索密钥和代理认证仍可保存', storageFixture, async page => {
  await page.evaluate('reopen(true)');
  const button = (name: string) => page.getByRole('button', { name, exact:true });
  await page.locator('#api-base-url').fill('http://127.0.0.1:11434/v1');
  await button('切换到免密模式').waitFor();
  await page.locator('#api-key-input').fill('model-draft');
  await button('测试连接').click();
  await page.locator('#source-search-provider').selectOption('bocha');
  await page.getByLabel('博查 搜索密钥').fill('search-draft');
  await button('保存搜索设置').click();
  await button('自定义代理').click();
  await page.getByLabel('自定义代理地址').fill('http://user:sample@proxy.invalid:8080');
  await button('保存').click();
  expect(await page.evaluate('calls')).toEqual([
    expect.objectContaining({apiKey:'model-draft',localOllama:false}),
    {provider:'bocha',apiKey:'search-draft'},
    {proxyMode:'custom',proxyUrl:'http://user:sample@proxy.invalid:8080'},
  ]);
});

browserTest('离线阅读可继续，打开设置提示保留八秒，普通和额度提示分别保留原时长', `
  import {createRoot} from 'react-dom/client';
  import {App} from './App';
  import {api} from './lib/api';
  import {CHATGPT_LIMIT_MESSAGE} from '../../server/src/shared/model-connection';
  import './styles/themes.css';
  import './styles/app.css';
  import './styles/login.css';
  import '@xyflow/react/dist/style.css';
  const node = {id:'n',title:'第一节',parentId:null,childrenIds:[],kind:'lecture',status:'ready',content:'已保存的离线正文'};
  const book = {id:'demo',title:'离线测试书',isExample:false,chapters:[{
    id:'ch',title:'第一章',index:1,status:'ready',summary:'',keyConcepts:[],rootNodeId:'n',nodes:{n:node}
  }]};
  api.getSettings = async () => ({
    supportsCredentialStorage:false,providerMode:'api-key',
    apiKey:{configured:true,keyMatchesBaseUrl:true,baseUrl:'https://model.invalid/v1',model:'old'},
    chatgpt:{available:false,session:{status:'disconnected'},usageUrl:'https://usage.invalid/'}
  });
  api.getSearchConfig = async () => ({provider:'off',configured:{}});
  api.getReviewCounts = async () => ({dueToday:0,totalCards:0,completedToday:0,deferredCount:0});
  api.latestQuizAnswers = async () => ({answers:[]});
  api.listBooks = async () => ({books:[book]});
  window.failList = limit => { api.listBooks = async () => { throw Error(limit ? CHATGPT_LIMIT_MESSAGE : '读取书架失败。'); }; };
  api.getBook = async () => ({book});
  createRoot(document.getElementById('root')).render(<App/>);
`, async page => {
  const toast = page.locator('.toast');
  const open = toast.getByRole('button',{name:'打开设置'});
  const reload = page.getByRole('button',{name:'LeafBook'});
  await page.getByText('离线测试书').waitFor();
  await page.getByRole('button',{name:/点击配置本机 Ollama/}).waitFor();
  const shelf = await page.locator('.create-panel').innerText();
  expect(shelf).toContain('请在设置中启用本机 Ollama');
  expect(shelf).not.toMatch(/启用 API Key|登录 ChatGPT/);
  expect(await page.getByRole('button',{name:'配置连接'}).isVisible()).toBe(true);
  await page.clock.install({time:new Date('2026-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  async function checkDuration(ms: number) {
    await toast.waitFor();
    await page.clock.fastForward(ms - 100);
    expect(await toast.isVisible()).toBe(true);
    await page.clock.fastForward(200);
    await toast.waitFor({state:'hidden'});
  }
  await page.evaluate('failList(false)');
  await reload.click();
  await checkDuration(3800);
  await page.evaluate('failList(true)');
  await reload.click();
  await toast.getByRole('link',{name:'管理套餐额度'}).waitFor();
  await checkDuration(10000);
  await page.getByText('离线测试书').click();
  await page.getByText('已保存的离线正文').waitFor();
  const generate = page.getByRole('button',{name:'继续生成下一节'});
  await generate.click();
  await open.waitFor();
  await checkDuration(8000);
  await generate.click();
  await page.clock.fastForward(7000);
  await open.click();
  await page.getByRole('dialog',{name:'AI 连接与外观设置'}).waitFor();
  expect(await toast.isVisible()).toBe(false);
});
