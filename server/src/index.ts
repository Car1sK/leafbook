import { existsSync } from 'node:fs';
import { withUiLanguage } from './languages.js';
import { resolvedInterface, systemLanguage, type Language } from './shared/language.js';
import { LocalFigureReader } from './ai/figure-reader.js';
import { LocalEncoder } from './ai/semantic-encoder.js';
import { assets, runtimeAssets } from './ai/semantic-assets.js';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AIProviderManager } from './ai/provider.js';
import { createApp } from './app.js';
import { ProxyManager } from './http/proxy.js';
import { claimLibrary, listenLocal, publishEndpoint, runningPort } from './launch.js';
import { createPlatformCredentialEncryption } from './security/platform-crypto.js';
import { BookStore } from './storage/book-store.js';
import { SettingsStore } from './storage/settings-store.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '../..');

const explicitPort = process.env.STUDY_BOOK_PORT ? Number(process.env.STUDY_BOOK_PORT) : undefined;
const devWebPort = process.env.STUDY_BOOK_WEB_PORT;
const autoOpenBrowser = process.env.STUDY_BOOK_OPEN_BROWSER === '1';

const dataDir = process.env.STUDY_BOOK_DATA_DIR
  ? resolve(process.env.STUDY_BOOK_DATA_DIR)
  : join(projectRoot, 'data');

const secretDir = process.env.STUDY_BOOK_SECRET_DIR
  ? resolve(process.env.STUDY_BOOK_SECRET_DIR)
  : process.platform === 'win32' && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'StudyBook')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'StudyBook')
      : join(homedir(), '.config', 'study-book');

function openInDefaultBrowser(url: string): void {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    }
  } catch {
    // User can always copy the printed URL manually
  }
}

const locale = [process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG]
  .find(value => value && /^[a-z]{2,3}(?:[-_.@]|$)/i.test(value));
const detected = systemLanguage(locale ?? Intl.DateTimeFormat().resolvedOptions().locale);
let startupLanguage: Language = detected;
const message = (zh: string, en: string) => startupLanguage === 'en' ? en : zh;

async function main() {
  const printPort = process.argv.includes('--print-port');
  if (printPort || !claimLibrary(dataDir)) {
    const port = await runningPort(dataDir, !printPort);
    if (printPort) {
      if (port) console.log(port);
      else process.exitCode = 1;
      return;
    }
    if (!port) throw new Error(message('此书库正在启动或已在运行，请查看原窗口中的地址，或稍后再试。', 'This library is already open or starting. Check the original window for its address or try again shortly.'));
    const existingUrl = `http://127.0.0.1:${port}`;
    console.log(`[LeafBook] ${message('此书库已在运行', 'Library already open')}: ${existingUrl}`);
    if (autoOpenBrowser) openInDefaultBrowser(existingUrl);
    return;
  }

  const encryption = createPlatformCredentialEncryption();
  const settingsStore = new SettingsStore(secretDir, encryption);
  await settingsStore.initializeLanguages(detected, existsSync(join(dataDir, 'study-book.db')) || existsSync(join(dataDir, 'books')));
  startupLanguage = resolvedInterface(settingsStore.languages);
  const proxyManager = new ProxyManager();
  const initialSettings = await settingsStore.resolveProxy();
  const proxyStatus = await proxyManager
    .configure(initialSettings.proxyMode, initialSettings.proxyUrl, { forceRefresh: true, warning: initialSettings.warning })
    .catch(() => proxyManager.getStatus());

  const { server, port } = await listenLocal(explicitPort);
  const instanceId = randomUUID();
  const folder = join(__dirname, 'models', 'multilingual-e5-small');
  const local = [assets[0], assets[2], ...runtimeAssets].every(asset => existsSync(join(folder, asset.path)));
  if (!local) console.log(message('[LeafBook] 未找到本地语义模型，当前使用关键词、标题和原页检索。源码版可运行 npm run prepare:semantic 后重启。', '[LeafBook] Using keywords, headings and original pages. For semantic search in a source build, run npm run prepare:semantic and restart.'));
  const bookStore = new BookStore(dataDir, local ? new LocalEncoder(folder) : undefined, new LocalFigureReader());
  try {
    await bookStore.openExample('startup', startupLanguage);
  } catch {
    console.warn(message('[LeafBook] 未能添加示例书，请检查 examples/bounds 文件是否完整。仍可打开自己的书库。','[LeafBook] The sample could not be added. Check examples/bounds. Your own books are still available.'));
  }
  const aiProvider = new AIProviderManager({
    secretDir,
    encryption,
    settingsStore,
    proxyManager,
    redirectPort: Number(process.env.STUDY_BOOK_REDIRECT_PORT ?? 14567),
  });

  const app = createApp({
    instanceId,
    bookStore,
    settingsStore,
    aiProvider,
    proxyManager,
    port,
    extraAllowedPorts: devWebPort ? [Number(devWebPort)] : [],
    staticWebDir: join(projectRoot, 'web', 'dist'),
  });

  server.on('request', app);
  server.on('error', (error) => {
    console.error(message('[LeafBook] 服务启动失败:', '[LeafBook] Could not start:'), error.message);
    process.exit(1);
  });

  const shutdown = () => {
    server.close(() => {
      void proxyManager.close();
      bookStore.close();
      process.exit(0);
    });
    setTimeout(() => {
      void proxyManager.close();
      bookStore.close();
      process.exit(0);
    }, 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await publishEndpoint(dataDir, port, instanceId);
  const url = `http://127.0.0.1:${port}`;
  if (startupLanguage === 'en') {
    console.log('[LeafBook] Open your library at ' + url);
    console.log('[LeafBook] Library folder: ' + dataDir);
    console.log('[LeafBook] Proxy: ' + (proxyStatus.effectiveUrl ? proxyStatus.source + ' (' + proxyStatus.effectiveUrl + ')' : 'direct'));
    if (autoOpenBrowser) {
      console.log('[LeafBook] Opening your browser. Keep this window open until you finish studying.');
      openInDefaultBrowser(url);
    }
    return;
  }
  console.log(`[LeafBook] 本地服务已启动: ${url}`);
  console.log(`[LeafBook] 书本数据目录: ${dataDir}`);
  console.log(`[LeafBook] 加密凭据目录: ${secretDir}`);
  console.log(
    `[LeafBook] 网络代理: ${
      proxyStatus.effectiveUrl
        ? `${proxyStatus.source === 'system' ? '自动跟随系统代理' : proxyStatus.source === 'custom' ? '自定义代理' : '环境变量代理'} (${proxyStatus.effectiveUrl})`
        : '直连（开启系统代理后自动生效，无需开 TUN）'
    }`,
  );
  if (autoOpenBrowser) {
    console.log('[LeafBook] 正在自动打开浏览器…');
    console.log('[LeafBook] 提示：使用期间请保持本窗口开启；用完直接关闭本窗口即可安全退出。');
    openInDefaultBrowser(url);
  }
}

void withUiLanguage(detected, main).catch((error) => {
  console.error(message('[LeafBook] 启动异常:', '[LeafBook] Startup error:'), error instanceof Error ? error.message : String(error));
  process.exit(1);
});
