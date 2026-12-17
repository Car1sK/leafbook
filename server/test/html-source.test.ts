import { Worker } from 'node:worker_threads';
import { afterEach, expect, it, vi } from 'vitest';
import { buildGroundedSourceContext, extractTextFromHtml, fetchWebSource } from '../src/ai/source-context.js';
import { parseDocument } from '../src/ai/document-parser.js';
import { extractPdfTextWithMeta } from '../src/ai/pdf-parser.js';
import { extractPptxTextWithMeta } from '../src/ai/pptx-parser.js';
import { smallPdf } from './pdf-fixture.js';
import { pptxFixtureFiles, zipFiles } from './pptx-fixture.js';

vi.mock('node:dns/promises', () => ({ lookup: async () => [{ address: '93.184.216.34', family: 4 }] }));
const url = 'https://course.example.org/notes';
const lesson = '<title>讲义</title><main><h1>第一课</h1><p>从实际例子开始学习如何读懂一段简短的代码。</p></main>';
const html = (body = lesson) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const job = (body = lesson) => ({ format: 'html' as const, bytes: new TextEncoder().encode(body).buffer });
const pdf = () => smallPdf('BT /F1 12 Tf 40 600 Td (Course notes for the first lesson.) Tj ET');

function afterDispatch(action: () => void) {
  const post = Worker.prototype.postMessage;
  vi.spyOn(Worker.prototype, 'postMessage').mockImplementationOnce(function (this: Worker, message, transfers) {
    post.call(this, message, transfers);
    action();
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('按网页语法处理标题、脚本、嵌套导航和未写闭合标签的段落，实体只解码一次', () => {
  const parsed = extractTextFromHtml(`
    <!-- <title>注释</title> -->
    <title>  角度&nbsp;与 &alpha; &#x1F4D6; </title>
    <script>const example = '<main>脚本</main>'</script>
    <nav>导航<nav>子菜单</nav>更多菜单</nav>
    <main data-name="a > b"><h2>角度<em>换算</em></h2>
      <p>比较 2 &lt; 3 和 4 &gt; 1。<p>原文 &amp;lt; 与 &copy;。
      <ul><li>取值<li>代入 <code>a &lt; b</code></ul>
      <table><tr><th>变量<th>示例<tr><td>角度<td>30&deg;<tr><td>绝对值<td>|x|</table>
      <p>最后一段<!-- 未写完的注释`);
  expect(parsed.title).toBe('角度 与 α 📖');
  expect(parsed.content).toMatch(/^## 角度换算\n/);
  expect(parsed.content).toContain('比较 2 < 3 和 4 > 1。\n\n原文 &lt; 与 ©。');
  expect(parsed.content).toContain('- 取值\n- 代入 `a < b`');
  expect(parsed.content).toContain('| 变量 | 示例 |\n| --- | --- |\n| 角度 | 30° |\n| 绝对值 | \\|x\\| |');
  expect(parsed.content).toMatch(/最后一段$/);
  expect(parsed.content).not.toMatch(/导航|菜单|脚本|注释|a > b/);
});

it('网页讲义的上下标、分数与开方保留运算结构，公式不会变成相邻的数字', async () => {
  const notes = [
    '<p>10<sup>3</sup> = 1000，H<sub>2</sub>O，2<sup><b>10</b></sup> 不等于 210。</p>',
    '<p>半数 <math><mfrac><mn>1</mn><mn>2</mn></mfrac></math>，',
    '<math><msubsup><mi>x</mi><mi>i</mi><mn>2</mn></msubsup><mo>=</mo><msqrt><mi>y</mi></msqrt></math></p>',
    '<p>复合底数 <math><msup><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow><mn>2</mn></msup></math></p>',
    '<p>上下排列 <math><mfrac linethickness="0"><mi>n</mi><mi>k</mi></mfrac></math></p>',
    '<p>矩阵 <math><mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>2</mn></mtd></mtr></mtable></math></p>',
  ].join('');
  vi.stubGlobal('fetch', async () => html(notes));
  const { content } = await fetchWebSource(url);
  expect(content).toContain('10^{3} = 1000，H_{2}O，2^{10} 不等于 210');
  expect(content).toContain('半数 \\frac{1}{2}，x_{i}^{2}=\\sqrt{y}');
  expect(content).toContain('复合底数 (x+1)^{2}');
  expect(content).toContain('上下排列 [公式请核对原页]');
  expect(content).toContain('矩阵 [公式请核对原页]');
  expect(content).not.toMatch(/103 =|半数 12|矩阵 12/);
});

it('有公式原文时只提取一次，不把排版层和辅助阅读层拼进正文', () => {
  const { content } = extractTextFromHtml(
    '<p><span class="katex"><span class="katex-mathml"><math><semantics>' +
      '<mfrac><mn>1</mn><mn>2</mn></mfrac><annotation encoding="application/x-tex">\\dfrac{1}{2}</annotation>' +
      '</semantics></math></span><span class="katex-html" aria-hidden="true">12</span></span></p>' +
      '<p><math alttext="a_i"><msub><mi>a</mi><mi>i</mi></msub></math></p>' +
      '<p>示例 <code>&lt;sup&gt;3&lt;/sup&gt;</code></p>',
  );
  expect(content).toBe('\\dfrac{1}{2}\n\na_i\n\n示例 `<sup>3</sup>`');
});

it('保留带高亮标记的代码语言、缩进、空行、行末空格和文字里的标签', () => {
  const code = '    if a < b:\n\tprint("a  b")  \n\n\n    return "&lt;tag>"';
  const { content } = extractTextFromHtml(
    '<pre><code class="hljs language-python">    <span>if</span> a &lt; b:\r\n' +
      '\tprint("a  b")  \n\n\n    return "&amp;lt;tag&gt;"</code></pre>' +
      '<pre class="language-js"><code>  const t = "&lt;span&gt;";</code></pre>',
  );
  expect(content).toBe('```python\n' + code + '\n```\n\n```js\n  const t = "<span>";\n```');
});

it('长讲义保留外层主文和末段，不按脚本或侧栏的体积选择正文', () => {
  const paragraphs = Array.from(
    { length: 400 },
    (_, i) => '<p>第' + i + '段，带有 <strong>强调</strong> 的正文。</p>',
  );
  const { content } = extractTextFromHtml(
    '<main><aside>' +
      '其他课程'.repeat(6000) +
      '</aside>推广</main>' +
      '<main><article>本课简介</article><section>' +
      paragraphs.join('') +
      '</section><p>课后习题</main>站点信息',
  );
  expect(content).toMatch(/^本课简介/);
  expect(content).toContain('第399段，带有 强调 的正文。');
  expect(content).toMatch(/课后习题$/);
  expect(content).not.toMatch(/推广|其他课程|站点信息/);
});

it('纯文本讲义保留原有的标记、实体和缩进，不套用网页规则', async () => {
  const content = '# HTML 讲义\n\n    <title>这里是原始代码 &amp; 示例</title>';
  vi.stubGlobal('fetch', async () => new Response(content, { headers: { 'Content-Type': 'text/markdown' } }));
  await expect(fetchWebSource(url, '原文')).resolves.toMatchObject({ title: '原文', content });
});

it('远程网页交给后台处理，保留原网址、资料编号和正文的行号引用', async () => {
  vi.stubGlobal('fetch', async () => html());
  const posted = vi.spyOn(Worker.prototype, 'postMessage');
  const page = await fetchWebSource(url);
  expect(posted.mock.calls[0]?.[0]).toMatchObject({ format: 'html' });
  expect(posted.mock.calls[0]?.[0].bytes.byteLength).toBe(0);
  expect(page).toMatchObject({ title: '讲义', origin: url, meta: { docFormat: 'web' } });
  const grounded = buildGroundedSourceContext({
    queryText: '读懂代码',
    sources: [
      { title: '前一份', content: '教材' },
      { ...page, kind: 'url', id: 'web' },
    ],
  });
  expect(grounded.citations[1]).toMatchObject({
    sourceId: 'web',
    sourceIndex: 2,
    sourceOrigin: url,
    lineStart: 1,
    lineEnd: page.content.split('\n').length,
  });
});

it('网页结构过深时给出可操作提示，下一份仍能导入', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(html('<div>'.repeat(300) + lesson))
      .mockResolvedValueOnce(html()),
  );
  await expect(fetchWebSource(url)).rejects.toThrow(/网页.*复杂.*粘贴/);
  await expect(fetchWebSource(url, '自定标题')).resolves.toMatchObject({ title: '自定标题' });
});

it('网页超过下载上限即取消读取，不送往解析队列', async () => {
  const cancel = vi.fn();
  const chunk = new Uint8Array(1024 * 1024);
  const stream = new ReadableStream({
    pull(c) {
      c.enqueue(chunk);
    },
    cancel,
  });
  vi.stubGlobal(
    'fetch',
    async () => new Response(stream, { headers: { 'Content-Type': 'application/xhtml+xml' } }),
  );
  const posted = vi.spyOn(Worker.prototype, 'postMessage');
  await expect(fetchWebSource(url)).rejects.toThrow(/8MB/);
  expect(cancel).toHaveBeenCalledOnce();
  expect(posted).not.toHaveBeenCalled();
});

it('下载超时单独提示，下载已结束后计时到期仍能识别真正的解析错误', async () => {
  const slow = new AbortController();
  const transfer = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(slow.signal).mockReturnValueOnce(transfer.signal);
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockImplementationOnce(async () => {
        slow.abort();
        throw new Error('中断下载');
      })
      .mockResolvedValueOnce(html('<p>只有几个字')),
  );
  await expect(fetchWebSource(url)).rejects.toThrow(/抓取网页超时.*15 秒/);
  afterDispatch(() => transfer.abort());
  await expect(fetchWebSource(url)).rejects.toThrow(/有效正文/);
  expect(transfer.signal.aborted).toBe(true);
});

it.each(['html', 'pdf'])('网页入口在 %s 解析开始后仍可取消，再次抓取不受影响', async format => {
  const controller = new AbortController();
  vi.stubGlobal('fetch', async () =>
    format === 'html' ? html() : new Response(pdf(), { headers: { 'Content-Type': 'application/pdf' } }),
  );
  afterDispatch(() => controller.abort());
  await expect(fetchWebSource(url, undefined, controller.signal)).rejects.toThrow(/取消/);
  const page = await fetchWebSource(url);
  expect(page.content).toContain(format === 'html' ? '读懂' : 'Course notes');
  expect(page.meta?.docFormat).toBe(format === 'html' ? 'web' : 'pdf');
});

it('排队时取消只移除该页，解析中取消后不会收到上一页的结果', async () => {
  const posted = vi.spyOn(Worker.prototype, 'postMessage');
  const running = new AbortController(),
    queued = new AbortController();
  const first = parseDocument(job(), running.signal);
  const second = parseDocument(job(), queued.signal);
  const third = parseDocument(job('<title>最后一份</title><p>不同的课程正文'));
  await Promise.resolve();
  queued.abort();
  await expect(second).rejects.toThrow(/取消/);
  expect(posted).toHaveBeenCalledTimes(1);
  running.abort();
  await expect(first).rejects.toThrow(/取消/);
  await expect(third).resolves.toEqual({ title: '最后一份', content: '不同的课程正文' });
  expect(posted).toHaveBeenCalledTimes(2);
});

it('排队时间单独计算，过期的网页不会继续送入后台', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const posted = vi.spyOn(Worker.prototype, 'postMessage');
  const pages = Promise.allSettled([parseDocument(job()), parseDocument(job()), parseDocument(job())]);
  vi.advanceTimersByTime(10_000);
  vi.useRealTimers();
  const results = await pages;
  expect(results.map(r => r.status === 'rejected' && r.reason.message)).toEqual([
    expect.stringMatching(/解析网页.*5 秒/),
    expect.stringMatching(/解析网页.*5 秒/),
    expect.stringMatching(/等待解析.*10 秒/),
  ]);
  expect(posted).toHaveBeenCalledTimes(2);
});

it('网页与上传文档独立排队，网页超时不会终止 PDF 或课件，后续网页仍正常', async () => {
  const posted = vi.spyOn(Worker.prototype, 'postMessage');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const original = pdf();
  const book = extractPdfTextWithMeta(original);
  const slides = extractPptxTextWithMeta(zipFiles(pptxFixtureFiles()));
  const slowPage = parseDocument(job());
  const next = parseDocument(job('<p>后续讲义'));
  await Promise.resolve();
  expect(posted.mock.calls.map(([message]) => message.format)).toEqual(['pdf', 'html']);
  vi.advanceTimersByTime(5_000);
  vi.useRealTimers();
  await expect(slowPage).rejects.toThrow(/解析网页.*5 秒/);
  expect((await next).content).toBe('后续讲义');
  expect((await book).pageCount).toBe(1);
  expect(original.equals(pdf())).toBe(true);
  expect((await slides).slideCount).toBe(2);
});
