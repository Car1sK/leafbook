import { execFile } from 'node:child_process';
import type { LookupFunction } from 'node:net';
import { promisify } from 'node:util';
import { Agent, Dispatcher1Wrapper, EnvHttpProxyAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from 'undici';
import type { ProxyMode, ProxyPublicStatus } from '../types.js';
import { uiText } from '../languages.js';
import { windowsSystemTool } from '../security/system-tools.js';

const execFileAsync = promisify(execFile);

const REG_INTERNET_SETTINGS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const ALWAYS_BYPASS = ['localhost', '127.0.0.1', '::1', '[::1]'];
const SYSTEM_PROXY_TTL_MS = 3_000;

// A warning may originate at startup and outlive several UI language changes.
export const proxyWarnings = {
  migration: [
    '暂时无法加密旧代理认证信息。请恢复系统加密服务，或重新填写代理地址。',
    'Cannot encrypt the previous proxy credentials. Restore the system encryption service or enter the proxy address again.',
  ],
  credentials: [
    '代理认证信息无法读取。已保留代理地址，请重新填写认证信息或切换连接方式。',
    'Cannot read the saved proxy credentials. The proxy address is unchanged. Enter your credentials again or change the connection method.',
  ],
} as const;

const proxyRoutes = new WeakMap<Dispatcher, EnvHttpProxyAgent.Options>();

function configuredProxy(options: EnvHttpProxyAgent.Options) {
  const agent = new EnvHttpProxyAgent(options);
  proxyRoutes.set(agent, options);
  return agent;
}

// 每次网页请求独立用已校验的解析结果，不影响账号和搜索请求。代理例外仍走受限直连。
// 经可信代理转发时，本机只验证网址和本机解析结果，最终的域名解析与连接由代理完成。
export function sourceDispatcher(lookup: LookupFunction) {
  const route = proxyRoutes.get(getGlobalDispatcher());
  const connect = { lookup };
  const agent = route ? new EnvHttpProxyAgent({ ...route, connect }) : new Agent({ connect });
  // Node 内置 fetch 使用旧版调度接口。undici 的适配器已转换回调，但声明仍继承新版类型。
  return new Dispatcher1Wrapper(agent) as unknown as NonNullable<RequestInit['dispatcher']>;
}

export interface DetectedSystemProxy {
  enabled: boolean;
  httpProxy?: string;
  httpsProxy?: string;
  noProxy: string;
  rawServer?: string;
  unsupportedProtocol?: string;
}

/**
 * Normalizes a user-supplied or Windows-registry proxy endpoint into a valid `http(s)://host:port` URL.
 */
export function normalizeProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(uiText('代理地址不能为空，例如 http://127.0.0.1:7890', 'Enter a proxy address, such as http://127.0.0.1:7890.'));
  }
  if (/^socks\d*h?:\/\//i.test(trimmed)) {
    throw new Error(uiText('暂不支持直接填 SOCKS 协议地址，请填写代理软件的 HTTP / 混合端口（如 Clash 的 http://127.0.0.1:7890 或 7897、v2rayN 的 http://127.0.0.1:10809）。', 'SOCKS URLs are unsupported. Use the HTTP or mixed port in your proxy app, such as http://127.0.0.1:7890 or port 7897 for Clash, or http://127.0.0.1:10809 for v2rayN.'));
  }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(uiText('代理地址格式无效，请输入类似 http://127.0.0.1:7890 的地址。', 'Invalid proxy address. Enter an address such as http://127.0.0.1:7890.'));
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(uiText('代理地址仅支持 http:// 或 https://（请使用代理软件的 HTTP 或混合端口）。', 'Proxy URLs must start with http:// or https://. Use the HTTP or mixed port in your proxy app.'));
  }
  if (!parsed.hostname) {
    throw new Error(uiText('代理地址缺少主机名或端口，例如 http://127.0.0.1:7890。', 'Enter the host and port for the proxy, such as http://127.0.0.1:7890.'));
  }
  if (!trimmed.includes('@')) return parsed.origin;
  if (!parsed.username || /[/?#\\].*@/.test(withScheme.slice(withScheme.indexOf('://') + 3))) {
    throw new Error(uiText('代理认证格式无效，请填写用户名并对密码中的特殊字符进行 URL 编码。', 'Enter a proxy username and URL-encode any special characters in the password.'));
  }
  try {
    const user = encodeURIComponent(decodeURIComponent(parsed.username));
    const password = parsed.password ? `:${encodeURIComponent(decodeURIComponent(parsed.password))}` : '';
    return `${parsed.protocol}//${user}${password}@${parsed.host}`;
  } catch {
    throw new Error(uiText('代理认证信息编码无效，请检查用户名和密码。', 'Invalid proxy credentials. Check the URL encoding of the username and password.'));
  }
}

