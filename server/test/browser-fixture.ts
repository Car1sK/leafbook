import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { it } from 'vitest';

// On a build runner the browser tests are mandatory, including when the
// browser install was skipped or failed. A local unit-only checkout may opt out.
const host = createRequire(import.meta.url);
const hasDriver = host.resolve.paths('playwright-core')?.some(path => existsSync(resolve(path, 'playwright-core')));
const hasBrowser = process.env.STUDY_BOOK_BROWSER_TESTS === '1' || Boolean(process.env.STUDY_BOOK_BROWSER_EXECUTABLE)
  || (hasDriver && existsSync(host('playwright-core').chromium.executablePath()));

// Includes bundling, browser startup and the whole scenario (up to 27 standalone SVG opens).
// Individual interaction deadlines and assertions stay the same on CI.
const scenarioTimeout = process.env.GITHUB_ACTIONS === 'true' ? 45_000 : 20_000;

export function browserTest(name: string, contents: string, verify: (page: any) => Promise<void>, prepare?: (page: any) => Promise<void>) {
  it.runIf(hasBrowser)(name, async () => {
    const { chromium } = host('playwright-core');
    const { outputFiles } = await build({
      write: false, bundle: true, jsx: 'automatic', outdir: 'test-bundle',
      // The offline fixtures use prose and controls, with no diagrams or lazy code grammars.
      external: ['mermaid', '@shikijs/langs/*', 'pdfjs-dist','pdfjs-dist/*'],
      define: { 'import.meta.url': '"http://127.0.0.1/"', 'process.env.NODE_ENV': '"production"' },
      stdin: { resolveDir: resolve(import.meta.dirname, '../../web/src'), loader: 'tsx', contents },
    });
    const browser = await chromium.launch({ headless: true, executablePath: process.env.STUDY_BOOK_BROWSER_EXECUTABLE });
    try {
      const page = await browser.newPage({ offline: true });
      const errors: Error[] = [];
      page.on('pageerror', (error: Error) => errors.push(error));
      page.setDefaultTimeout(4000);
      if (prepare) await prepare(page);
      await page.setContent('<div id="root"></div>');
      for (const file of outputFiles) {
        if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text });
      }
      await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js'))!.text });
      await verify(page);
      if (errors.length) throw new AggregateError(errors);
    } finally {
      await browser.close();
    }
  }, scenarioTimeout);
}
