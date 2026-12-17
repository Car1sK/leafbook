import type { ApiKeyPublicConfig, PublicSettingsResponse } from '../types.js';

export const LOCAL_OLLAMA_URL = 'http://127.0.0.1:11434/v1';
export const DEFAULT_API_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_API_MODEL = 'gpt-4o-mini';

// Only an explicit keyless choice may add /v1. Check the spelling before URL
// parsing can turn numeric host aliases or paths containing ".." into matches.
export function localOllamaBaseUrl(raw: string): string | undefined {
  const address = raw.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '').replace(/\/v1$/, '');
  return /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):11434$/i.test(address)
    ? address.toLowerCase() + '/v1' : undefined;
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('API 地址不能为空。');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('请输入完整的接口地址，例如 https://api.openai.com/v1。');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('API 地址仅支持 http:// 或 https:// 协议。');
  }
  if (parsed.username || parsed.password || /[?#]/.test(trimmed)) {
    throw new Error('接口地址不能包含登录信息、参数或片段。');
  }
  const path = parsed.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '').replace(/\/+$/, '');
  if (path.endsWith('/chat/completions')) throw new Error('接口地址中重复填写了 /chat/completions。');
  return parsed.origin + path;
}

// A partial draft or invalid old setting must not prevent opening the drawer.
export function tryNormalizeBaseUrl(raw: string): string | undefined {
  try { return normalizeBaseUrl(raw); }
  catch { return undefined; }
}

export function isLocalOllamaUrl(baseUrl: string): boolean {
  return localOllamaBaseUrl(baseUrl) === baseUrl;
}

export function emptyModelListMessage(localOllama: boolean) {
  return localOllama
    ? '本机 Ollama 还没有可用模型。请先下载模型，再拉取模型列表。'
    : '服务未返回可用模型。请检查模型权限，或手动填写模型名称。';
}

export function hasModelConfig(config: ApiKeyPublicConfig): boolean {
  return Boolean(config.model) && (config.localOllama
    ? isLocalOllamaUrl(config.baseUrl)
    : config.configured && config.keyMatchesBaseUrl);
}

// A configuration copied from another system can describe credentials this device cannot use.
export function needsLocalModel(settings: Pick<PublicSettingsResponse, 'supportsCredentialStorage' | 'providerMode' | 'apiKey'>) {
  return settings.supportsCredentialStorage === false &&
    !(settings.providerMode === 'api-key' && settings.apiKey.localOllama && hasModelConfig(settings.apiKey));
}

export const CHATGPT_LIMIT_MESSAGE = '当前 ChatGPT 账号的共享额度已用完。请在连接设置中点「管理套餐额度」查看用量和应用限额，或切换模型服务。';
