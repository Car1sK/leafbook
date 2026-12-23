import { z } from 'zod';
import { uiText } from '../languages.js';
import type { AIProviderManager } from './provider.js';
import type { SettingsStore } from '../storage/settings-store.js';

const invalidService = () => uiText('请选择支持的搜索服务。', 'Choose a supported search service.');
const invalidKey = () => uiText('密钥格式不正确。', 'Invalid search API key format.');
export const keySearchSchema = z.enum(['deepseek', 'tavily', 'bocha'], { error: invalidService });
export type KeySearch = z.infer<typeof keySearchSchema>;
export const SEARCH_ENDPOINTS = {
  deepseek: 'https://api.deepseek.com/v1/tools/search',
  tavily: 'https://api.tavily.com/search',
  bocha: 'https://api.bocha.cn/v1/web-search',
} as const satisfies Record<KeySearch, string>;
export const searchUpdateSchema = z.strictObject({
  provider: z.enum(['off', 'chatgpt', ...keySearchSchema.options], { error: invalidService }),
  apiKey: z.string({ error: invalidKey }).trim()
    .min(1, { error: () => uiText('请填写搜索密钥。', 'Enter the search API key.') })
    .max(2048, { error: invalidKey }).regex(/^[!-~]+$/, { error: invalidKey }).optional(),
}, { error: () => uiText('搜索设置无效，请检查所选服务和密钥。', 'Check the selected search service and API key.') });
export type SearchUpdate = z.infer<typeof searchUpdateSchema>;
export type SearchConfig = { provider: SearchUpdate['provider']; configured: Record<KeySearch, boolean> };
export type SupplementalSearch = (query: string, signal: AbortSignal) => Promise<string[]>;

const links = z.array(z.object({ url: z.string() }));
const resultsResponse = z.object({ results: links });
const bochaResponse = z.object({
  code: z.union([z.literal(200), z.literal('200')]),
  data: z.object({ webPages: z.object({ value: links }) }),
});

function searchBody(provider: KeySearch, query: string) {
  switch (provider) {
    case 'deepseek':
      return { query: Array.from(query.trim()).slice(0, 128).join(''), count: 8, need_content: false };
    case 'tavily':
      return { query, search_depth: 'basic', max_results: 8, include_answer: false, include_raw_content: false };
    case 'bocha':
      return { query, count: 8, summary: false };
  }
}

/** Only URLs leave the adapter. A search result snippet is never accepted as source text. */
export async function requestSearchUrls(
  provider: KeySearch, key: string, query: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  try {
    const response = await fetchImpl(SEARCH_ENDPOINTS[provider], {
      method: 'POST', signal, redirect: 'error', body: JSON.stringify(searchBody(provider, query)),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    });
    if (!response.ok) {
      await response.body?.cancel();
    } else {
      const json: unknown = await response.json();
      const results = provider === 'bocha' ? bochaResponse.parse(json).data.webPages.value : resultsResponse.parse(json).results;
      return results.map(({ url }) => url).slice(0, 8);
    }
  } catch {
    // Network and parsing errors can quote the request or the upstream response.
    signal.throwIfAborted();
    throw new Error(uiText('无法获取搜索结果，请检查网络和搜索服务后重试。',
      'Could not retrieve search results. Check your connection and search service, then try again.'));
  }
  throw new Error(uiText('搜索服务暂不可用，请检查搜索密钥和可用额度。',
    'The search service is unavailable. Check your search API key and remaining quota.'));
}

// Project the effective provider without rewriting the user's saved preference.
export function availableSearch(config: SearchConfig, ai: { loginAvailable?: boolean }): SearchConfig {
  return config.provider === 'chatgpt' && ai.loginAvailable === false ? { ...config, provider: 'off' } : config;
}

export async function selectedSearch(
  settings: SettingsStore, ai: Pick<AIProviderManager, 'searchWeb'> & {loginAvailable?: boolean}, fetchImpl?: typeof fetch,
): Promise<SupplementalSearch | undefined> {
  const { provider } = availableSearch(await settings.getSearchConfig(), ai);
  if (provider === 'off') return;
  if (provider === 'chatgpt') return (query, signal) => ai.searchWeb(query, signal);
  return async (query, signal) => {
    const key = await settings.resolveSearchKey(provider);
    signal.throwIfAborted();
    return requestSearchUrls(provider, key, query, signal, fetchImpl);
  };
}
