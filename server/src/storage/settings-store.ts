import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { isLanguage, type Language, type LanguagePreferences } from '../shared/language.js';
import { rm } from 'node:fs/promises';
import type { CredentialEncryption } from '../shared/account.js';
import { CREDENTIAL_SUPPORT_MESSAGE, UNSUPPORTED_CREDENTIALS } from '../security/platform-crypto.js';
import {
  DEFAULT_API_BASE_URL, DEFAULT_API_MODEL, isLocalOllamaUrl, localOllamaBaseUrl,
  normalizeBaseUrl, tryNormalizeBaseUrl,
} from '../shared/model-connection.js';
import { normalizeProxyUrl } from '../http/proxy.js';
import type { ApiKeyPublicConfig, AppSettings, ProviderMode, ProxyMode } from '../types.js';
import { atomicWriteJson, readJsonFile } from './atomic-fs.js';
import { SEARCH_ENDPOINTS, searchUpdateSchema, type KeySearch, type SearchConfig, type SearchUpdate } from '../ai/web-search.js';

export { DEFAULT_API_BASE_URL, DEFAULT_API_MODEL, normalizeBaseUrl } from '../shared/model-connection.js';

type SearchState = {
  provider: SearchConfig['provider'];
  keys: Partial<Record<KeySearch, { encryptedBy: string; ciphertext: string }>>;
};

function publicSearch({ provider, keys }: SearchState): SearchConfig {
  return { provider, configured: { deepseek: !!keys.deepseek, tavily: !!keys.tavily, bocha: !!keys.bocha } };
}

interface EncryptedApiKeyEnvelope {
  version: 1;
  provider: string;
  ciphertext: string;
  keyHint: string;
  boundBaseUrl: string;
  savedAt: string;
}

interface EncryptedApiKeyPayload {
  version: 1;
  apiKey: string;
  boundBaseUrl: string;
  savedAt: string;
}

export interface ResolvedApiKeyCredentials {
  apiKey?: string;
  baseUrl: string;
  model: string;
}

export interface ApiKeyConfigInput extends ResolvedApiKeyCredentials {
  localOllama?: boolean;
}

function checkLocalOllama(baseUrl: string, apiKey?: string) {
  const local = localOllamaBaseUrl(baseUrl);
  if (!local || apiKey?.trim()) {
    throw new Error('免密连接仅限本机 Ollama 预设，请重新选择预设并留空 API Key。');
  }
  return local;
}

