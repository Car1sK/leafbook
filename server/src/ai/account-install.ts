import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The CLI imports this source directly in Node, before there is a server build.
// Server callers pass uiText so each request uses its own language.
export const defaultText = (zh: string, _en: string) => zh;

// The source checkout contains the contract and a pinned digest, never the executable.
const repository = 'Car1sK/sign-in-chatgpt-leafbook';
const revision = '210ca8c526051e6199b743a1aa715e73f8ee340a';
const filename = 'sign-in-chatgpt-leafbook-0.3.4.sb-login';
export const componentInfo = Object.freeze({
  repository,
  revision,
  filename,
  downloadUrl: `https://github.com/${repository}/blob/${revision}/download/${filename}`,
  licenseUrl:
    'https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE',
  digest: 'e22e1f467f152ba1d3f3a813f1abb2c2750373366c0bc9bca78073e74503556a',
  blob: '75f5b2051021c8fa13ac92cbe6e9b09fa6dd9b37',
  size: 1350543,
});
// The command-line installer and the service must agree before opening any component.
export const supportsCredentialStorage = process.platform === 'win32' || process.platform === 'darwin';
export const LOGIN_UNSUPPORTED = 'ChatGPT 登录仅支持 Windows 和 macOS。当前系统可使用本机 Ollama 或离线阅读。';
export function loginUnsupported(text = defaultText) {
  return text(LOGIN_UNSUPPORTED, 'ChatGPT sign-in is available only on Windows and macOS. You can still use local Ollama or read offline.');
}
export function requireLoginSupport(text = defaultText) {
  if (!supportsCredentialStorage) throw new Error(loginUnsupported(text));
}

// Desktop installs can be read-only and shared between OS users. Source
// checkouts continue to use their own project directory.
const projectRoot = process.env.LEAFBOOK_COMPONENT_ROOT
  ? resolve(process.env.LEAFBOOK_COMPONENT_ROOT)
  : fileURLToPath(new URL('../../../', import.meta.url));
const installedName = 'chatgpt.sb-login';
const paused = 'chatgpt.disabled';
type ReadResult =
  | { state: 'absent' | 'invalid' | 'disabled'; bytes?: undefined }
  | { state: 'installed'; bytes: Buffer };

function directory(root: string, create: boolean, text = defaultText) {
  const dir = join(root, '.study-book-components');
  let item;
  try {
    item = lstatSync(dir, { throwIfNoEntry: false });
    if (create && !item) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      item = lstatSync(dir);
    }
  } catch {
    throw new Error(text('无法访问组件目录。请确认安装目录可读写。',
      'Cannot access the component folder. Check that you can read and write to the installation folder.'));
  }
  if (item && (!item.isDirectory() || item.isSymbolicLink()))
    throw new Error(text('组件目录异常，请使用项目内的普通文件夹。',
      'The component folder is invalid. Use a regular folder inside the project.'));
  return dir;
}

export const LOGIN_FILE_HINT =
  '登录组件的文件大小或版本不符。请在 GitHub 文件页点「Download raw file」，选择下载的原始文件。';

export function loginFileHint(text = defaultText) {
  return text(LOGIN_FILE_HINT,
    'The sign-in component has the wrong size or version. Click “Download raw file” on GitHub and select the downloaded file.');
}

export function verifyLoginBytes(bytes: Buffer, text = defaultText) {
  if (/^\s*(?:<!doctype\s+html\b|<html\b)/i.test(bytes.subarray(0, 512).toString('utf8')))
    throw new Error(text('选中的是网页。请在 GitHub 文件页点「Download raw file」下载登录组件，不要用 Ctrl+S。',
      'You selected a web page. Click “Download raw file” on GitHub to download the sign-in component. Ctrl+S saves the page.'));
  if (bytes.length !== componentInfo.size) throw new Error(loginFileHint(text));
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== componentInfo.digest) {
    throw new Error(text('登录组件校验失败，已保留原设置。请重新下载本版对应的原始文件。',
      'The sign-in component failed verification. Your settings are unchanged. Download the original file for this version again.'));
  }
}

export function readLoginFile(root = projectRoot, purpose: 'startup' | 'activate' = 'startup'): ReadResult {
  try {
    const dir = directory(root, false);
    if (purpose === 'startup' && lstatSync(join(dir, paused), { throwIfNoEntry: false }))
      return { state: 'disabled' };
    const path = join(dir, installedName);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file) return { state: 'absent' };
    if (!file.isFile() || file.size !== componentInfo.size) return { state: 'invalid' };
    const bytes = readFileSync(path);
    verifyLoginBytes(bytes);
    return { state: 'installed', bytes };
  } catch {
    return { state: 'invalid' };
  }
}

export function installLoginFile(bytes: Buffer, root = projectRoot, text = defaultText) {
  verifyLoginBytes(bytes, text);
  requireLoginSupport(text);
  const dir = directory(root, true, text);
  const target = join(dir, installedName);
  let current;
  try {
    current = lstatSync(target, { throwIfNoEntry: false });
  } catch {
    throw new Error(text('无法读取现有组件，请检查目录权限。', 'Cannot read the installed component. Check the folder permissions.'));
  }
  if (current && !current.isFile()) throw new Error(text('现有组件不是普通文件，未覆盖。',
    'The existing component is not a regular file. It was left unchanged.'));
  const temp = join(dir, randomUUID() + '.tmp');
  try {
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temp, target);
    const marker = join(dir, paused);
    if (lstatSync(marker, { throwIfNoEntry: false })?.isFile()) unlinkSync(marker);
  } catch {
    throw new Error(text('登录组件无法写入。请确认安装目录可写，文件未被其他程序占用。',
      'Cannot save the sign-in component. Check that the installation folder is writable and close any program using the file.'));
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      /* already published or nothing to remove */
    }
  }
  if (readLoginFile(root).state !== 'installed') throw new Error(text('组件安装未完成，请重新检查安装目录。',
    'The component installation did not finish. Check the installation folder and try again.'));
}

export function disableLogin(root = projectRoot) {
  const dir = directory(root, false);
  if (
    !lstatSync(join(dir, installedName), { throwIfNoEntry: false }) ||
    lstatSync(join(dir, paused), { throwIfNoEntry: false })
  )
    return;
  writeFileSync(join(dir, paused), 'disabled\n', { flag: 'wx', mode: 0o600 });
}
