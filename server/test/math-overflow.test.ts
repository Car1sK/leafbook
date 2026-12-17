import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const short = String.raw`$\frac{1}{2}$`;
const tall = String.raw`\dfrac{\sqrt{1+x^2}}{\displaystyle\sum_{i=1}^{n}\dfrac{1}{i^2}}`;
const wide = 'a+'.repeat(55) + 'z';
const article = [`正文 ${short} $${wide}$`, `$$\n${tall}\n$$`, `$$\n${wide}\n$$`].join('\n\n');
const quiz = JSON.stringify({ items: [{ question: short, hint: short, options: [`$${tall}$`, `$${wide}$`], answer: 0 }] });
const reveal = JSON.stringify({ title: short, prompt: `$$${tall}$$`, answer: `$$${wide}$$` });

browserTest('三主题下正文与卡片的分式无竖条，根号和求和上下沿完整，长公式可横向读到末尾', `
  import {createRoot} from 'react-dom/client';
  import {MarkdownArticle} from './components/MarkdownArticle';
  import {QuizCard, RevealCard} from './components/StudyBlocks';
  import {renderInlineCardText} from './lib/cardMath';
  import './styles/themes.css';
  import './styles/app.css';
  createRoot(document.getElementById('root')).render(
    <main style={{width: 480}}>
      <MarkdownArticle markdown={${JSON.stringify(article)}} childNodes={[]} />
      <div className="prose">
        <QuizCard rawJson={${JSON.stringify(quiz)}} />
        <RevealCard rawText={${JSON.stringify(reveal)}} />
      </div>
      <div className="review-card__misconception">
        <span>上次易错点：{renderInlineCardText(${JSON.stringify(short + ' $' + tall + '$')})}</span>
      </div>
    </main>
  );
`, async page => {
  // 离线浏览器也要用真实的 KaTeX 字体，回退字体的行高会掩盖溢出。
  const path = createRequire(import.meta.url).resolve('katex/dist/katex.min.css');
  const css = readFileSync(path, 'utf8').replace(/url\((fonts\/[^)]+\.woff2)\)/g, (_, font) =>
    `url(data:font/woff2;base64,${readFileSync(join(dirname(path), font), 'base64')})`);
  await page.evaluate((css: string) => {
    document.head.prepend(Object.assign(document.createElement('style'), { textContent: css }));
  }, css);
  await page.getByRole('button', { name: '提示' }).click();
  await page.getByRole('button', { name: '点击揭晓答案' }).click();
  await page.locator('.study-reveal__answer .katex').waitFor();
  await page.evaluate(() => document.fonts.ready);

  for (const theme of ['folio', 'obsidian', 'swiss']) {
    const results = await page.evaluate((theme: string) => {
      document.documentElement.dataset.theme = theme;
      return Array.from(document.querySelectorAll<HTMLElement>('.katex'), math => {
        const box = math.closest<HTMLElement>('.katex-display') ?? math;
        const rect = box.getBoundingClientRect();
        const parts = math.querySelectorAll('.katex-base, .katex-strut, .katex-html svg, .frac-line, .mord:not(:has(*))');
        const clipped = Array.from(parts).some(part => {
          const { top, bottom } = part.getBoundingClientRect();
          return top < rect.top || bottom > rect.top + box.clientHeight + 0.5;
        });
        const bases = math.querySelectorAll('.katex-base');
        const start = bases[0].getBoundingClientRect().left;
        box.scrollLeft = box.scrollWidth;
        const end = bases[bases.length - 1].getBoundingClientRect().right;
        const style = getComputedStyle(box);
        const scrolled = box.scrollLeft > 0 && style.overflowX === 'auto';
        box.scrollLeft = 0;
        return {
          tex: math.querySelector('annotation')?.textContent,
          clipped, scrolled, fits: start >= rect.left - 1 && end <= rect.right + 1,
          verticalOverflow: box.scrollHeight - box.clientHeight, overflowY: style.overflowY,
        };
      });
    }, theme);
    expect(results, theme).toHaveLength(13);
    for (const result of results) {
      expect(result, `${theme} ${result.tex}`).toMatchObject({
        clipped: false, verticalOverflow: 0, overflowY: 'hidden', fits: true, scrolled: result.tex === wide,
      });
    }
  }
});