export function makeKeyHint(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

function defaultSettings(): AppSettings {
  return {
    version: 1,
    providerMode: 'chatgpt',
    chatgptModel: '',
    apiBaseUrl: DEFAULT_API_BASE_URL,
    apiKeyModel: DEFAULT_API_MODEL,
    proxyMode: 'system',
    proxyUrl: '',
  };
}

type StoredSettings = AppSettings & {
  proxyAuth?: { provider: string; ciphertext: string };
  migrationWarning?: string;
};

function cleanSettings({ proxyAuth, migrationWarning, ...settings }: StoredSettings): AppSettings {
  return settings;
}

export class SettingsStore {
  #connectionRevision = 0;
  #language: LanguagePreferences = { uiLanguage: 'zh-CN', defaultExplanationLanguage: 'interface', systemLanguage: 'zh-CN' };

  get languages(): Readonly<LanguagePreferences> { return this.#language; }

  // Resolve this before opening the example. An older preferences file or library
  // without language choices must not switch a returning reader to English.
  async initializeLanguages(os: Language, hasLibrary: boolean) {
    const fresh = !hasLibrary && !existsSync(this.#settingsPath);
    if (fresh) await this.updateSettings({ uiLanguage: 'system' });
    const settings = await this.getSettings();
    this.#language = {
      uiLanguage: settings.uiLanguage ?? 'zh-CN',
      defaultExplanationLanguage: settings.defaultExplanationLanguage ?? 'interface',
      systemLanguage: os,
    };
  }
  get connectionRevision() { return this.#connectionRevision; }
  get secretDir() { return dirname(this.#settingsPath); }

  readonly #settingsPath: string;
  readonly #apiKeyPath: string;
  readonly #searchPath: string;
  readonly #encryption: CredentialEncryption;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(directory: string, encryption: CredentialEncryption) {
    this.#settingsPath = join(directory, 'settings.json');
    this.#apiKeyPath = join(directory, 'api-key.enc.json');
    this.#searchPath = join(directory, 'search.enc.json');
    this.#encryption = encryption;
  }

  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async #encryptCredential(payload: object, label: string) {
    if (this.#encryption.id === UNSUPPORTED_CREDENTIALS) throw new Error(CREDENTIAL_SUPPORT_MESSAGE);
    try {
      if (!await this.#encryption.isAvailable()) throw new Error();
      const encrypted = await this.#encryption.encrypt(JSON.stringify(payload));
      return Buffer.from(encrypted).toString('base64');
    } catch {
      throw new Error('无法加密' + label + '，请检查系统加密服务后重试。');
    }
  }

  async #encryptProxy(url: string): Promise<NonNullable<StoredSettings['proxyAuth']>> {
    const ciphertext = await this.#encryptCredential({ proxyUrl: url }, '代理认证信息');
    return { provider: this.#encryption.id, ciphertext };
  }

  // Only configure the network dispatcher with credentials. Reading, changing themes
  // and opening the settings panel must not depend on decrypting the proxy.
  async resolveProxy() {
    return this.#enqueue(async (): Promise<{proxyMode: ProxyMode; proxyUrl: string; warning?: string}> => {
      const settings = await this.#readSettingsUnsafe();
      const proxyMode = settings.proxyMode ?? 'system';
      const proxyUrl = settings.proxyUrl ?? '';
      if (settings.migrationWarning) return { proxyMode, proxyUrl, warning: settings.migrationWarning };
      if (proxyMode !== 'custom' || !proxyUrl || !settings.proxyAuth) return {proxyMode, proxyUrl};
      try {
        const stored = settings.proxyAuth;
        if (stored.provider !== this.#encryption.id) throw new Error();
        const payload = JSON.parse(await this.#encryption.decrypt(Buffer.from(stored.ciphertext, 'base64')));
        const url = normalizeProxyUrl(payload.proxyUrl);
        if (new URL(url).origin !== proxyUrl) throw new Error();
        return Object.defineProperty({proxyMode, proxyUrl}, 'proxyUrl', { value: url, enumerable: false });
      } catch {
        return { proxyMode, proxyUrl, warning: '代理认证信息无法读取。已保留代理地址，请重新填写认证信息或切换连接方式。' };
      }
    });
  }

  async #readSettingsUnsafe(): Promise<StoredSettings> {
    const raw = await readJsonFile<Partial<StoredSettings>>(this.#settingsPath).catch(error => {
      // JSON parse errors can quote parts of a legacy URL in the startup log.
      if (error instanceof SyntaxError) throw new Error('设置文件格式有误，请检查 settings.json。');
      throw error;
    });
    const defaults = defaultSettings();
    if (!raw || typeof raw !== 'object') return defaults;
    const proxyMode: ProxyMode =
      raw.proxyMode === 'custom' || raw.proxyMode === 'direct' || raw.proxyMode === 'system'
        ? raw.proxyMode
        : 'system';
    const url = typeof raw.proxyUrl === 'string' && raw.proxyUrl.trim() ? normalizeProxyUrl(raw.proxyUrl) : '';
    const settings: StoredSettings = {
      version: 1,
      providerMode: raw.providerMode === 'api-key' ? 'api-key' : 'chatgpt',
      chatgptModel: typeof raw.chatgptModel === 'string' ? raw.chatgptModel : defaults.chatgptModel,
      apiBaseUrl: typeof raw.apiBaseUrl === 'string' && raw.apiBaseUrl.trim() ? raw.apiBaseUrl : defaults.apiBaseUrl,
      apiKeyModel: typeof raw.apiKeyModel === 'string' && raw.apiKeyModel.trim() ? raw.apiKeyModel : defaults.apiKeyModel,
      ...(raw.localOllama === true ? { localOllama: true } : {}),
      ...(typeof raw.theme === 'string' ? { theme: raw.theme } : {}),
      ...(raw.uiLanguage === 'system' || isLanguage(raw.uiLanguage) ? { uiLanguage: raw.uiLanguage } : {}),
      ...(raw.defaultExplanationLanguage === 'interface' || isLanguage(raw.defaultExplanationLanguage)
        ? { defaultExplanationLanguage: raw.defaultExplanationLanguage } : {}),
      proxyMode,
      proxyUrl: url ? new URL(url).origin : '',
      ...(raw.proxyAuth ? { proxyAuth: raw.proxyAuth } : {}),
    };
    if (url && url !== settings.proxyUrl) {
      // Legacy settings may include credentials even when another proxy mode is active.
      try {
        settings.proxyAuth = await this.#encryptProxy(url);
        await atomicWriteJson(this.#settingsPath, settings);
      } catch {
        // Keep the original file intact until it can be migrated or explicitly replaced.
        settings.migrationWarning = '暂时无法加密旧代理认证信息。请恢复系统加密服务，或重新填写代理地址。';
      }
    }
    return settings;
  }

  async #readSearch(): Promise<SearchState> {
    const state = await readJsonFile<SearchState>(this.#searchPath);
    if (!state) return { provider: 'off', keys: {} };
    if (!searchUpdateSchema.shape.provider.safeParse(state.provider).success || !state.keys) {
      throw new Error('搜索设置无法读取，请重新配置搜索服务。');
    }
    return state;
  }

  getSearchConfig(): Promise<SearchConfig> {
    return this.#enqueue(async () => publicSearch(await this.#readSearch()));
  }

  updateSearch({ provider, apiKey }: SearchUpdate): Promise<SearchConfig> {
    return this.#enqueue(async () => {
      const state = await this.#readSearch();
      if (provider !== 'off' && provider !== 'chatgpt') {
        if (apiKey) {
          const ciphertext = await this.#encryptCredential({ endpoint: SEARCH_ENDPOINTS[provider], apiKey }, '搜索密钥');
          state.keys[provider] = { encryptedBy: this.#encryption.id, ciphertext };
        }
        if (!state.keys[provider]) throw new Error('请先填写该搜索服务的密钥。');
      }
      state.provider = provider;
      await atomicWriteJson(this.#searchPath, state);
      return publicSearch(state);
    });
  }

  deleteSearchKey(provider: KeySearch): Promise<SearchConfig> {
    return this.#enqueue(async () => {
      const state = await this.#readSearch();
      delete state.keys[provider];
      if (state.provider === provider) state.provider = 'off';
      await atomicWriteJson(this.#searchPath, state);
      return publicSearch(state);
    });
  }

  resolveSearchKey(provider: KeySearch): Promise<string> {
    return this.#enqueue(async () => {
      const state = await this.#readSearch();
      const stored = state.keys[provider];
      if (state.provider !== provider || !stored || stored.encryptedBy !== this.#encryption.id) {
        throw new Error('请重新检查该搜索服务的密钥。');
      }
      try {
        const payload = JSON.parse(await this.#encryption.decrypt(Buffer.from(stored.ciphertext, 'base64')));
        if (payload.endpoint === SEARCH_ENDPOINTS[provider] && typeof payload.apiKey === 'string' && payload.apiKey) {
          return payload.apiKey as string;
        }
      } catch {
        throw new Error('无法解密搜索密钥，请重新保存。');
      }
      throw new Error('密钥与搜索服务不匹配，请重新保存。');
    });
  }

  async getSettings(): Promise<AppSettings> {
    return this.#enqueue(async () => cleanSettings(await this.#readSettingsUnsafe()));
  }

  async updateSettings(
    patch: Partial<{
      providerMode: ProviderMode;
      chatgptModel: string;
      apiBaseUrl: string;
      apiKeyModel: string;
      theme: string;
      uiLanguage: NonNullable<LanguagePreferences['uiLanguage']>;
      defaultExplanationLanguage: NonNullable<LanguagePreferences['defaultExplanationLanguage']>;
      proxyMode: ProxyMode;
      proxyUrl: string;
    }>,
  ): Promise<AppSettings> {
    return this.#enqueue(async () => {
      const current = await this.#readSettingsUnsafe();
      const supplied = patch.proxyUrl?.trim();
      if (current.migrationWarning && !supplied) throw new Error(current.migrationWarning);
      const url = supplied ? normalizeProxyUrl(supplied) : current.proxyUrl;
      const nextProxyUrl = url ? new URL(url).origin : '';
      const nextProxyMode = patch.proxyMode ?? current.proxyMode ?? 'system';
      if (nextProxyMode === 'custom' && !nextProxyUrl) {
        throw new Error('选择自定义代理时请填写代理地址，例如 http://127.0.0.1:7890');
      }
      const next: StoredSettings = {
        ...current,
        ...(patch.providerMode !== undefined ? { providerMode: patch.providerMode } : {}),
        ...(patch.chatgptModel !== undefined ? { chatgptModel: patch.chatgptModel.trim() } : {}),
        ...(patch.apiBaseUrl !== undefined ? { apiBaseUrl: normalizeBaseUrl(patch.apiBaseUrl) } : {}),
        ...(patch.apiKeyModel !== undefined ? { apiKeyModel: patch.apiKeyModel.trim() } : {}),
        ...(patch.theme !== undefined ? { theme: patch.theme } : {}),
        ...(patch.uiLanguage !== undefined ? { uiLanguage: patch.uiLanguage } : {}),
        ...(patch.defaultExplanationLanguage !== undefined ? { defaultExplanationLanguage: patch.defaultExplanationLanguage } : {}),
        proxyMode: nextProxyMode,
        proxyUrl: nextProxyUrl,
      };
      delete next.migrationWarning;
      if (next.apiBaseUrl !== current.apiBaseUrl) delete next.localOllama;
      if (url && url !== nextProxyUrl) {
        next.proxyAuth = await this.#encryptProxy(url);
      } else if (nextProxyUrl !== current.proxyUrl || (supplied && nextProxyMode === 'custom')) {
        delete next.proxyAuth;
      }
      // Persist the origin and its encrypted authentication in the same atomic replacement.
      await atomicWriteJson(this.#settingsPath, next);
      this.#language = {
        systemLanguage: this.#language.systemLanguage,
        uiLanguage: next.uiLanguage ?? 'zh-CN',
        defaultExplanationLanguage: next.defaultExplanationLanguage ?? 'interface',
      };
      if (next.providerMode !== current.providerMode || next.apiBaseUrl !== current.apiBaseUrl ||
          next.apiKeyModel !== current.apiKeyModel || next.chatgptModel !== current.chatgptModel) this.#connectionRevision++;
      return cleanSettings(next);
    });
  }

  async saveApiKeyConfig(input: ApiKeyConfigInput): Promise<ApiKeyPublicConfig> {
    return this.#enqueue(async () => {
      const normalizedBaseUrl = input.localOllama
        ? checkLocalOllama(input.baseUrl, input.apiKey)
        : normalizeBaseUrl(input.baseUrl);
      const model = input.model.trim();
      if (!model) throw new Error('请填写要使用的模型名称。');

      const current = await this.#readSettingsUnsafe();
      if (current.migrationWarning) throw new Error(current.migrationWarning);
      const trimmedKey = input.apiKey?.trim();
      if (trimmedKey) {
        const payload: EncryptedApiKeyPayload = {
          version: 1,
          apiKey: trimmedKey,
          boundBaseUrl: normalizedBaseUrl,
          savedAt: new Date().toISOString(),
        };
        const envelope: EncryptedApiKeyEnvelope = {
          version: 1,
          provider: this.#encryption.id,
          ciphertext: await this.#encryptCredential(payload, '模型密钥'),
          keyHint: makeKeyHint(trimmedKey),
          boundBaseUrl: normalizedBaseUrl,
          savedAt: payload.savedAt,
        };
        await atomicWriteJson(this.#apiKeyPath, envelope);
      } else if (!input.localOllama) {
        await this.#savedKeyUnsafe(normalizedBaseUrl);
      }

      const nextSettings: AppSettings = {
        ...current,
        apiBaseUrl: normalizedBaseUrl,
        apiKeyModel: model,
        localOllama: input.localOllama || undefined,
      };
      await atomicWriteJson(this.#settingsPath, nextSettings);
      this.#connectionRevision++;
      return this.#getApiKeyPublicUnsafe(nextSettings);
    });
  }

  async deleteApiKey(): Promise<ApiKeyPublicConfig> {
    return this.#enqueue(async () => {
      await rm(this.#apiKeyPath, { force: true });
      this.#connectionRevision++;
      const current = await this.#readSettingsUnsafe();
      return this.#getApiKeyPublicUnsafe(current);
    });
  }

  async getApiKeyPublicConfig(): Promise<ApiKeyPublicConfig> {
    return this.#enqueue(async () => {
      const settings = await this.#readSettingsUnsafe();
      return this.#getApiKeyPublicUnsafe(settings);
    });
  }

  async #getApiKeyPublicUnsafe(settings: AppSettings): Promise<ApiKeyPublicConfig> {
    const envelope = await readJsonFile<EncryptedApiKeyEnvelope>(this.#apiKeyPath);
    const configured = envelope?.version === 1 && typeof envelope.ciphertext === 'string' && !!envelope.ciphertext;
    // Older versions could bind a key to the full endpoint. Never normalize
    // the encrypted binding to make it match a different destination.
    const baseUrl = tryNormalizeBaseUrl(settings.apiBaseUrl);
    return {
      ...(settings.localOllama && isLocalOllamaUrl(settings.apiBaseUrl) ? { localOllama: true } : {}),
      configured,
      ...(configured ? { keyHint: envelope.keyHint, boundBaseUrl: envelope.boundBaseUrl } : {}),
      baseUrl: baseUrl ?? '',
      keyMatchesBaseUrl: configured && !!baseUrl && envelope.boundBaseUrl === baseUrl,
      model: settings.apiKeyModel,
    };
  }

  /**
   * Decrypts the saved API key and verifies it is bound to the exact configured baseUrl.
   * Never expose the returned apiKey outside the backend server process.
   */
  async resolveApiKeyCredentials(override?: Partial<ApiKeyConfigInput>): Promise<ResolvedApiKeyCredentials> {
    return this.#enqueue(async () => {
      const settings = await this.#readSettingsUnsafe();
      const raw = override?.baseUrl ?? settings.apiBaseUrl;
      const baseUrl = normalizeBaseUrl(raw);
      const model = (override?.model ?? settings.apiKeyModel).trim();
      const local = override?.localOllama ?? (settings.localOllama && baseUrl === settings.apiBaseUrl);
      if (local) {
        return { baseUrl: checkLocalOllama(raw, override?.apiKey), model };
      }
      const apiKey = override?.apiKey?.trim() || await this.#savedKeyUnsafe(baseUrl);
      return { apiKey, baseUrl, model };
    });
  }

  async #savedKeyUnsafe(baseUrl: string): Promise<string> {
    const envelope = await readJsonFile<EncryptedApiKeyEnvelope>(this.#apiKeyPath);
    if (!envelope || envelope.version !== 1 || typeof envelope.ciphertext !== 'string' || !envelope.ciphertext) {
      throw new Error('尚未保存自定义 API Key，请先在设置中填入 API Key。');
    }
    const mismatch = '已保存的 API Key 与当前接口地址不一致，请重新输入新地址对应的 API Key。';
    if (envelope.boundBaseUrl !== baseUrl) throw new Error(mismatch);
    if (envelope.provider !== this.#encryption.id) {
      throw new Error('API Key 加密提供方不匹配，请重新保存 API Key。');
    }
    if (!await this.#encryption.isAvailable()) {
      throw new Error('系统凭据加密服务不可用，无法解密已保存的 API Key。');
    }
    let payload: EncryptedApiKeyPayload;
    try {
      const plain = await this.#encryption.decrypt(Buffer.from(envelope.ciphertext, 'base64'));
      payload = JSON.parse(plain) as EncryptedApiKeyPayload;
    } catch {
      throw new Error('无法解密已保存的 API Key，请重新输入并保存。');
    }
    if (!payload || payload.version !== 1 || typeof payload.apiKey !== 'string' || !payload.apiKey.trim()) {
      throw new Error('已保存的 API Key 数据已损坏，请重新保存。');
    }
    if (payload.boundBaseUrl !== baseUrl) throw new Error(mismatch);
    return payload.apiKey;
  }
}