/**
 * Parses Windows `ProxyServer` registry strings:
 * - Single host:port -> `"127.0.0.1:7897"`
 * - Protocol map -> `"http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891"`
 */
export function parseWindowsProxyServer(rawServer: string): {
  httpProxy?: string;
  httpsProxy?: string;
  unsupportedProtocol?: string;
} {
  const clean = rawServer.trim();
  if (!clean) return {};

  if (!/^[a-z][a-z\d+.-]*\s*=/i.test(clean)) {
    if (/^socks\d*h?:\/\//i.test(clean)) {
      return { unsupportedProtocol: clean };
    }
    try {
      const url = normalizeProxyUrl(clean);
      return { httpProxy: url, httpsProxy: url };
    } catch {
      return { unsupportedProtocol: clean };
    }
  }

  const map = new Map<string, string>();
  for (const part of clean.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const proto = part.slice(0, eq).trim().toLowerCase();
    const addr = part.slice(eq + 1).trim();
    if (proto && addr) map.set(proto, addr);
  }

  let httpProxy: string | undefined;
  let httpsProxy: string | undefined;
  const rawHttp = map.get('http');
  const rawHttps = map.get('https');
  if (rawHttp) {
    try {
      httpProxy = normalizeProxyUrl(rawHttp);
    } catch {
      // ignore malformed entry
    }
  }
  if (rawHttps) {
    try {
      httpsProxy = normalizeProxyUrl(rawHttps);
    } catch {
      // ignore malformed entry
    }
  }
  if (!httpsProxy && httpProxy) httpsProxy = httpProxy;
  if (!httpProxy && httpsProxy) httpProxy = httpsProxy;

  if (!httpProxy && !httpsProxy && map.has('socks')) {
    return { unsupportedProtocol: `socks=${map.get('socks')}` };
  }
  return { ...(httpProxy ? { httpProxy } : {}), ...(httpsProxy ? { httpsProxy } : {}) };
}

/**
 * Converts Windows semicolon-separated `ProxyOverride` rules into a comma-separated `noProxy` list
 * while always ensuring loopback hosts bypass the proxy.
 */
export function normalizeNoProxyList(windowsOverride?: string, envNoProxy?: string): string {
  const entries = new Set<string>(ALWAYS_BYPASS);

  const pushRaw = (item: string) => {
    const t = item.trim();
    if (!t || t === '<local>') return;
    // Convert Windows wildcard `*.local` or `127.*` cleanly
    if (t.startsWith('*.')) {
      entries.add(t.slice(1)); // `.local`
    } else if (!t.includes('*')) {
      entries.add(t);
    }
  };

  if (windowsOverride) {
    for (const seg of windowsOverride.split(/[;,]/)) pushRaw(seg);
  }
  if (envNoProxy) {
    for (const seg of envNoProxy.split(/[;,]/)) pushRaw(seg);
  }
  return Array.from(entries).join(',');
}

/**
 * Parses `reg query` stdout for `ProxyEnable`, `ProxyServer`, and `ProxyOverride`.
 */
export function parseRegQueryProxyOutput(stdout: string, envNoProxy?: string): DetectedSystemProxy {
  const enableMatch = stdout.match(/^\s*ProxyEnable\s+REG_DWORD\s+(0x[0-9a-fA-F]+|\d+)/m);
  const serverMatch = stdout.match(/^\s*ProxyServer\s+REG_SZ\s+(.+)$/m);
  const overrideMatch = stdout.match(/^\s*ProxyOverride\s+REG_SZ\s+(.+)$/m);

  const enabledVal = enableMatch?.[1] ? Number(enableMatch[1]) : 0;
  const enabled = enabledVal === 1;
  const rawServer = serverMatch?.[1]?.trim() || undefined;
  const noProxy = normalizeNoProxyList(overrideMatch?.[1]?.trim(), envNoProxy);

  if (!enabled || !rawServer) {
    return { enabled: false, noProxy, ...(rawServer ? { rawServer } : {}) };
  }

  const parsed = parseWindowsProxyServer(rawServer);
  return {
    enabled: Boolean(parsed.httpProxy || parsed.httpsProxy),
    ...(parsed.httpProxy ? { httpProxy: parsed.httpProxy } : {}),
    ...(parsed.httpsProxy ? { httpsProxy: parsed.httpsProxy } : {}),
    ...(parsed.unsupportedProtocol ? { unsupportedProtocol: parsed.unsupportedProtocol } : {}),
    rawServer,
    noProxy,
  };
}

