import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
export function requireLoginSupport() {
  if (!supportsCredentialStorage) throw new Error(LOGIN_UNSUPPORTED);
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

function directory(root: string, create: boolean) {
  const dir = join(root, '.study-book-components');
  let item;
  try {
    item = lstatSync(dir, { throwIfNoEntry: false });
    if (create && !item) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      item = lstatSync(dir);
    }
  } catch {
    throw new Error('无法访问组件目录。请确认安装目录可读写。');
  }
  if (item && (!item.isDirectory() || item.isSymbolicLink()))
    throw new Error('组件目录异常，请使用项目内的普通文件夹。');
  return dir;
}

export const LOGIN_FILE_HINT =
  '登录组件的文件大小或版本不符。请在 GitHub 文件页点「Download raw file」，选择下载的原始文件。';

export function verifyLoginBytes(bytes: Buffer) {
  if (/^\s*(?:<!doctype\s+html\b|<html\b)/i.test(bytes.subarray(0, 512).toString('utf8')))
    throw new Error('选中的是网页。请在 GitHub 文件页点「Download raw file」下载登录组件，不要用 Ctrl+S。');
  if (bytes.length !== componentInfo.size) throw new Error(LOGIN_FILE_HINT);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== componentInfo.digest) {
    throw new Error('登录组件校验失败，已保留原设置。请重新下载本版对应的原始文件。');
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

export function installLoginFile(bytes: Buffer, root = projectRoot) {
  verifyLoginBytes(bytes);
  requireLoginSupport();
  const dir = directory(root, true);
  const target = join(dir, installedName);
  let current;
  try {
    current = lstatSync(target, { throwIfNoEntry: false });
  } catch {
    throw new Error('无法读取现有组件，请检查目录权限。');
  }
  if (current && !current.isFile()) throw new Error('现有组件不是普通文件，未覆盖。');
  const temp = join(dir, randomUUID() + '.tmp');
  try {
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temp, target);
    const marker = join(dir, paused);
    if (lstatSync(marker, { throwIfNoEntry: false })?.isFile()) unlinkSync(marker);
  } catch {
    throw new Error('登录组件无法写入。请确认安装目录可写，文件未被其他程序占用。');
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      /* already published or nothing to remove */
    }
  }
  if (readLoginFile(root).state !== 'installed') throw new Error('组件安装未完成，请重新检查安装目录。');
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
