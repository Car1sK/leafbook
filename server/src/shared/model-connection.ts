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

type Message = (zh: string, en: string) => string;
const defaultMessage: Message = zh => zh;

export function normalizeBaseUrl(raw: string, message = defaultMessage): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(message('API 地址不能为空。', 'Enter the API base URL.'));
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(message('请输入完整的接口地址，例如 https://api.openai.com/v1。', 'Enter a complete URL such as https://api.openai.com/v1.'));
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(message('API 地址仅支持 http:// 或 https:// 协议。', 'The API URL must start with http:// or https://.'));
  }
  if (parsed.username || parsed.password || /[?#]/.test(trimmed)) {
    throw new Error(message('接口地址不能包含登录信息、参数或片段。', 'Remove credentials, query parameters and fragments from the URL.'));
  }
  const path = parsed.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '').replace(/\/+$/, '');
  if (path.endsWith('/chat/completions')) throw new Error(message('接口地址中重复填写了 /chat/completions。', 'The URL contains /chat/completions twice.'));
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

export function emptyModelListMessage(localOllama: boolean, message = defaultMessage) {
  return localOllama
    ? message('本机 Ollama 还没有可用模型。请先下载模型，再拉取模型列表。', 'No local Ollama models found. Download a model, then fetch the list again.')
    : message('服务未返回可用模型。请检查模型权限，或手动填写模型名称。', 'No models returned. Check your access or enter a model name manually.');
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

export const CHATGPT_LIMIT_EN = 'You’ve reached the sharing limit for this ChatGPT account. Open Manage usage in Settings or switch providers.';

export function isPlanLimit(text?: string | null, code?: string) {
  return code === 'subscription_sharing_usage_limit_exceeded' || text === CHATGPT_LIMIT_MESSAGE || text === CHATGPT_LIMIT_EN;
}
export const CHATGPT_LIMIT_MESSAGE = '当前 ChatGPT 账号的共享额度已用完。请在连接设置中点「管理套餐额度」查看用量和应用限额，或切换模型服务。';
