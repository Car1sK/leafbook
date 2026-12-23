import { uiText } from '../languages.js';
import { CompanionError } from '../shared/companion.js';
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { posix, win32 } from 'node:path';

const unavailable = () => new CompanionError(uiText(
  '无法启动本机 Codex，请检查安装或直接粘贴对话。',
  'Could not start Codex on this computer. Check your installation or paste the conversation here.',
));
const localDrive = /^[a-z]:[\\/]/i;

function* npmBinaries(modules: string, windows: boolean) {
  const path = windows ? win32 : posix;
  const cpu = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const target = windows ? 'pc-windows-msvc' : process.platform === 'darwin' ? 'apple-darwin' : 'unknown-linux-musl';
  const pkg = 'codex-' + process.platform + '-' + process.arch;
  const vendor = path.join(modules, '@openai', 'codex', 'node_modules', '@openai', pkg, 'vendor', cpu + '-' + target);
  for (const dir of ['bin', 'codex']) {
    yield path.join(vendor, dir, windows ? 'codex.exe' : 'codex');
  }
}

// PATH can contain a project, a shim or a relative entry. Only use it to
// discover the versioned directory of the signed Windows Store package.
function* candidates(windows: boolean) {
  const { ProgramFiles, APPDATA, PATH, HOME } = process.env;
  if (windows) {
    const store = win32.join(ProgramFiles || 'C:\\Program Files', 'WindowsApps');
    for (const dir of PATH?.split(';') ?? []) {
      if (!localDrive.test(dir)) continue;
      const relative = win32.relative(store, dir);
      if (/^OpenAI\.Codex_\d+(?:\.\d+){3}_(?:x64|arm64)__2p2nqsd0c76g0\\app\\resources$/i.test(relative)) {
        yield win32.join(store, relative, 'codex.exe');
      }
    }
    if (APPDATA && localDrive.test(APPDATA)) yield* npmBinaries(win32.join(APPDATA, 'npm', 'node_modules'), true);
    return;
  }
  if (process.platform === 'darwin') yield '/Applications/Codex.app/Contents/Resources/codex';
  if (HOME && posix.isAbsolute(HOME)) yield posix.join(HOME, '.local/bin/codex');
  for (const prefix of ['/opt/homebrew', '/usr/local', '/usr']) {
    yield prefix + '/bin/codex';
    yield* npmBinaries(prefix + '/lib/node_modules', false);
  }
}

function executable(windows: boolean) {
  for (const file of candidates(windows)) {
    try {
      const target = realpathSync.native(file);
      if (windows ? target.toLowerCase() === file.toLowerCase() : target === file) return target;
      if (!windows && /^\/(?:opt\/homebrew|usr\/local)\/Caskroom\/codex\/[^/]+\/codex[^/]*$/.test(target)) {
        return target;
      }
    } catch {
      // This installation is missing or inaccessible.
    }
  }
  throw unavailable();
}

export function startCodexReader() {
  const windows = process.platform === 'win32';
  const cwd = windows ? win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/';
  const home = process.env.CODEX_HOME;
  if (windows && !localDrive.test(cwd)) throw unavailable();
  if (home && !(windows ? localDrive.test(home) : posix.isAbsolute(home))) throw unavailable();
  const exe = executable(windows);
  const env: NodeJS.ProcessEnv = {
    PATH: windows ? cwd : '/usr/bin:/bin',
    CODEX_SANDBOX_NETWORK_DISABLED: '1',
    HTTP_PROXY: 'http://127.0.0.1:0',
    HTTPS_PROXY: 'http://127.0.0.1:0',
    ALL_PROXY: 'http://127.0.0.1:0',
  };
  for (const key of ['SystemRoot', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'CODEX_HOME']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const settings = [
    'analytics.enabled=false',
    'check_for_update_on_startup=false',
    'cli_auth_credentials_store="ephemeral"',
    'otel.exporter="none"',
    'otel.trace_exporter="none"',
    'otel.metrics_exporter="none"',
    'sandbox_mode="read-only"',
    'mcp_servers={}',
    'web_search="disabled"',
  ];
  try {
    return spawn(exe, ['app-server', '--listen', 'stdio://', ...settings.flatMap((key) => ['-c', key])], {
      cwd,
      env,
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch {
    throw unavailable();
  }
}
