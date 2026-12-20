import { build } from 'esbuild';
import { resolve } from 'node:path';
import type { Page } from 'playwright-core';
import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';
import { pptxFixtureFiles, zipFiles } from './pptx-fixture.js';

function presentation() {
  const files = pptxFixtureFiles();
  files['ppt/presentation.xml'] = files['ppt/presentation.xml']!.replace('</p:presentation>',
    '<p:sldSz cx="12192000" cy="6858000"/></p:presentation>');
  // File numbers differ from presentation order. A nonstandard namespace prefix
  // can cause the renderer to fall back to numerical order, even with the right count.
  files['ppt/presentation.xml'] = files['ppt/presentation.xml'].replace('xmlns:r=', 'xmlns:rel=').replaceAll('r:id=', 'rel:id=');
  for (const [file, text] of [['slide8', '第一张 速度'], ['slide2', '第二张 位移']] as const) {
    const name = 'ppt/slides/' + file + '.xml';
    const title = '<p:sp><p:nvSpPr><p:cNvPr id="2" name="title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="9144000" cy="1828800"/></a:xfrm>' +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="215B62"/></a:solidFill></p:spPr>' +
      '<p:txBody><a:bodyPr/><a:p><a:pPr><a:defRPr sz="3200"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr></a:pPr>' +
      '<a:r><a:t>' + text + '</a:t></a:r></a:p></p:txBody></p:sp>';
    files[name] = files[name]!.replace(/<p:spTree>.*<\/p:spTree>/, '<p:spTree>' + title + '</p:spTree>');
  }
  return zipFiles(files);
}

const file = presentation();
const fixture = (linked: boolean) => `
  import { createRoot } from 'react-dom/client';
  import { SourceInspectorPane } from './components/SourceInspectorPane';
  import './styles/app.css';
  import './styles/themes.css';
  import './styles/pdf-original.css';
  document.documentElement.dataset.theme='folio';
  const book={id:'course',sources:[{id:'deck',kind:'file',title:'运动',origin:'运动.pptx',
    charCount:80,...(${linked} ? { meta:{docFormat:'pptx',slideCount:2,pageCount:2},originalPptxBytes:${file.length} } : {})}]};
  const root=createRoot(document.getElementById('root'));
  window.show=pageNum=>root.render(<div style={{width:390,height:600,display:'flex'}}>
    <SourceInspectorPane book={book} onToast={()=>{}} onOriginalAttached={source=>{book.sources=[source];show(pageNum)}} activeCitation={{sourceId:'deck',tag:'S1:p'+pageNum,pageNum}}/>
  </div>);
  show(2);
`;

async function serve(page: Page) {
  await page.route('http://127.0.0.1/', route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
  await page.goto('http://127.0.0.1/');
  await page.route('**/pptx.worker.ts', async route => {
    const { outputFiles } = await build({
      write: false, bundle: true, platform: 'browser', format: 'esm',
      entryPoints: [resolve(import.meta.dirname, '../../web/src/lib/pptx.worker.ts')],
    });
    return route.fulfill({ contentType: 'text/javascript', body: outputFiles[0]!.text });
  });
  await page.route('**/sources/deck/original.pptx', route => route.fulfill({
    contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', body: file,
  }));
  await page.route('**/sources/deck', route => route.fulfill({
    json: { source: { id: 'deck', kind:'file', content:'<!-- page:1 -->标题\\n<!-- page:2 -->讲师备注和文字' } },
  }));
}

browserTest('侧栏打开课件原件并按引用的幻灯片顺序定位，可切换提取文字', fixture(true), async (page: Page) => {
  const frame = page.frameLocator('iframe[title^="PPTX 原件"]');
  const title = frame.locator('.text-block').first();
  await title.waitFor();
  expect(await title.innerText()).toBe('第二张 位移');
  expect(await title.evaluate(el => getComputedStyle(el).color)).toBe('rgb(255, 255, 255)');
  expect(await title.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThan(35);
  const iframe = page.locator('iframe');
  expect(await iframe.count()).toBe(1);
  expect(await iframe.getAttribute('sandbox')).toBe('');
  const initialWidth = (await iframe.boundingBox())!.width;
  await page.getByRole('button', { name:'放大原页' }).click();
  expect((await iframe.boundingBox())!.width).toBeGreaterThan(initialWidth);
  await page.getByRole('button', { name:'适合栏宽' }).click();
  expect((await iframe.boundingBox())!.width).toBeCloseTo(initialWidth);
  expect(await page.getByRole('link', { name:'下载 PPTX 原件' }).getAttribute('download')).toBe('运动.pptx');
  await page.getByRole('button', { name:'上一张' }).click();
  await frame.getByText('第一张 速度').waitFor();
  await page.getByRole('button', { name:'回引用页' }).click();
  await frame.getByText('第二张 位移').waitFor();
  await page.getByText('查看提取文字').click();
  await page.getByText('讲师备注和文字').waitFor();
  await page.getByText('查看 PPTX 原件').click();
  await frame.getByText('第二张 位移').waitFor();
}, serve);

browserTest('侧栏补选旧 PPTX 时可以取消纯图片确认，确认后打开当前引用', fixture(false), async (page: Page) => {
  const requests: string[] = [];
  await page.route('**/sources/deck/original.pptx*', route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    const query = new URL(req.url()).search;
    requests.push(query);
    if (!query) return route.fulfill({ json: { confirmImageSlides: 2 } });
    return route.fulfill({ json: { source: {
      id: 'deck', kind: 'file', origin: '运动.pptx', title: '运动', charCount: 80,
      meta: { docFormat: 'pptx', slideCount: 2, pageCount: 2 }, originalPptxBytes: file.length,
    } } });
  });
  const button = page.getByRole('button', { name: '补选 PPTX 原件' });
  for (const confirm of [false, true]) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
    const dialog = page.waitForEvent('dialog');
    const select = chooser.setFiles({ name: '运动.pptx', mimeType: 'application/octet-stream', buffer: file });
    const prompt = await dialog;
    const message = prompt.message();
    if (confirm) await prompt.accept();
    else await prompt.dismiss();
    await select;
    expect(message).toContain('运动.pptx');
    if (!confirm) expect(requests).toEqual(['']);
  }
  await page.frameLocator('iframe').getByText('第二张 位移').waitFor();
  expect(requests).toEqual(['', '', '?confirmImages=1']);
}, serve);