export async function readWindowsSystemProxy(): Promise<DetectedSystemProxy> {
  const envNoProxy = process.env.NO_PROXY || process.env.no_proxy;
  if (process.platform !== 'win32') {
    return { enabled: false, noProxy: normalizeNoProxyList(undefined, envNoProxy) };
  }
  try {
    const { stdout } = await execFileAsync(windowsSystemTool('reg'), ['query', REG_INTERNET_SETTINGS], {
      timeout: 1500,
      windowsHide: true,
    });
    return parseRegQueryProxyOutput(stdout, envNoProxy);
  } catch {
    return { enabled: false, noProxy: normalizeNoProxyList(undefined, envNoProxy) };
  }
}

function formatHostPort(host: string, port?: string): string {
  const cleanHost = host.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(cleanHost)) {
    return cleanHost;
  }
  const bracketedHost = cleanHost.includes(':') && !cleanHost.startsWith('[') ? `[${cleanHost}]` : cleanHost;
  const cleanPort = port?.trim();
  return cleanPort && cleanPort !== '0' ? `${bracketedHost}:${cleanPort}` : bracketedHost;
}

/**
 * Parses macOS `scutil --proxy` output (used by ClashX, Clash Verge, Mihomo, Surge, Shadowrocket, etc.).
 */
export function parseScutilProxyOutput(stdout: string, envNoProxy?: string): DetectedSystemProxy {
  const readScalar = (key: string): string | undefined => {
    const match = stdout.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'm'));
    return match?.[1]?.trim();
  };

  const exceptions: string[] = [];
  const excBlock = stdout.match(/ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/);
  if (excBlock?.[1]) {
    for (const line of excBlock[1].split(/\r?\n/)) {
      const item = line.match(/^\s*\d+\s*:\s*(.+)$/);
      if (item?.[1]?.trim()) exceptions.push(item[1].trim());
    }
  }
  const noProxy = normalizeNoProxyList(exceptions.join(';'), envNoProxy);

  const httpEnabled = readScalar('HTTPEnable') === '1';
  const httpsEnabled = readScalar('HTTPSEnable') === '1';
  const socksEnabled = readScalar('SOCKSEnable') === '1';

  const httpHost = readScalar('HTTPProxy');
  const httpPort = readScalar('HTTPPort');
  const httpsHost = readScalar('HTTPSProxy');
  const httpsPort = readScalar('HTTPSPort');
  const socksHost = readScalar('SOCKSProxy');
  const socksPort = readScalar('SOCKSPort');

  const rawHttp = httpHost ? formatHostPort(httpHost, httpPort) : undefined;
  const rawHttps = httpsHost ? formatHostPort(httpsHost, httpsPort) : undefined;
  const rawSocks = socksHost ? formatHostPort(socksHost, socksPort) : undefined;
  const rawServer = rawHttps ?? rawHttp;

  let httpProxy: string | undefined;
  let httpsProxy: string | undefined;

  if (httpEnabled && rawHttp) {
    try {
      httpProxy = normalizeProxyUrl(rawHttp);
    } catch {
      // ignore invalid entry
    }
  }
  if (httpsEnabled && rawHttps) {
    try {
      httpsProxy = normalizeProxyUrl(rawHttps);
    } catch {
      // ignore invalid entry
    }
  }
  if (!httpsProxy && httpProxy) httpsProxy = httpProxy;
  if (!httpProxy && httpsProxy) httpProxy = httpsProxy;

  if (httpProxy || httpsProxy) {
    return {
      enabled: true,
      ...(httpProxy ? { httpProxy } : {}),
      ...(httpsProxy ? { httpsProxy } : {}),
      ...(rawServer ? { rawServer } : {}),
      noProxy,
    };
  }

  if (socksEnabled && rawSocks) {
    return {
      enabled: false,
      ...(rawServer ? { rawServer } : {}),
      unsupportedProtocol: `socks=${rawSocks}`,
      noProxy,
    };
  }

  return {
    enabled: false,
    ...(rawServer ? { rawServer } : {}),
    noProxy,
  };
}

