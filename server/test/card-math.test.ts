import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import katex from 'katex';
import { expect, it, vi } from 'vitest';
import { MarkdownArticle } from '../../web/src/components/MarkdownArticle.js';
import { hashQuizQuestion, renderInlineCardText } from '../../web/src/components/StudyBlocks.js';
import { renderExplicitMath } from '../../web/src/lib/cardMath.js';
import { browserTest } from './browser-fixture.js';

const quiz = {
  question: String.raw`方程 \(y^{(4)}-2y^{(3)}+2y''-2y'+y=0\) 的特征方程是？`,
  options: [String.raw`\(r^4-2r^3+2r^2-2r+1=0\)`, '$r^2+1=0$'],
  answer: 0,
  hint: String.raw`试代入 **\(y=e^{rx}\)**。`,
  explanation: String.raw`两边除以 \(e^{rx}\) 得
\[
  \frac{y^{(4)}}{e^{rx}}
  = r^4
\]`,
};
const rawJson = JSON.stringify({ items: [quiz] });
const inline = (text: string) => renderToStaticMarkup(createElement('div', null, renderInlineCardText(text)));

it('正文和互动卡明确限制宏展开，保持不信任外部内容', () => {
  const render = vi.spyOn(katex, 'renderToString');
  try {
    inline('$x$');
    renderToStaticMarkup(createElement(MarkdownArticle, {
      markdown: '$y$', childNodes: [], onTermClick() {}, onTextSelect() {}, onHighlightClick() {},
    }));
    for (const expr of ['x', 'y']) {
      expect(render).toHaveBeenCalledWith(expr, expect.objectContaining({ trust: false, maxExpand: 500 }));
    }
  } finally {
    render.mockRestore();
  }
});

browserTest('正文、互动卡和纯文本对公式使用相同的尺寸上限，普通分式仍能排版', `
  import {createRoot} from 'react-dom/client';
  import {MarkdownArticle} from './components/MarkdownArticle';
  import {renderExplicitMath, renderInlineCardText} from './lib/cardMath';
  const text = '$\\\\rule{64em}{1em}$ 和 $\\\\frac{1}{2}$';
  createRoot(document.getElementById('root')).render(<>
    <MarkdownArticle markdown={text} childNodes={[]} />
    <div>{renderInlineCardText(text)}</div>
    <div>{renderExplicitMath(text)}</div>
  </>);
`, async page => {
  await page.locator('.mfrac').nth(2).waitFor();
  expect(await page.locator('.katex .katex-rule').evaluateAll((rules: HTMLElement[]) =>
    rules.map(rule => rule.style.borderRightWidth))).toEqual(['10em', '10em', '10em']);
});

it('从正文 quiz JSON 解码单反斜线公式，按原题和原选项恢复作答、显示跨行解析', () => {
  const render = (savedAnswers?: Record<string, number>) => renderToStaticMarkup(createElement(MarkdownArticle, {
    markdown: ['```quiz', rawJson, '```'].join('\n'),
    quizContext: { bookId: 'b', chapterId: 'c', nodeId: 'n', savedAnswers },
    childNodes: [], onTermClick() {}, onTextSelect() {}, onHighlightClick() {},
  }));
  const before = render();
  expect(before.match(/class="katex"/g)).toHaveLength(3);
  expect(before).not.toContain('两边除以');
  const after = render({ [hashQuizQuestion(quiz.question, quiz.options)]: 0 });
  expect(after).toContain('答对了');
  expect(after).toContain('r^4-2r^3+2r^2-2r+1=0</annotation>');
  expect(after).toContain('class="katex-display"');
  expect(after).toContain('class="mfrac"');
  expect(after).not.toMatch(/katex-error|\\[()\[\]]/);
});

it('金额不与后面紧邻的公式配对，纯文本入口保留代码与原有标记', () => {
  const text = '价格$3.50到$10，求$x$，**$ 2x $**，`$code$`，x^2\n```ts\nconst s = "$a$";\n```';
  const html = renderToStaticMarkup(createElement('div', null, renderExplicitMath(text)));
  expect(html.match(/class="katex"/g)).toHaveLength(2);
  expect(html).toContain('价格$3.50到$10，求<span');
  expect(html).toContain('x</annotation>');
  expect(html).toContain('2x</annotation>');
  expect(html).toContain('**，`$code$`，x^2');
  expect(html).toContain('$a$');
  expect(html).not.toMatch(/<strong>|<code/);
});

it('混排保留粗体、代码、美元金额和普通文本，四种公式可在同一段出现', () => {
  const html = inline('**重点 \\(x_1^*\\)**、$2x$、$$a^2$$、\\[b^2\\]，`$c$ \\(d\\)`，$5 到 $10，另有 $y$ 和 x^2');
  expect(html.match(/class="katex"/g)).toHaveLength(5);
  expect(html.match(/class="katex-display"/g)).toHaveLength(2);
  expect(html).toContain('<strong>重点 <span');
  expect(html).toContain('<code class="study-card__inline-code">$c$ \\(d\\)</code>');
  expect(html).toContain('$5 到 $10，另有 ');
  expect(html).toContain('y</annotation>');
  expect(html).toContain(' 和 x^2');
});

