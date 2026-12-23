import type { Page } from 'playwright-core';
import { LOCAL_PROTOCOL } from '../src/shared/protocol.js';
import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const fixture = `
  import { createRoot } from 'react-dom/client';
  import { UpdatePanel, UpdateNotice, useAppUpdates } from './components/Updates';
  import './styles/app.css'; import './styles/themes.css';
  document.documentElement.dataset.theme='folio';
  function Test(){
    const u=useAppUpdates();
    return <><UpdateNotice updates={u} onOpen={()=>{}}/><UpdatePanel updates={u}/></>;
  }
  createRoot(document.getElementById('root')).render(<Test/>);
`;
const filename = 'LeafBook-1.2.0-Windows-x64-Setup.exe';
async function fixtureHost(page: Page) {
  await page.route('http://127.0.0.1/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('http://127.0.0.1/');
  await page.route('**/api/health', (r) => r.fulfill({ json: { ok: true, app: 'study-book', protocol: LOCAL_PROTOCOL } }));
  const local = {
    currentVersion: '1.1.9',
    checkedAt: null,
    platform: 'win32',
    arch: 'x64',
    updateAvailable: false,
    latestVersion: null,
    summary: '',
    assets: [],
    githubReleaseUrl: 'https://github.com/Car1sK/leafbook/releases/latest',
  };
  await page.route('**/api/updates', (r) => r.fulfill({ json: local }));
  await page.route('**/api/updates/check', (r) =>
    r.fulfill({
      json: {
        ...local,
        checkedAt: new Date().toISOString(),
        latestVersion: '1.2.0',
        updateAvailable: true,
        summary: '新版支持原页预览。',
        assets: [{ filename, format: 'exe', size: 4, sha256: 'a'.repeat(64) }],
      },
    }),
  );
}

browserTest(
  '应用内发现新版，仅点击后才请求所选线路，校验失败可切换到官方安装包',
  fixture,
  async (page: Page) => {
    const attempts: unknown[] = [];
    await page.route('**/api/updates/download', (r) => {
      const body = r.request().postDataJSON();
      attempts.push(body);
      return body.source === 'mirror'
        ? r.fulfill({ status: 502, json: { error: { message: '校验失败，请改用官方源。' } } })
        : r.fulfill({ contentType: 'application/octet-stream', body: 'test' });
    });
    await page.getByRole('button', { name: '检查更新' }).click();
    await page.getByText('新版支持原页预览。').waitFor();
    expect(attempts).toHaveLength(0);
    await page.getByRole('button', { name: /镜像下载/ }).click();
    await page.getByText('校验失败，请改用官方源。').waitFor();
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /官方下载/ }).click(),
    ]);
    expect(file.suggestedFilename()).toBe(filename);
    expect(attempts).toEqual(['mirror', 'github'].map((source) => ({ version: '1.2.0', filename, source })));
    await page.getByRole('button', { name: '忽略此版本' }).click();
    expect(await page.getByRole('button', { name: '查看新版 1.2.0' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: /官方下载/ }).count()).toBe(1);
  },
  fixtureHost,
);

browserTest(
  '旧服务只显示重启提示，既不检查网络更新也不允许触发下载',
  fixture,
  async (page: Page) => {
    await page.getByText(/重启 LeafBook/).waitFor();
    expect(await page.getByRole('button', { name: '检查更新' }).count()).toBe(0);
    expect(await page.evaluate(() => (window as any).sent)).toBe(0);
  },
  async (page: Page) => {
    await fixtureHost(page);
    await page.evaluate(() => {
      (window as any).sent = 0;
    });
    await page.route('**/api/health', (r) => r.fulfill({ json: { ok: true, app: 'study-book', protocol: 3 } }));
    await page.route('**/api/updates*', async (r) => {
      await page.evaluate(() => {
        (window as any).sent++;
      });
      await r.abort();
    });
  },
);
