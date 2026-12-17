import { useEffect, useState } from 'react';
import { Search, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import type { SearchConfig, SearchProvider } from '../types';

const names: Record<SearchProvider, string> = {
  off: '仅用免密钥公开资料', chatgpt: 'ChatGPT 联网搜索', deepseek: 'DeepSeek', tavily: 'Tavily', bocha: '博查',
};

export function SearchSettings({ connected, hasLogin, canStore }: { connected: boolean; hasLogin: boolean; canStore: boolean }) {
  const [config, setConfig] = useState<SearchConfig>();
  const [choice, setChoice] = useState<SearchProvider>('off');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    api.getSearchConfig().then(data => {
      if (current) { setChoice(data.provider); setConfig(data); }
    }).catch(() => { if (current) { setFailed(true); setMessage('暂时无法读取搜索设置，请重新打开设置。'); } });
    return () => { current = false; };
  }, []);

  const keyed = choice !== 'off' && choice !== 'chatgpt' ? choice : undefined;
  const saved = !!(canStore && keyed && config?.configured[keyed]);
  let unavailable = '';
  if (!canStore && choice !== 'off') {
    unavailable = '此系统无法使用该搜索服务。请改选「仅用免密钥公开资料」并保存。';
  } else if (choice === 'chatgpt' && !connected) {
    unavailable = '请先连接 ChatGPT 并开启额度共享。';
  } else if (keyed && config && !(keyed in config.configured)) {
    unavailable = '当前后台还不支持 ' + names[keyed] + ' 搜索。请重启 LeafBook，再打开设置。';
  }

  async function save(remove = false) {
    if (busy || !config || unavailable) return;
    if (remove && keyed && !window.confirm('清除本机保存的' + names[keyed] + '密钥？')) return;
    setBusy(true);
    try {
      const next = remove && keyed ? await api.deleteSearchKey(keyed) : await api.updateSearch(choice, key.trim() || undefined);
      setConfig(next);
      setChoice(next.provider);
      setKey('');
      setFailed(false);
      setMessage(remove ? '已清除密钥。' : '搜索设置已保存。');
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : '保存失败，请重试。');
    } finally { setBusy(false); }
  }

  return (
    <form className="drawer-section search-settings" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label className="field-label" htmlFor="source-search-provider"><Search size={14} /> 补充搜索</label>
      <select id="source-search-provider" className="text-input" disabled={!config || busy} value={choice}
        onChange={event => { setChoice(event.target.value as SearchProvider); setKey(''); setMessage(''); }}>
        {Object.entries(names)
          .filter(([id]) => canStore ? hasLogin || id !== 'chatgpt' : id === 'off' || id === config?.provider)
          .map(([id, label]) => <option key={id} value={id} disabled={!canStore && id !== 'off'}>{label}</option>)}
      </select>
      {keyed && !unavailable && <input type="password" autoComplete="off" className="text-input" disabled={busy}
        aria-label={names[keyed] + ' 搜索密钥'} value={key} onChange={event => setKey(event.target.value)}
        placeholder={saved ? '密钥已加密保存，留空沿用' : '输入 ' + names[keyed] + ' API Key'} />}
      <p className="search-explainer">
        {unavailable || (choice === 'off'
          ? '默认不自动联网。只有你勾选“自动匹配公开资料”或点“为本章补充公开资料”时，才会用书名/章名向当前模型与维基百科、OpenAlex、arXiv 等公开库查询。'
          : choice === 'deepseek'
            ? '仅在主动匹配或补充资料时发送书名和章名。DeepSeek 按有效搜索次数计费，密钥在本机加密保存。'
            : '仅在主动匹配或补充资料时发送书名和章名。消耗所选服务的额度，密钥在本机加密保存。')}
      </p>
      <div className="search-actions">
        <button type="submit" className="secondary-btn"
          disabled={!config || busy || !!unavailable || (!!keyed && !saved && !key.trim()) || (choice === config.provider && !key.trim())}>
          保存搜索设置
        </button>
        {saved && <button type="button" className="icon-btn" aria-label="清除搜索密钥" title="清除搜索密钥"
          disabled={busy} onClick={() => void save(true)}><Trash2 size={15} /></button>}
        {message && <span className={failed ? 'search-error' : ''} role="status">{message}</span>}
      </div>
    </form>
  );
}
