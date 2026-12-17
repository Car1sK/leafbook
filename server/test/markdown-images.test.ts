import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MarkdownArticle } from '../../web/src/components/MarkdownArticle.js';
import { browserTest } from './browser-fixture.js';

const reader = `
  import {createRoot} from 'react-dom/client';
  import {MarkdownArticle} from './components/MarkdownArticle';
  import './styles/themes.css';
  import './styles/app.css';
  const root = createRoot(document.getElementById('root'));
  window.draw = markdown => root.render(
    <MarkdownArticle markdown={markdown} childNodes={[]} />);
`;

async function offlineRenderer(page: any, fixtureSvg?: string) {
  page.setDefaultTimeout(9000);
  const requests: string[] = [];
  // The sandbox is not same-origin. It must render even if all of its own resource requests are denied.
  await page.route('**/*', (route: any) => {
    requests.push(route.request().url());
    return route.abort();
  });
  const script = fixtureSvg
    ? `window.mermaid = { mermaidAPI: {defaultConfig: {}}, initialize() {}, render: () => ({svg: ${JSON.stringify(fixtureSvg)}}) };`
    : readFileSync(createRequire(import.meta.url).resolve('mermaid/dist/mermaid.min.js'), 'utf8');
  await page.evaluate((source: string) => { (window as any).rendererLibrary = source; }, script);
  await page.addScriptTag({ type: 'importmap', content: JSON.stringify({
    imports: { 'mermaid/dist/mermaid.min.js?raw': 'data:text/javascript,export default window.rendererLibrary' },
  }) });
  return requests;
}

async function readDiagram(page: any, index = 0) {
  const image = page.locator('.study-diagram__canvas img').nth(index);
  await image.waitFor();
  return image.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const svg = new DOMParser().parseFromString(decodeURIComponent(img.src.split(',')[1]!), 'image/svg+xml');
    const marker = svg.querySelector('.flowchart-link')?.getAttribute('marker-end')?.match(/#([^"')]+)/)?.[1];
    return {
      text: svg.documentElement.textContent,
      links: svg.querySelectorAll('a, image, img, script').length,
      edges: svg.querySelectorAll('.flowchart-link').length,
      arrow: !!marker && svg.getElementById(marker)?.localName === 'marker',
      nodes: svg.querySelectorAll('.nodes > [transform]').length,
      fraction: !!svg.querySelector('math mfrac'),
      rule: svg.querySelector('math mspace')?.getAttribute('width'),
      width: img.naturalWidth,
    };
  });
}

// 从同一张静态图片中只去掉指定的标签，比较实际绘制出的像素。没有排版的文本节点不会产生差异。
async function labelPixels(page: any, label: string, index = 0) {
  return page.locator('.study-diagram__canvas img').nth(index).evaluate(async (img: HTMLImageElement, label: string) => {
    const empty = new Image();
    empty.src = img.src.replace(encodeURIComponent(label), '');
    await empty.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = getComputedStyle(img.closest('figure')!).backgroundColor;
    function pixels(image: HTMLImageElement) {
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    }
    const before = pixels(img);
    const after = pixels(empty);
    return before.filter((value, i) => i % 4 === 0 && Math.abs(value - after[i]!) > 64).length;
  }, label);
}

browserTest('图解绘制不请求节点图片、图片标签和背景图，保留图中文字及连线', reader, async page => {
  const requests = await offlineRenderer(page);
  const diagram = [
    '```mermaid', 'flowchart LR',
    'A@{ img: "https://images.example.org/a.svg", label: "半径" } --> B[面积]',
    "B --> C[\"<img src='https://images.example.org/c.svg' alt='图示'>\"]",
    "C --> D[\"<span style='background-image:url(https://images.example.org/d.svg)'>说明</span>\"]",
    '```',
  ].join('\n');
  await page.evaluate((md: string) => (window as any).draw(md), diagram);
  const graph = await readDiagram(page);
  expect(requests).toEqual([]);
  for (const text of ['半径', '面积', '图示', '说明']) expect(graph.text).toContain(text);
  expect(graph.edges).toBe(3);
  expect(graph.links).toBe(0);

  // 模拟布局库根据解析后的属性和样式测量图片，不依赖 Mermaid 的输入拼写。
  const frame = page.frames().find((entry: any) => entry.url() === 'about:srcdoc');
  expect(await page.locator('iframe').evaluate((el: HTMLIFrameElement) => el.contentDocument)).toBeNull();
  const blocked = await frame.evaluate(async () => {
    const violations: string[] = [];
    document.addEventListener('securitypolicyviolation', event => violations.push(event.effectiveDirective));
    const image = new Image();
    image.src = 'http://127.0.0.1/fixture-image';
    document.body.style.backgroundImage = 'url(http://127.0.0.1/fixture-background)';
    await image.decode().catch(() => {});
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    return violations;
  });
  expect(blocked.filter((name: string) => name === 'img-src')).toHaveLength(2);
  expect(requests).toEqual([]);
});

