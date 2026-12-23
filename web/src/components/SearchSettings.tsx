import { useEffect, useState } from 'react';
import { Search, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { t, useLanguage } from '../lib/language';
import type { SearchConfig, SearchProvider } from '../types';

export function SearchSettings({ connected, hasLogin, canStore }: { connected: boolean; hasLogin: boolean; canStore: boolean }) {
  useLanguage();
  const names: Record<SearchProvider, string> = {
    off: t('仅用免密钥公开资料', 'Public sources only (no key)'),
    chatgpt: t('ChatGPT 联网搜索', 'ChatGPT web search'),
    deepseek: 'DeepSeek', tavily: 'Tavily', bocha: t('博查', 'Bocha'),
  };
  const [config, setConfig] = useState<SearchConfig>();
  const [choice, setChoice] = useState<SearchProvider>('off');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ failed?: boolean; text: () => string } | null>(null);
  useEffect(() => {
    let current = true;
    api.getSearchConfig().then(data => {
      if (current) { setChoice(data.provider); setConfig(data); }
    }).catch(() => {
      if (current) setMessage({ failed: true, text: () => t('暂时无法读取搜索设置，请重新打开设置。', 'Could not load search settings. Reopen Settings to try again.') });
    });
    return () => { current = false; };
  }, []);

  const keyed = choice !== 'off' && choice !== 'chatgpt' ? choice : undefined;
  const saved = !!(canStore && keyed && config?.configured[keyed]);
  let unavailable = '';
  if (!canStore && choice !== 'off') {
    unavailable = t('此系统无法使用该搜索服务。请改选「仅用免密钥公开资料」并保存。', 'This service is unavailable on this system. Select “Public sources only (no key)” and save.');
  } else if (choice === 'chatgpt' && !connected) {
    unavailable = t('请先连接 ChatGPT 并开启额度共享。', 'Connect ChatGPT and enable usage sharing first.');
  } else if (keyed && config && !(keyed in config.configured)) {
    unavailable = t(`当前后台还不支持 ${names[keyed]} 搜索。请重启 LeafBook，再打开设置。`, `The running service doesn’t support ${names[keyed]} search. Restart LeafBook and reopen Settings.`);
  }

  async function save(remove = false) {
    if (busy || !config || unavailable) return;
    if (remove && keyed && !window.confirm(t(`清除本机保存的${names[keyed]}密钥？`, `Remove the saved ${names[keyed]} API key from this device?`))) return;
    setBusy(true);
    try {
      const next = remove && keyed ? await api.deleteSearchKey(keyed) : await api.updateSearch(choice, key.trim() || undefined);
      setConfig(next);
      setChoice(next.provider);
      setKey('');
      setMessage({ text: () => remove ? t('已清除密钥。', 'API key removed.') : t('搜索设置已保存。', 'Search settings saved.') });
    } catch (error) {
      setMessage({ failed: true, text: () => error instanceof Error ? error.message : t('保存失败，请重试。', 'Could not save search settings. Try again.') });
    } finally { setBusy(false); }
  }

  return (
    <form className="drawer-section search-settings" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label className="field-label" htmlFor="source-search-provider"><Search size={14} /> {t('补充搜索', 'Additional web search')}</label>
      <select id="source-search-provider" className="text-input" disabled={!config || busy} value={choice}
        onChange={event => { setChoice(event.target.value as SearchProvider); setKey(''); setMessage(null); }}>
        {Object.entries(names)
          .filter(([id]) => canStore ? hasLogin || id !== 'chatgpt' : id === 'off' || id === config?.provider)
          .map(([id, label]) => <option key={id} value={id} disabled={!canStore && id !== 'off'}>{label}</option>)}
      </select>
      {keyed && !unavailable && <input type="password" autoComplete="off" className="text-input" disabled={busy}
        aria-label={t(`${names[keyed]} 搜索密钥`, `${names[keyed]} search API key`)} value={key} onChange={event => setKey(event.target.value)}
        placeholder={saved ? t('密钥已加密保存，留空沿用', 'Leave blank to reuse the encrypted key') : t(`输入 ${names[keyed]} API Key`, `Enter your ${names[keyed]} API key`)} />}
      <p className="search-explainer">
        {unavailable || (choice === 'off'
          ? t('默认不自动联网。只有你勾选“自动匹配公开资料”或点“为本章补充公开资料”时，才会用书名/章名向当前模型与维基百科、OpenAlex、arXiv 等公开库查询。', 'Online search is off by default. LeafBook sends book or chapter titles to your model, Wikipedia, OpenAlex, arXiv and similar services only when you enable automatic matching or request public sources for a chapter.')
          : choice === 'deepseek'
            ? t('仅在主动匹配或补充资料时发送书名和章名。DeepSeek 按有效搜索次数计费，密钥在本机加密保存。', 'Book and chapter titles are sent only when you request sources. DeepSeek charges per successful search. Your key is encrypted on this device.')
            : t('仅在主动匹配或补充资料时发送书名和章名。消耗所选服务的额度，密钥在本机加密保存。', 'Book and chapter titles are sent only when you request sources. Searches count toward the selected service’s limits. Keys are encrypted on this device.'))}
      </p>
      <div className="search-actions">
        <button type="submit" className="secondary-btn"
          disabled={!config || busy || !!unavailable || (!!keyed && !saved && !key.trim()) || (choice === config.provider && !key.trim())}>
          {t('保存搜索设置', 'Save search settings')}
        </button>
        {saved && <button type="button" className="icon-btn" aria-label={t('清除搜索密钥', 'Remove search API key')} title={t('清除搜索密钥', 'Remove search API key')}
          disabled={busy} onClick={() => void save(true)}><Trash2 size={15} /></button>}
        {message && <span className={message.failed ? 'search-error' : ''} role="status">{message.text()}</span>}
      </div>
    </form>
  );
}
