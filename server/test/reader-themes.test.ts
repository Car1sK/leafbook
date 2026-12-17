import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const themes = ['folio', 'obsidian', 'swiss'];

async function checkContrast(page: any, selectors: string[]) {
  for (const theme of themes) {
    const ratios = await page.evaluate(
      ({ theme, selectors }: { theme: string; selectors: string[] }) => {
        document.documentElement.classList.add('is-switching-theme');
        document.documentElement.dataset.theme = theme;
        function luminance(rgb: string) {
          const [r, g, b] = rgb.match(/\d+/g)!.map(value => {
            const channel = Number(value) / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        }
        return selectors.map(selector => {
          const el = document.querySelector(selector)!;
          let bg = el;
          while (getComputedStyle(bg).backgroundColor === 'rgba(0, 0, 0, 0)') bg = bg.parentElement!;
          const fgValue = luminance(getComputedStyle(el).color);
          const bgValue = luminance(getComputedStyle(bg).backgroundColor);
          return (Math.max(fgValue, bgValue) + 0.05) / (Math.min(fgValue, bgValue) + 0.05);
        });
      },
      { theme, selectors },
    );
    selectors.forEach((selector, i) => expect.soft(ratios[i], theme + ' ' + selector).toBeGreaterThanOrEqual(4.5));
  }
}

browserTest(
  '三主题下章节标记和作答字母清晰，书架卡片有底色、边框与圆角',
  `
  import {createRoot} from 'react-dom/client';
  import {QuizCard} from './components/StudyBlocks';
  import './styles/themes.css';
  import './styles/app.css';
  const quiz = { question:'选择数字', options:['甲','乙'], answer:1 };
  createRoot(document.getElementById('root')).render(<>
    <div className="chapter-roadmap"><span className="chapter-roadmap__num is-ready">✓</span></div>
    <div className="sidebar"><button className="toc-item"><span className="toc-num">02</span></button></div>
    <button className="read-only-leaf-link">查看旁支</button>
    <div className="study-card--diagram"><button className="study-card__tool-btn">看图</button></div>
    <QuizCard rawJson={JSON.stringify(quiz)} />
    <div className="shelf-discover-card"><div className="shelf-discover-status">查找资料</div></div>
  </>);
`,
  async page => {
    await page.getByText('甲').click();
    await page.locator('.is-wrong .study-quiz__letter').waitFor();
    await checkContrast(page, [
      '.chapter-roadmap__num',
      '.toc-num',
      '.read-only-leaf-link',
      '.study-card--diagram .study-card__tool-btn',
      '.is-wrong .study-quiz__letter',
      '.is-correct .study-quiz__letter',
    ]);
    for (const theme of themes) {
      await page.evaluate((id: string) => {
        document.documentElement.dataset.theme = id;
      }, theme);
      const card = page.locator('.shelf-discover-card');
      expect(
        await card.evaluate((el: HTMLElement) => {
          const style = getComputedStyle(el);
          const status = getComputedStyle(el.firstElementChild!);
          return (
            style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
            parseFloat(style.borderRadius) > 0 &&
            parseFloat(status.borderRadius) > 0 &&
            parseFloat(status.borderWidth) > 0
          );
        }),
        theme,
      ).toBe(true);
    }
  },
);

browserTest(
  '三主题可选登录和安装入口清晰，桌面和手机均可确认切换 Ollama 免密模式',
  `
  import {createRoot} from 'react-dom/client';
  import {SettingsDrawer} from './components/SettingsDrawer';
  import {api} from './lib/api';
  import './styles/themes.css';
  import './styles/app.css';
  import './styles/login.css';
  api.getSearchConfig=async()=>({provider:'off',configured:{}});
  const settings={providerMode:'api-key',apiKey:{baseUrl:'',model:''},
    chatgpt:{available:false,session:{status:'disconnected',sharing:false},profiles:[],
    installer:{filename:'demo.sb-login',state:'absent',downloadUrl:'https://example.org',licenseUrl:'https://example.org'}}};
  createRoot(document.getElementById('root')).render(<SettingsDrawer open settings={settings} theme="folio" onSettingsChange={()=>{}}/>);
`,
  async page => {
    await page.getByRole('button', { name: 'ChatGPT 账号登录' }).click();
    await page.locator('.login-steps').waitFor();
    await checkContrast(page, [
      '.login-steps .primary-btn',
      '.login-steps .secondary-btn',
      '.login-note',
      '.segmented .is-active',
    ]);
    await page.getByRole('button', { name: 'API Key / Ollama' }).click();
    await page.locator('#api-base-url').fill('http://localhost:11434/v1');
    const toggle = page.getByRole('button', { name: '切换到免密模式' });
    await toggle.waitFor();
    for (const width of [1280, 375]) {
      await page.setViewportSize({width, height: 812});
      await checkContrast(page, ['.ollama-suggestion button']);
      for (const theme of themes) {
        await page.evaluate((id: string) => { document.documentElement.dataset.theme = id; }, theme);
        const box = await toggle.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(32);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(await page.locator('.drawer').evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
    }
    await toggle.click();
    await page.getByText(/本机 Ollama 无需 API Key/).waitFor();
  },
);
