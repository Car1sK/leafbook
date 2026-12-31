import { describe, expect, it } from 'vitest';
import { parseStudyDocument } from '../src/ai/study-document.js';
import { zipFiles } from './pptx-fixture.js';

async function read(chapters: string[], css = '') {
  const book = zipFiles({
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
    'OPS/book.opf': `<package><manifest>
      <item id="css" href="styles/book%20style.css" media-type="text/css"/>
      ${chapters.map((_, i) => `<item id="c${i}" href="text/${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}
      </manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`,
    'OPS/styles/book style.css': css,
    ...Object.fromEntries(chapters.map((html, i) => [`OPS/text/${i}.xhtml`, html])),
  });
  const { content } = await parseStudyDocument('epub', book, '练习');
  return content.split('\n').map(line => line.split('〔')[0]);
}

describe('EPUB 可见性与题号', () => {
  it('内嵌样式按完整类名、标签、组合和父级匹配，隐藏整段及行内文字', async () => {
    expect(await read([`<style>
      .answer { display:none } /* 批注 */ p.note.private, #hint, aside { visibility: hidden !important }
      .exercise > span.key { DISPLAY: none; }
    </style>
    <section class="exercise"><p>题目<span class="extra answer">答案</span></p><span class="key">批注</span></section>
    <div id="hint"><p>提示</p></div><aside>页注</aside><p class="private note">私注</p>
    <p class="note">注解</p><span class="key">要点</span><p class="answerable">可答</p>`]))
      .toEqual(['题目', '注解', '要点', '可答']);
  });

  it('按章引用书内同一份样式，忽略远程和缺失链接，不将规则扩散到未引用章节', async () => {
    const link = '<link rel="stylesheet" href="../styles/book%20style.css?v=1#top"/>';
    expect(await read([
      link + '<p>一</p><p class="key">答案一</p>',
      link + '<link rel="stylesheet" href="https://example.invalid/a.css"/><p>二<span class="key">答案二</span></p>',
      '<link rel="stylesheet" href="missing.css"/><p class="key">三</p>',
    ], '@charset "UTF-8"; .key { visibility: /* 注释 */ hidden }')).toEqual(['一', '二', '三']);
  });

  it('处理样式覆盖，公式内的隐藏答案不进入正文', async () => {
    expect(await read([`<style><![CDATA[
      .answer, .答案 { display: none } .answer.open { display: block }
      #private { visibility: hidden !important }
    ]]></style>
    <p class="answer open">题一</p><p class="answer" style="display:block">题二</p>
    <p id="private" style="visibility:visible">批注</p>
    <p>式子<math><mi>x</mi><mtext class="答案">答案</mtext></math></p>`]))
      .toEqual(['题一', '题二', '式子x']);
  });

  it('不显示的列表项不占编号，保留布局的隐藏项占编号，空段不消耗标记', async () => {
    expect(await read([`<style>.skip{display:none}.blank{visibility:hidden}</style>
      <ol start="0"><li class="skip">略</li><li><p></p><p>零</p></li>
      <li class="blank">隐藏</li><li>二</li><li></li></ol><p>结语</p>`]))
      .toEqual(['0. 零', '2. 二', '结语']);
  });

  it('保留起始和跳转题号，只在首段加一次编号，嵌套列表独立计数', async () => {
    expect(await read([`<ol start="11"><li>求积</li><li value="23"> <p>求和</p><p>补充</p>
      <ol><li><p>分题</p></li></ol></li><li>求差</li></ol>
      <ul><li><p>提示</p></li></ul><p>结束</p>`]))
      .toEqual(['11. 求积', '23. 求和', '补充', '1. 分题', '24. 求差', '- 提示', '结束']);
  });
});