export async function readMacSystemProxy(): Promise<DetectedSystemProxy> {
  const envNoProxy = process.env.NO_PROXY || process.env.no_proxy;
  if (process.platform !== 'darwin') {
    return { enabled: false, noProxy: normalizeNoProxyList(undefined, envNoProxy) };
  }
  try {
    const { stdout } = await execFileAsync('/usr/sbin/scutil', ['--proxy'], {
      timeout: 1500,
    });
    return parseScutilProxyOutput(stdout, envNoProxy);
  } catch {
    return { enabled: false, noProxy: normalizeNoProxyList(undefined, envNoProxy) };
  }
}

export async function readPlatformSystemProxy(): Promise<DetectedSystemProxy> {
  if (process.platform === 'win32') return readWindowsSystemProxy();
  if (process.platform === 'darwin') return readMacSystemProxy();
  return { enabled: false, noProxy: normalizeNoProxyList(undefined, process.env.NO_PROXY || process.env.no_proxy) };
}

function readEnvProxy(): { httpProxy?: string; httpsProxy?: string; noProxy: string } {
  const rawHttp = process.env.HTTP_PROXY || process.env.http_proxy;
  const rawHttps = process.env.HTTPS_PROXY || process.env.https_proxy;
  const noProxy = normalizeNoProxyList(undefined, process.env.NO_PROXY || process.env.no_proxy);
  let httpProxy: string | undefined;
  let httpsProxy: string | undefined;
  if (rawHttp) {
    try {
      httpProxy = normalizeProxyUrl(rawHttp);
    } catch {
      // ignore invalid env proxy
    }
  }
  if (rawHttps) {
    try {
      httpsProxy = normalizeProxyUrl(rawHttps);
    } catch {
      // ignore invalid env proxy
    }
  }
  if (!httpsProxy && httpProxy) httpsProxy = httpProxy;
  if (!httpProxy && httpsProxy) httpProxy = httpsProxy;
  return { ...(httpProxy ? { httpProxy } : {}), ...(httpsProxy ? { httpsProxy } : {}), noProxy };
}