browserTest('图内配置、样式和链接与阅读页隔离，三主题保留普通流程、ELK、时序和源码回退', reader, async page => {
  const requests = await offlineRenderer(page);
  const diagram = [
    '```mermaid', '---', 'config:', '  theme: forest', '---',
    'flowchart LR', "A[\"<a href='guide'>整理笔记</a>\"] --> B[回顾]", 'click B "https://diagram.invalid/read"',
    'style A stroke-width:2px', '```', '',
    '```mmd', '%%{init: {"theme":"dark"}}%%', 'flowchart-elk LR', 'C[步骤一] --> D[步骤二]', '```', '',
    '```mermaid', 'sequenceDiagram', '甲->>乙: 请讲解', '乙-->>甲: 已完成', '```', '',
    '```mermaid', 'stateDiagram-v2', '[*] --> Reading', 'Reading --> Done: 读完', '```', '',
    '```mermaid', '未完成的图', '```',
  ].join('\n');
  await page.evaluate((md: string) => (window as any).draw(md), diagram);
  for (const [theme, color] of [['folio', '#22201c'], ['obsidian', '#e2e6f2'], ['swiss', '#161922']]) {
    await page.evaluate((value: string) => { document.documentElement.dataset.theme = value; }, theme);
    await page.waitForFunction((color: string) => {
      const images = Array.from(document.querySelectorAll<HTMLImageElement>('.study-diagram__canvas img'));
      const style = document.createElement('span').style;
      style.color = color;
      return images.length === 4 && images.every(img => {
        const svg = decodeURIComponent(img.src).toLowerCase();
        return svg.includes(color) || svg.includes(style.color);
      });
    }, color);
    const flow = await readDiagram(page);
    expect(flow.links).toBe(0);
    expect(flow.edges).toBe(1);
    expect(flow.arrow).toBe(true);
    expect(flow.nodes).toBe(2);
    expect(flow.width).toBeGreaterThan(50);
    expect(await labelPixels(page, '整理笔记')).toBeGreaterThan(30);
    expect(await labelPixels(page, '回顾')).toBeGreaterThan(30);
    expect((await readDiagram(page, 1)).text).toContain('步骤二');
    expect((await readDiagram(page, 2)).text).toContain('已完成');
    expect((await readDiagram(page, 3)).text).toContain('读完');
    expect(await page.locator('.study-diagram__canvas :is(style,svg,a)').count()).toBe(0);
  }
  await page.getByText('未完成的图').waitFor();
  const first = page.locator('figure').first();
  await first.getByText('源码').click();
  expect(await first.locator('code').innerText()).toContain('flowchart LR');
  await first.getByText('看图').click();
  expect((await readDiagram(page)).edges).toBe(1);
  expect(requests).toEqual([]);
});

browserTest('导出只保留图内引用，样式表和行内样式保留同一规则中的颜色和布局', reader, async page => {
  // 只模拟布局库产物，避免依赖特定图形语法。所有资源名都是离线测试占位符。
  const requests = await offlineRenderer(page, `
    <svg viewBox="0 0 160 40" style="background: url(paper.png) white">
      <style>
        @import "palette.css";
        .box { position: FIXED !important; background: url(grid.png) center teal; fill: url(#ink); }
        .legend { background: var(--tone, white) url(texture.png); padding: 2px; }
        .paper { --pattern: image-set('paper.jpg' 1x); background-image: var(--pattern); --ink: navy; color: var(--ink); }
      </style>
      <defs><linearGradient id="ink"><stop stop-color="navy"/></linearGradient></defs>
      <rect class="box" width="160" height="40" stroke="url(colors.svg#border)"/>
      <foreignObject width="160" height="40">
        <span class="paper" style="--art: image-set('banner.jpg' 2x); background: var(--art)">示意</span>
        <div class="legend" background="sheet.png" style="position: sticky; color: white; background-image: image-set('tile.png' 1x)">图例</div>
      </foreignObject>
      <use href="#ink"/><use href="symbols.svg#star"/>
    </svg>`);
  await page.evaluate(() => (window as any).draw('```mermaid\nflowchart LR\nA-->B\n```'));
  const image = page.locator('.study-diagram__canvas img');
  const svg = await image.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    return decodeURIComponent(img.src.split(',')[1]!);
  });
  expect(svg).not.toMatch(/\bbackground=|@import|fixed|sticky|\.png|\.jpg|\.css|\.svg/i);
  expect(svg).toMatch(/--ink:\s*navy/);
  expect(svg).toContain('href="#ink"');
  expect(svg).toMatch(/fill:\s*url\(["']?#ink/);
  expect(svg).toMatch(/background[^;}]*?(teal|rgb\(0, 128, 128\))/);
  expect(svg).toMatch(/color:\s*(white|rgb\(255, 255, 255\))/);
  expect(svg).toContain('padding: 2px');
  expect(svg).toContain('图例');
  expect(requests).toEqual([]);
});