it('损坏、未闭合或转义的标记保留原文，HTML 和未受信任的链接不生效', () => {
  const bad = String.raw`\(\badcommand{x}\) 和 \$5 与 \$8，\\(原样\\)，\[未闭合`;
  expect(inline(bad)).toBe(`<div>${bad}</div>`);
  const html = inline(String.raw`<img src=x> \(\frac{<script>}\) $\href{javascript:alert(1)}{x}$ \(z\)`);
  expect(html).toContain('&lt;img src=x&gt;');
  expect(html).toContain('&lt;script&gt;');
  expect(html).not.toMatch(/<(?:img|script|a)\b|katex-error/);
  expect(html).toContain('z</annotation>');
});

browserTest('小测提示、提交、揭晓与今日复习按同一题面排版，不提前泄露答案', `
  import {createRoot} from 'react-dom/client';
  import {QuizCard, RevealCard} from './components/StudyBlocks';
  import {ReviewSessionModal} from './components/ReviewSessionModal';
  import {api} from './lib/api';
  const quiz = ${JSON.stringify(quiz)};
  const reveal = {title: quiz.question, prompt: quiz.explanation, answer: '推导\\n$$\\n\\\\frac{1}{2}\\n$$'};
  api.saveQuizAttempt = async (_, input) => {
    window.attempt = input;
    return {attempt: {id:'a'}};
  };
  api.getDueReviews = async () => {
    const {questionText, options, selectedIndex, correctIndex, explanation} = window.attempt;
    const prompt = {question:questionText, options, correctIndex, explanation, answer:options[correctIndex]};
    return {
      cards:[{id:'q', cardType:'quiz', concept:prompt.answer, misconception:options[selectedIndex], prompt}],
      totalCards:1, deferredCount:0, completedToday:0, dailyCap:10
    };
  };
  const root = createRoot(document.getElementById('root'));
  window.review = () => root.render(<ReviewSessionModal open onClose={()=>{}} />);
  root.render(<>
    <QuizCard rawJson={${JSON.stringify(rawJson)}} quizContext={{bookId:'b',chapterId:'c',nodeId:'n'}} />
    <RevealCard rawText={JSON.stringify(reveal)} />
  </>);
`, async page => {
  await page.getByRole('button', { name: '提示' }).click();
  await page.locator('.study-quiz__hint strong .katex').waitFor();
  await page.locator('.study-quiz__option').last().click();
  await page.locator('.study-quiz__explain .katex-display .mfrac').waitFor();
  expect(await page.evaluate('window.attempt')).toMatchObject({
    questionText: quiz.question, options: quiz.options, selectedIndex: 1, correctIndex: 0,
    explanation: quiz.explanation, questionHash: hashQuizQuestion(quiz.question, quiz.options),
  });
  await page.locator('.study-reveal__title .katex').waitFor();
  await page.locator('.study-reveal__prompt .katex-display .mfrac').waitFor();
  await page.getByRole('button', { name: '点击揭晓答案' }).click();
  await page.locator('.study-reveal__answer .katex-display .mfrac').waitFor();
  await page.evaluate('review()');
  await page.locator('.review-card__question .katex').waitFor();
  expect(await page.locator('.review-card .katex').count()).toBe(3);
  await page.locator('.study-quiz__option').first().click();
  await page.locator('.review-card__explain .katex-display .mfrac').waitFor();
  expect(await page.locator('.review-card__answer .katex').count()).toBe(3);
  expect(await page.locator('.review-card__concept .katex, .review-card__misconception .katex').count()).toBe(2);
});

browserTest('错题是否进复习以实际保存结果为准，备考反馈也要正常显示公式', `
  import {createRoot} from 'react-dom/client';
  import {QuizCard} from './components/StudyBlocks';
  import {api} from './lib/api';
  api.saveQuizAttempt = async () => ({attempt: {id:'short',reviewSkipped:true}});
  createRoot(document.getElementById('root')).render(
    <QuizCard rawJson={${JSON.stringify(rawJson)}} quizContext={{bookId:'b', chapterId:'c', nodeId:'n'}} />);
`, async page => {
  await page.locator('.study-quiz__option').last().click();
  await page.locator('.study-quiz__explain .katex').first().waitFor();
  expect(await page.locator('.study-quiz__explain').innerText()).toContain('正确答案');
  expect(await page.locator('.study-quiz__fsrs-tag').count()).toBe(0);
});

it('早期复习记录被截断的金额或公式不能吞掉后面的完整公式', () => {
  const html = inline('曾误选「$x^2+1」，正确要点为「$y=0$」');
  expect(html).toContain('y=0</annotation>');
  expect(html).not.toContain('正确要点为「</annotation>');
});