export class ProxyManager {
  #mode: ProxyMode = 'system';
  #customUrl = '';
  #warning?: readonly [string, string];
  #unsupportedProtocol = false;
  #activeKey = 'direct';
  #activeDispatcher: Dispatcher | undefined;
  #lastStatus: ProxyPublicStatus = {
    mode: 'system',
    customUrl: '',
    source: 'direct',
  };
  #lastSystemCheckAt = 0;
  #configuration = 0;
  #cachedSystemProxy: DetectedSystemProxy | undefined;
  #readSystemProxyImpl: () => Promise<DetectedSystemProxy>;
  #applyDispatcher: boolean;

  constructor(options?: {
    readSystemProxy?: () => Promise<DetectedSystemProxy>;
    applyDispatcher?: boolean;
  }) {
    this.#readSystemProxyImpl = options?.readSystemProxy ?? readPlatformSystemProxy;
    this.#applyDispatcher = options?.applyDispatcher ?? true;
  }

  async configure(mode: ProxyMode, customUrl?: string, opts?: { forceRefresh?: boolean; warning?: string }): Promise<ProxyPublicStatus> {
    const normalized = customUrl?.trim() ? normalizeProxyUrl(customUrl) : '';
    ++this.#configuration;
    this.#mode = mode;
    const warning = opts?.warning;
    this.#warning = warning
      ? Object.values(proxyWarnings).find(([zh, en]) => warning === zh || warning === en) ?? [warning, warning]
      : undefined;
    this.#customUrl = normalized;
    return this.refresh({ force: opts?.forceRefresh ?? true });
  }

  // Only origins cross the boundary into the settings response and startup log.
  #publish(source: ProxyPublicStatus['source'], effective?: string, system?: DetectedSystemProxy): ProxyPublicStatus {
    const effectiveUrl = effective ? new URL(effective).origin : undefined;
    const known = system?.rawServer ? parseWindowsProxyServer(system.rawServer).httpsProxy : undefined;
    this.#unsupportedProtocol = source === 'direct' && !!system?.unsupportedProtocol;
    this.#lastStatus = {
      mode: this.#mode,
      source,
      customUrl: this.#customUrl ? new URL(this.#customUrl).origin : '',
      ...(effectiveUrl ? { effectiveUrl } : {}),
      ...(source === 'system' ? { detectedSystemUrl: effectiveUrl } : {}),
      ...(known ? { lastKnownSystemAddress: new URL(known).origin } : {}),
    };
    return this.getStatus();
  }

  /**
   * Re-checks Windows System Proxy when TTL expires (3s) so toggling Clash/v2rayN System Proxy
   * takes effect seamlessly without restarting Study Book or enabling TUN mode.
   */
  async refresh(opts?: { force?: boolean }): Promise<ProxyPublicStatus> {
    const force = opts?.force ?? false;
    const now = Date.now();

    if (this.#mode === 'direct') {
      this.#swapDispatcher('direct', () => new Agent());
      return this.#publish('direct');
    }

    if (this.#mode === 'custom') {
      if (this.#customUrl) {
        const normalized = this.#customUrl;
        const noProxy = normalizeNoProxyList(undefined, process.env.NO_PROXY || process.env.no_proxy);
        const key = `custom|${normalized}|${noProxy}`;
        this.#swapDispatcher(
          key,
          () =>
            configuredProxy({
              httpProxy: normalized,
              httpsProxy: normalized,
              noProxy,
            }),
        );
        return this.#publish('custom', normalized);
      }
      this.#swapDispatcher('direct', () => new Agent());
      return this.#publish('direct');
    }

    // System mode: check Windows Registry (cached 3s) -> fallback to env vars -> direct
    if (force || !this.#cachedSystemProxy || now - this.#lastSystemCheckAt >= SYSTEM_PROXY_TTL_MS) {
      const configuration = this.#configuration;
      const detected = await this.#readSystemProxyImpl();
      if (configuration !== this.#configuration) return this.getStatus();
      this.#cachedSystemProxy = detected;
      this.#lastSystemCheckAt = now;
    }

    const sys = this.#cachedSystemProxy;
    if (sys.enabled && (sys.httpsProxy || sys.httpProxy)) {
      const httpProxy = sys.httpProxy ?? sys.httpsProxy!;
      const httpsProxy = sys.httpsProxy ?? sys.httpProxy!;
      const key = `sys|${httpProxy}|${httpsProxy}|${sys.noProxy}`;
      this.#swapDispatcher(
        key,
        () =>
          configuredProxy({
            httpProxy,
            httpsProxy,
            noProxy: sys.noProxy,
          }),
      );
      return this.#publish('system', httpsProxy);
    }

    const envProxy = readEnvProxy();
    if (envProxy.httpsProxy || envProxy.httpProxy) {
      const httpProxy = envProxy.httpProxy ?? envProxy.httpsProxy!;
      const httpsProxy = envProxy.httpsProxy ?? envProxy.httpProxy!;
      const key = `env|${httpProxy}|${httpsProxy}|${envProxy.noProxy}`;
      this.#swapDispatcher(
        key,
        () =>
          configuredProxy({
            httpProxy,
            httpsProxy,
            noProxy: envProxy.noProxy,
          }),
      );
      return this.#publish('env', httpsProxy, sys);
    }

    this.#swapDispatcher('direct', () => new Agent());
    return this.#publish('direct', undefined, sys);
  }

  getStatus(): ProxyPublicStatus {
    const warning = this.#warning ? uiText(...this.#warning) : this.#unsupportedProtocol
      ? uiText('系统代理协议暂不支持，请改用代理软件的 HTTP / 混合端口或在下方手动填写。',
        'The system proxy protocol is unsupported. Use the HTTP or mixed port in your proxy app, or enter the address below.')
      : undefined;
    return { ...this.#lastStatus, ...(warning ? { warning } : {}) };
  }

  #swapDispatcher(nextKey: string, factory: () => Dispatcher): void {
    if (!this.#applyDispatcher || nextKey === this.#activeKey) return;
    const prev = this.#activeDispatcher;
    const next = factory();
    setGlobalDispatcher(next);
    this.#activeDispatcher = next;
    this.#activeKey = nextKey;
    if (prev && typeof prev.close === 'function') {
      void prev.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    ++this.#configuration;
    if (this.#activeDispatcher) {
      const prev = this.#activeDispatcher;
      this.#activeDispatcher = undefined;
      this.#activeKey = 'direct';
      if (this.#applyDispatcher) {
        setGlobalDispatcher(new Agent());
      }
      if (typeof prev.close === 'function') {
        await prev.close().catch(() => undefined);
      }
    }
  }
}