async function openStandaloneSvg(page: any, dataUrl: string, svgText: string, clickSelectors: string[] = []) {
  const browser = page.context().browser()!;
  // 1) 以独立 HTTP image/svg+xml 文档打开（具备同源语义，最容易触发外链、字体、filter/marker/use 与导航）。
  const httpPage = await browser.newPage({ offline: false });
  const httpRequests: string[] = [];
  const httpErrors: Error[] = [];
  httpPage.on('pageerror', (err: Error) => httpErrors.push(err));
  try {
    const docUrl = 'http://standalone.invalid/diagram.svg';
    await httpPage.route('**/*', (route: any) => {
      const url = route.request().url();
      httpRequests.push(url);
      if (url === docUrl) {
        return route.fulfill({ contentType: 'image/svg+xml; charset=utf-8', body: svgText });
      }
      return route.abort();
    });
    await httpPage.goto(docUrl, { waitUntil: 'load' });
    await httpPage.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    for (const selector of clickSelectors) {
      const loc = httpPage.locator(selector);
      if (await loc.count()) await loc.first().click({ force: true });
    }
    await httpPage.locator('svg').first().click({ force: true });
    await httpPage.waitForTimeout(150);
    const httpState = await httpPage.evaluate(() => {
      const root = document.documentElement;
      const box = root.getBoundingClientRect();
      return {
        pwn: (window as any).__pwn ?? 0,
        url: location.href,
        rootTag: root.localName,
        rootNs: root.namespaceURI,
        hasParserError: !!document.querySelector('parsererror'),
        text: root.textContent || '',
        width: box.width,
        height: box.height,
        fraction: !!document.querySelector('math mfrac'),
        arrow: (() => {
          const marker = document.querySelector('.flowchart-link')?.getAttribute('marker-end')?.match(/#([^"')]+)/)?.[1];
          return !!marker && document.getElementById(marker)?.localName === 'marker';
        })(),
        links: document.querySelectorAll('a, script, iframe, object, embed, feImage, animate, animateMotion, animateTransform, set, discard, mpath, form, meta, base, link').length,
      };
    });
    expect(httpErrors).toEqual([]);
    expect(httpState.pwn).toBe(0);
    expect(httpState.url).toBe(docUrl);
    expect(httpState.hasParserError).toBe(false);
    expect(httpState.rootTag).toBe('svg');
    expect(httpState.rootNs).toBe('http://www.w3.org/2000/svg');
    expect(httpState.links).toBe(0);
    expect(httpRequests).toEqual([docUrl]);

    // 2) 直接以 data:image/svg+xml URL 作为独立文档导航（模拟右键新标签页打开图片）。
    const dataPage = await browser.newPage({ offline: false });
    const dataRequests: string[] = [];
    const dataErrors: Error[] = [];
    dataPage.on('pageerror', (err: Error) => dataErrors.push(err));
    try {
      await dataPage.route('**/*', (route: any) => {
        dataRequests.push(route.request().url());
        return route.abort();
      });
      await dataPage.goto(dataUrl, { waitUntil: 'load' });
      await dataPage.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      for (const selector of clickSelectors) {
        const loc = dataPage.locator(selector);
        if (await loc.count()) await loc.first().click({ force: true });
      }
      await dataPage.locator('svg').first().click({ force: true });
      await dataPage.waitForTimeout(100);
      const dataState = await dataPage.evaluate(() => {
        const root = document.documentElement;
        return {
          pwn: (window as any).__pwn ?? 0,
          href: location.href,
          rootTag: root.localName,
          rootNs: root.namespaceURI,
          hasParserError: !!document.querySelector('parsererror'),
          links: document.querySelectorAll('a, script, iframe, object, embed, feImage, animate, animateMotion, animateTransform, set, discard, mpath, form, meta, base, link').length,
        };
      });
      expect(dataErrors).toEqual([]);
      expect(dataState.pwn).toBe(0);
      expect(dataState.hasParserError).toBe(false);
      expect(dataState.rootTag).toBe('svg');
      expect(dataState.rootNs).toBe('http://www.w3.org/2000/svg');
      expect(dataState.links).toBe(0);
      expect(dataState.href).toBe(dataUrl);
      expect(dataRequests).toEqual([]);
    } finally {
      await dataPage.close();
    }

    // 3) 以 blob: URL 独立打开（模拟保存/导出后的独立文档预览）。
    const blobPage = await browser.newPage({ offline: false });
    const blobRequests: string[] = [];
    const blobErrors: Error[] = [];
    blobPage.on('pageerror', (err: Error) => blobErrors.push(err));
    try {
      const hostUrl = 'http://standalone.invalid/host.html';
      await blobPage.route('**/*', (route: any) => {
        const url = route.request().url();
        blobRequests.push(url);
        if (url === hostUrl) {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><body></body>' });
        }
        return route.abort();
      });
      await blobPage.goto(hostUrl, { waitUntil: 'load' });
      const blobUrl = await blobPage.evaluate((xml: string) =>
        URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' })), svgText);
      await blobPage.goto(blobUrl, { waitUntil: 'load' });
      await blobPage.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      for (const selector of clickSelectors) {
        const loc = blobPage.locator(selector);
        if (await loc.count()) await loc.first().click({ force: true });
      }
      await blobPage.locator('svg').first().click({ force: true });
      await blobPage.waitForTimeout(100);
      const blobState = await blobPage.evaluate(() => {
        const root = document.documentElement;
        return {
          pwn: (window as any).__pwn ?? 0,
          href: location.href,
          rootTag: root.localName,
          rootNs: root.namespaceURI,
          hasParserError: !!document.querySelector('parsererror'),
          links: document.querySelectorAll('a, script, iframe, object, embed, feImage, animate, animateMotion, animateTransform, set, discard, mpath, form, meta, base, link').length,
        };
      });
      expect(blobErrors).toEqual([]);
      expect(blobState.pwn).toBe(0);
      expect(blobState.hasParserError).toBe(false);
      expect(blobState.rootTag).toBe('svg');
      expect(blobState.rootNs).toBe('http://www.w3.org/2000/svg');
      expect(blobState.links).toBe(0);
      expect(blobState.href).toBe(blobUrl);
      expect(blobRequests).toEqual([hostUrl]);
    } finally {
      await blobPage.close();
    }

    return httpState;
  } finally {
    await httpPage.close();
  }
}

browserTest('独立打开 SVG 文档时零脚本执行、零外链请求、无点击导航，保留合法图内引用与公式', reader, async page => {
  const maliciousXml = `<?xml-stylesheet type="text/xsl" href="https://leak.invalid/x.xsl"?>
    <!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
    <svg xmlns="http://www.w3.org/2000/svg"
         xmlns:xlink="http://www.w3.org/1999/xlink"
         xmlns:svg="http://www.w3.org/2000/svg"
         xmlns:x="http://www.w3.org/1999/xlink"
         xmlns:xh="http://www.w3.org/1999/xhtml"
         xmlns:ev="http://www.w3.org/2001/xml-events"
         xml:base="https://leak.invalid/base/"
         onload="window.__pwn=(window.__pwn||0)+1"
         onclick="window.__pwn=(window.__pwn||0)+10"
         viewBox="0 0 260 140">
      <title><script>window.__pwn=1</script>安全标题</title>
      <script>window.__pwn=(window.__pwn||0)+100</script>
      <svg:script>window.__pwn=(window.__pwn||0)+200</svg:script>
      <xh:script>window.__pwn=(window.__pwn||0)+400</xh:script>
      <handler>window.__pwn=1</handler>
      <ev:listener event="load" handler="#h"/>
      <defs>
        <linearGradient id="okGrad"><stop stop-color="#1d5f63"/></linearGradient>
        <marker id="okArrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6">
          <path d="M0,0 L10,5 L0,10 Z"/>
        </marker>
        <filter id="evilFilter">
          <feImage href="https://leak.invalid/feimage.png"/>
          <feImage xlink:href="https://leak.invalid/feimage-xlink.png"/>
          <feGaussianBlur stdDeviation="1"/>
        </filter>
        <path id="okPath" d="M10 10 L80 10"/>
      </defs>
      <style>
        @import url("https://leak.invalid/import.css");
        @font-face { font-family: "leak"; src: url("https://leak.invalid/font.woff2"); }
        @property --leak-prop { syntax: "*"; inherits: true; initial-value: url("https://leak.invalid/property.png"); }
        @keyframes spin { from { background-image: url("https://leak.invalid/kf.png"); } to { opacity: 1; } }
        @media all { .m { background: var(--tone, white) image-set("https://leak.invalid/media-imgset.png" 1x); color: #1d5f63; } }
        @supports (display: block) { .s { filter: url("https://leak.invalid/supports-filter.svg#f"); background-image: src("https://leak.invalid/src-func.png"); border-color: #333; } }
        .nest { color: #222; &amp; .inner { background: var(--x) \\75 rl("https://leak.invalid/escaped.png"); } &amp; .keep { opacity: 0.9; } }
        .prop-use { background-image: var(--leak-prop); cursor: url("https://leak.invalid/c.cur"), pointer; animation: spin 1s infinite; }
        .data-bg { background-image: url("data:image/svg+xml,%3Csvg%20onload='window.__pwn=1'/%3E"); }
        .ok { fill: url(#okGrad); }
      </style>
      <path d="M10 20 L100 20"
            marker-start="url(https://leak.invalid/m-start.svg#a)"
            marker-mid="url(https://leak.invalid/m-mid.svg#a)"
            marker-end="url(https://leak.invalid/m-end.svg#a)"
            clip-path="url(https://leak.invalid/clip.svg#c)"
            mask="url(https://leak.invalid/mask.svg#m)"
            filter="url(https://leak.invalid/filter.svg#f)"
            stroke="url(https://leak.invalid/stroke.svg#s)"
            fill="url(data:image/svg+xml,&lt;svg/&gt;)"
            onclick="window.__pwn=1"/>
      <path class="keep-arrow" d="M10 35 L100 35" marker-end="url(#okArrow)" fill="none" stroke="#1d5f63"/>
      <rect class="ok prop-use data-bg" x="10" y="42" width="40" height="16" filter="url(#evilFilter)" onmouseover="window.__pwn=1"/>
      <use href="#okGrad"/>
      <use xlink:href="#okArrow"/>
      <use href="https://leak.invalid/use.svg#u"/>
      <use xlink:href="https://leak.invalid/use-xlink.svg#u"/>
      <use x:href="https://leak.invalid/use-prefix.svg#u"/>
      <use href="data:image/svg+xml,&lt;svg id='u'/&gt;#u"/>
      <use href="vbscript:msgbox(1)"/>
      <image href="https://leak.invalid/svg-image.png" width="10" height="10"/>
      <animate attributeName="href" values="javascript:window.__pwn=1" begin="0s" dur="1s" onbegin="window.__pwn=1"/>
      <animateMotion dur="1s" path="M0,0 L10,10"><mpath href="https://leak.invalid/mpath.svg#p"/></animateMotion>
      <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="1s"/>
      <set attributeName="onclick" to="window.__pwn=1"/>
      <discard begin="0s"/>
      <a id="nav-svg" href="https://leak.invalid/nav-svg" x:href="javascript:window.__pwn=1" onclick="window.__pwn=1">
        <text x="60" y="55">SVG链接文字</text>
      </a>
      <a id="nav-vbs" href="vbscript:msgbox(1)"><text x="150" y="55">脚本协议</text></a>
      <foreignObject x="0" y="65" width="260" height="70" xml:base="https://leak.invalid/fo-base/">
        <div xmlns="http://www.w3.org/1999/xhtml" class="m s" onclick="window.__pwn=1" xlink:href="https://leak.invalid/div-xlink"
             style="background: var(--a) image-set('https://leak.invalid/inline-imgset.png' 1x); color: #222">
          <a id="nav-html" href="data:text/html,&lt;script&gt;window.__pwn=1&lt;/script&gt;" onclick="window.__pwn=1">HTML链接文字</a>
          <base href="https://leak.invalid/html-base/"/>
          <meta http-equiv="refresh" content="0;url=https://leak.invalid/meta-refresh"/>
          <link rel="stylesheet" href="https://leak.invalid/link.css"/>
          <iframe src="https://leak.invalid/frame.html" srcdoc="&lt;script&gt;parent.__pwn=1&lt;/script&gt;"/>
          <object data="https://leak.invalid/obj.svg"/>
          <embed src="https://leak.invalid/embed.svg"/>
          <applet code="Evil.class"/>
          <frameset><frame src="https://leak.invalid/frame2.html"/></frameset>
          <form action="https://leak.invalid/form">
            <input type="image" src="https://leak.invalid/input.png"/>
            <button formaction="javascript:window.__pwn=1">提交</button>
            <textarea>隐藏文本</textarea>
            <select><option>选项</option></select>
          </form>
          <audio src="https://leak.invalid/a.mp3"/>
          <video poster="https://leak.invalid/v.jpg" src="https://leak.invalid/v.mp4">
            <source src="https://leak.invalid/s.mp4"/>
            <track src="https://leak.invalid/t.vtt"/>
          </video>
          <picture>
            <source srcset="https://leak.invalid/p.png"/>
            <img src="https://leak.invalid/img.png" onerror="window.__pwn=1"/>
          </picture>
          <canvas width="10" height="10"/>
          <portal src="https://leak.invalid/portal"/>
          <template><script>window.__pwn=1</script></template>
          <noscript><img src="https://leak.invalid/noscript.png"/></noscript>
          <style>.evil-fo { background: url(https://leak.invalid/fo-style.png); }</style>
          <span class="katex">
            <math xmlns="http://www.w3.org/1998/Math/MathML" href="https://leak.invalid/math-nav" onclick="window.__pwn=1">
              <mrow>
                <mfrac><mn>1</mn><mn>2</mn></mfrac>
                <mtext id="nav-math" href="javascript:window.__pwn=1">公式文字</mtext>
              </mrow>
              <mglyph src="https://leak.invalid/mglyph.png" alt="g"/>
              <maction actiontype="toggle"><mi>x</mi></maction>
              <annotation-xml encoding="text/html"><script>window.__pwn=1</script></annotation-xml>
            </math>
          </span>
        </div>
      </foreignObject>
    </svg>`;
  const requests = await offlineRenderer(page, maliciousXml);
  await page.evaluate(() => (window as any).draw('```mermaid\nflowchart LR\nA-->B\n```'));
  const image = page.locator('.study-diagram__canvas img');
  await image.waitFor();
  const { dataUrl, svgText } = await image.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    return { dataUrl: img.src, svgText: decodeURIComponent(img.src.split(',')[1]!) };
  });
  expect(requests).toEqual([]);
  expect(svgText).not.toMatch(/leak\.invalid|xml-stylesheet|DOCTYPE|<script|\bon[a-z]+\s*=|<feImage|<animate|<discard|<mpath|<handler|<listener|<iframe|<object|<embed|<applet|<frame|<form|<input|<button|<meta|<base|<link|@import|@font-face|@property|@keyframes|xml:base|image-set|\bsrc\(|javascript:|vbscript:|data:text\/html|data:image\/svg|<mglyph|<maction|<annotation-xml|background-position-x:\s*;/i);
  expect(svgText).toContain('marker-end="url(#okArrow)"');
  expect(svgText).toContain('href="#okGrad"');
  expect(svgText).toContain('href="#okArrow"');
  expect(svgText).toMatch(/fill:\s*url\(["']?#okGrad/);
  expect(svgText).toContain('安全标题');

  const standalone = await openStandaloneSvg(page, dataUrl, svgText, ['#nav-svg', '#nav-vbs', '#nav-html', '#nav-math']);
  expect(standalone.text).toContain('SVG链接文字');
  expect(standalone.text).toContain('HTML链接文字');
  expect(standalone.text).toContain('公式文字');
  expect(standalone.fraction).toBe(true);
  expect(standalone.width).toBeGreaterThan(100);
});

browserTest('HTML 与 XML 解析差异绕过（前缀脚本、未闭合标签、注释与模板片段）在独立打开时完全失效', reader, async page => {
  // 缺少根 xmlns 且含未闭合 <br>，刻意触发 template.innerHTML 回退后再经 XML 二次解析清洗。
  const hybridSvg = `<?xml-stylesheet type="text/xsl" href="https://leak.invalid/pi.xsl"?>
    <svg viewBox="0 0 220 90"
         xmlns:svg="http://www.w3.org/2000/svg"
         xmlns:x="http://www.w3.org/1999/xlink"
         onload="window.__pwn=1">
      <!-- broken -- comment -->
      <svg:script>window.__pwn=1</svg:script>
      <use x:href="https://leak.invalid/prefix-use.svg#s"/>
      <a id="prefix-link" x:href="javascript:window.__pwn=1"><text x="10" y="25">绕过链接</text></a>
      <foreignObject x="0" y="30" width="220" height="55">
        <div xlink:href="https://leak.invalid/unbound-xlink" onclick="window.__pwn=1"
             style="--a: white; background: var(--a) no-repeat/**/\\75 rl('https://leak.invalid/hybrid-poc1.png')">
          第一行<br>第二行
          <noscript><script>window.__pwn=1</script></noscript>
          <template><script>window.__pwn=1</script></template>
          <textarea><script>window.__pwn=1</script></textarea>
        </div>
      </foreignObject>
    </svg>`;
  const requests = await offlineRenderer(page, hybridSvg);
  await page.evaluate(() => (window as any).draw('```mermaid\nflowchart LR\nA-->B\n```'));
  const image = page.locator('.study-diagram__canvas img');
  await image.waitFor();
  const { dataUrl, svgText } = await image.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    return { dataUrl: img.src, svgText: decodeURIComponent(img.src.split(',')[1]!) };
  });
  expect(requests).toEqual([]);
  expect(svgText).not.toMatch(/leak\.invalid|svg:script|x:href|xlink:href|onload|onclick|javascript:|<!--|xml-stylesheet|noscript|template|textarea/i);
  const standalone = await openStandaloneSvg(page, dataUrl, svgText, ['#prefix-link']);
  expect(standalone.text).toContain('绕过链接');
  expect(standalone.text).toContain('第一行');
  expect(standalone.text).toContain('第二行');
});

browserTest('CSS 词法绕过（注释粘连、CRLF 转义、双反斜杠续行、字符串内注释与未加引号 URL 注释）在独立打开时零外链请求', reader, async page => {
  // 覆盖 4 类 CSS Syntax 词法绕过与 attr() 加固，同时验证同源 http://standalone.invalid/evil-*.svg#id 对呈现属性的阻断。
  const cssBypassSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 260 120">
    <defs>
      <linearGradient id="safeGrad"><stop stop-color="#1d5f63"/></linearGradient>
    </defs>
    <style><![CDATA[
      [data-a="/*"] { color: #222; }
      .poc1 { --a: white; background: var(--a) no-repeat/**/\\75 rl("https://leak.invalid/poc1.png"); color: #1d5f63; }
      .poc1b { --a: white; background: var(--a) no-repeat/**/\\69 mage-set("https://leak.invalid/poc1b.png" 1x); }
      .poc1c { --a: 1; border-image: var(--a) fill/**/\\75 rl("https://leak.invalid/poc1c.png"); }
      .poc1d { --a: luminance; mask: var(--a) alpha/**/\\75 rl("https://leak.invalid/poc1d.png"); }
      .poc1e { color: #222; & .inner { --a: white; background: var(--a) no-repeat/**/\\75 rl("https://leak.invalid/poc1e.png"); } }
      .poc3 { --a: inside; list-style: var(--a) foo\\\\
\\75 rl("https://leak.invalid/pocA.png"); }
      .poc4::before { content: var(--missing, "/*" \\75 rl("https://leak.invalid/pocB.png") "*/"); }
      .poc4b::after { content: var(--missing, "/*" \\69 mage-set("https://leak.invalid/pocB2.png" 1x) "*/"); }
      .poc4c { --a: inside; list-style: var(--a) "/*" \\75 rl("https://leak.invalid/pocC.png"); }
      .poc5 { --a: white; background: var(--a) url(#ok/*) \\75 rl("https://leak.invalid/poc-unquoted-url.png") url(#x*/); }
      .poc6 { background-image: attr(data-bg url); }
      .keep { fill: url(#safeGrad); }
    ]]></style>
    <rect class="keep poc1 poc1b poc1c poc1d poc3 poc4 poc4b poc4c poc5 poc6" x="8" y="8" width="60" height="24"
          data-a="/*" data-bg="https://attr-target.invalid/bg.png"
          filter="var(--missing, \\75&#13;&#10;rl(http://standalone.invalid/evil-filter.svg#f))"
          fill="var(--missing, red/**/\\75 rl(http://standalone.invalid/evil-fill.svg#g))"
          clip-path="var(--missing, \\75&#13;&#10;rl(http://standalone.invalid/evil-clip.svg#c))"/>
    <path d="M10 42 L120 42" stroke="#1d5f63"
          marker-end="var(--missing, \\75&#13;&#10;rl(http://standalone.invalid/evil-marker.svg#m))"/>
    <foreignObject x="0" y="50" width="260" height="64">
      <div xmlns="http://www.w3.org/1999/xhtml" class="poc1e">
        <span class="inner"
              style="--a: white; background: var(--a) \\75&#13;&#10;rl('https://leak.invalid/poc4b.png'); cursor: var(--missing, \\75&#13;&#10;rl('https://leak.invalid/pocG.cur')), pointer; color: #1d5f63">词法绕过测试</span>
        <span style='content: var(--missing, "/*" \\75 rl("https://leak.invalid/poc-inline-comment.png") "*/")'>行内注释测试</span>
      </div>
    </foreignObject>
  </svg>`;
  const requests = await offlineRenderer(page, cssBypassSvg);
  await page.evaluate(() => (window as any).draw('```mermaid\nflowchart LR\nA-->B\n```'));
  const image = page.locator('.study-diagram__canvas img');
  await image.waitFor();
  const { dataUrl, svgText } = await image.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    return { dataUrl: img.src, svgText: decodeURIComponent(img.src.split(',')[1]!) };
  });
  expect(requests).toEqual([]);
  expect(svgText).not.toMatch(/leak\.invalid|evil-filter|evil-fill|evil-clip|evil-marker|\battr\(/i);
  expect(svgText).toMatch(/fill:\s*url\(["']?#safeGrad/);
  expect(svgText).toContain('词法绕过测试');
  expect(svgText).toContain('行内注释测试');

  // openStandaloneSvg 会在 http://standalone.invalid/diagram.svg、data: 与 blob: 下真实打开并断言零额外请求。
  const standalone = await openStandaloneSvg(page, dataUrl, svgText);
  expect(standalone.text).toContain('词法绕过测试');
  expect(standalone.text).toContain('行内注释测试');
});

browserTest('真实流程图、时序图、状态图与公式在三主题下独立打开 SVG 均正常渲染且无动画与外链', reader, async page => {
  const requests = await offlineRenderer(page);
  const markdown = [
    '```mermaid', 'flowchart LR',
    'A["起点 $$\\frac{1}{2}$$"] -->|推导| B["<a href=\'https://leak.invalid/click\'>结论 Node</a>"]',
    'click B "https://leak.invalid/nav"',
    '```', '',
    '```mermaid', 'sequenceDiagram',
    '甲->>乙: 传递 $$\\frac{a}{b}$$',
    '乙-->>甲: 确认收到',
    '```', '',
    '```mermaid', 'stateDiagram-v2',
    '[*] --> Idle',
    'Idle --> Active: 启动',
    'Active --> [*]',
    '```',
  ].join('\n');
  await page.evaluate((md: string) => (window as any).draw(md), markdown);
  for (const [theme, color] of [['folio', '#22201c'], ['obsidian', '#e2e6f2'], ['swiss', '#161922']] as const) {
    await page.evaluate((value: string) => { document.documentElement.dataset.theme = value; }, theme);
    await page.waitForFunction((expectedColor: string) => {
      const images = Array.from(document.querySelectorAll<HTMLImageElement>('.study-diagram__canvas img'));
      const style = document.createElement('span').style;
      style.color = expectedColor;
      return images.length === 3 && images.every(img => {
        const svg = decodeURIComponent(img.src).toLowerCase();
        return svg.includes(expectedColor) || svg.includes(style.color);
      });
    }, color);
    const items = await page.locator('.study-diagram__canvas img').evaluateAll(async (imgs: HTMLImageElement[]) => {
      const out = [];
      for (const img of imgs) {
        await img.decode();
        out.push({ dataUrl: img.src, svgText: decodeURIComponent(img.src.split(',')[1]!) });
      }
      return out;
    });
    for (const [idx, item] of items.entries()) {
      expect(item.svgText).not.toMatch(/leak\.invalid|@keyframes|@font-face|\bon[a-z]+\s*=|<script/i);
      const standalone = await openStandaloneSvg(page, item.dataUrl, item.svgText, idx === 0 ? ['.node'] : []);
      expect(standalone.width).toBeGreaterThan(50);
      expect(standalone.height).toBeGreaterThan(30);
      if (idx === 0) {
        expect(standalone.text).toContain('起点');
        expect(standalone.text).toContain('推导');
        expect(standalone.text).toContain('结论 Node');
        expect(standalone.fraction).toBe(true);
        expect(standalone.arrow).toBe(true);
      } else if (idx === 1) {
        expect(standalone.text).toContain('确认收到');
        expect(standalone.fraction).toBe(true);
      } else {
        expect(standalone.text).toContain('Active');
        expect(standalone.text).toContain('启动');
      }
    }
  }
  expect(requests).toEqual([]);
});

browserTest('误写公式仅在原位提示，同图的分式、连线和原始定义仍可用', reader, async page => {
  const requests = await offlineRenderer(page);
  const typo = '$$\\frca{2}{3} < x$$';
  const good = '$$\\frac{1}{2}$$';
  await page.evaluate(() => { document.documentElement.dataset.theme = 'obsidian'; });
  await page.evaluate((md: string) => (window as any).draw(md), [
    '```mermaid', 'flowchart LR', `A["${typo}"] --> B["${good}"]`, '```', '',
    '```mermaid', 'sequenceDiagram', `甲->>乙: ${good} 与 ${typo}`, '```',
  ].join('\n'));
  await page.waitForFunction(() => document.querySelectorAll('.study-diagram__canvas img, .study-diagram__fallback-note').length === 2);
  expect(await page.locator('.study-diagram__fallback-note').count()).toBe(0);
  for (const index of [0, 1]) {
    const diagram = await readDiagram(page, index);
    expect(diagram.fraction).toBe(true);
    expect(diagram.text).toContain('公式有误');
    expect(diagram.text).not.toContain('$$');
  }
  expect((await readDiagram(page)).arrow).toBe(true);
  expect(await labelPixels(page, '公式有误')).toBeGreaterThan(30);
  expect(await labelPixels(page, '公式有误', 1)).toBeGreaterThan(30);
  const first = page.locator('figure').first();
  await first.getByText('源码').click();
  expect(await first.locator('code').innerText()).toContain(typo);
  expect(requests).toEqual([]);
});

browserTest('流程和时序图中的分式保留数学排版，尺寸与正文受同一限制', reader, async page => {
  const requests = await offlineRenderer(page);
  const formula = '$$\\frac{1}{2}+\\rule{64em}{1em}$$';
  await page.evaluate((md: string) => (window as any).draw(md), [
    '```mermaid', 'flowchart LR', 'A["' + formula + '"] --> B[终点]', '```', '',
    '```mermaid', 'sequenceDiagram', '甲->>乙: ' + formula, '```',
  ].join('\n'));
  for (const index of [0, 1]) {
    expect(await readDiagram(page, index)).toMatchObject({fraction: true, rule: '10em'});
  }
  expect(requests).toEqual([]);
});

it('正文与流式追问保留图片说明，不生成请求或预加载，也不改变公式、引文、术语和代码', () => {
  const markdown = [
    '[[半径]] $r^2$ [S1] ![示意图](https://images.example.org/figure?token=fixture-grant)',
    '![相对地址](/image.png) ![无协议](//cdn.example.org/img) ![无效地址](javascript:nothing)',
    '`![代码](https://images.example.org/code)`',
  ].join('\n\n');
  for (const isStreaming of [false, true]) {
    const html = renderToStaticMarkup(createElement(MarkdownArticle, {
      markdown, isStreaming, childNodes: [],
      citations: [{ sourceId: 'a', sourceIndex: 1, sourceTitle: '资料', sourceKind: 'text', tag: 'S1', snippet: '原文' }],
      onHighlightClick() {}, onTermClick() {}, onTextSelect() {},
    }));
    expect(html).not.toMatch(/<img\b|rel="preload"|fixture-grant/);
    for (const text of ['示意图', '相对地址', '无协议', '无效地址', 'images.example.org', 'cdn.example.org',
      'class="katex"', 'data-citation-tag="S1"', 'data-study-term="半径"', '<code>![代码]']) {
      expect(html).toContain(text);
    }
  }
});

browserTest('每张图单独授权，换地址、换版本或换书后均需重新点击', `
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {MarkdownArticle} from './components/MarkdownArticle';
  import './styles/themes.css';
  import './styles/app.css';
  const root = createRoot(document.getElementById('root'));
  window.show = (path='one', version=1, bookId='b') => {
    const url = 'https://images.example.org/' + path;
    const markdown = '正文 ![第一张](' + url + ') ![第二张](' + url + ')\\n\\n' +
      '[![第三张](https://very-long-subdomain-for-a-narrow-screen.example.org/image)](https://example.org)';
    flushSync(() => root.render(<MarkdownArticle markdown={markdown} childNodes={[]}
      quizContext={{bookId, chapterId:'c', nodeId:'n', turnId:'t', version}} />));
  };
`, async page => {
  const requests: string[] = [];
  await page.route('**/*', async (route: any) => {
    requests.push(route.request().url());
    await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="24"/>' });
  });
  await page.evaluate('show()');
  const images = page.locator('img');
  expect(await images.count()).toBe(0);
  for (const theme of ['folio', 'obsidian', 'swiss']) {
    await page.evaluate((theme: string) => { document.documentElement.dataset.theme = theme; }, theme);
    for (const width of [360, 1100]) {
      await page.setViewportSize({ width, height: 660 });
      expect(await page.locator('.prose').evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
  }
  expect(requests).toEqual([]);
  const load = page.getByRole('button', { name: /加载.*images\.example\.org/ }).first();
  for (const next of ['show("two")', 'show("two", 2)', 'show("two", 2, "another")']) {
    await load.click();
    await page.waitForFunction('document.images.length === 1 && document.images[0].naturalWidth > 0');
    expect(await images.first().getAttribute('alt')).toBe('第一张');
    expect(await images.first().getAttribute('referrerpolicy')).toBe('no-referrer');
    await page.evaluate(next);
    expect(await images.count()).toBe(0);
  }
  expect(requests[0]).toBe('https://images.example.org/one');
  expect(requests.every(url => /^https:\/\/images\.example\.org\/(?:one|two)$/.test(url))).toBe(true);
});
