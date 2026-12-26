import { useEffect, useRef, useState } from 'react';
import { BookOpen, ExternalLink, Search, X } from 'lucide-react';
import { companionApi, type SourceChoice } from '../lib/companion';
import { t, useLanguage } from '../lib/language';
import type { CompanionSource } from '../../../server/src/shared/companion';

type Props = {
  busy: boolean;
  method?: string;
  target?: string;
  onPending?: (active: boolean) => void;
  onChoice?: (id?: string) => void;
  onVerify?: (id: string) => void;
  cancelVerification?: () => void;
};

export function Reference({ source, method }: { source: CompanionSource; method?: string }) {
  const label = method && method === source.title ? new URL(source.url).hostname : source.title;
  return (
    <div className="companion-reference">
      <small>{method ? t('方法参考', 'Method reference') : t('核对原文', 'Passage checked')}</small>
      <a href={source.url} target="_blank" rel="noopener noreferrer">
        {label} <ExternalLink size={13} />
      </a>
      <small>{source.excerpt}</small>
    </div>
  );
}

export function CompanionSources({ busy, method, target, onPending, onChoice, onVerify, cancelVerification }: Props) {
  useLanguage();
  const [query, setQuery] = useState(() => {
    // An editor can review and change the public term before any network access.
    const name = method?.split(' · ').at(-1) ?? '';
    return name
      .replace(/[^\p{L}\p{M}\p{N} .+#()（）_-]/gu, ' ')
      .trim()
      .slice(0, 90);
  });
  const [sources, setSources] = useState<SourceChoice[]>();
  const [selection, setSelection] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const source = sources?.find((s) => s.id === selection);
  const request = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [],
  );
  const disabled = busy || loading;
  function choose(id?: string) {
    setSelection(id);
    onChoice?.(id);
  }
  async function search() {
    if (request.current || disabled) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    onPending?.(true);
    setError('');
    choose(undefined);
    setSources(undefined);
    try {
      const result = await companionApi.references(query.trim(), controller.signal);
      if (!controller.signal.aborted) setSources(result.sources);
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : t('暂时无法查找资料。', 'Source search is unavailable.'));
    } finally {
      if (request.current === controller) {
        setLoading(false);
        onPending?.(false);
        request.current = null;
      }
    }
  }
  return (
    <details>
      <summary>
        <BookOpen size={15} />
        <span>{method ? t('查找方法出处', 'Find a source') : t('公开资料', 'Public sources')}</span>
        <small>{source?.title ?? t('可选联网查找', 'Optional web lookup')}</small>
      </summary>
      <div className="companion-details">
        <small>
          {t(
            '查找时只用下方关键词访问公开资料和已启用的搜索服务。请勿填写项目名称或私人信息。',
            'Only these keywords go to public sources and enabled search services. Omit project names and personal details.',
          )}
        </small>
        <form
          className="companion-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) void search();
          }}
        >
          <input
            className="text-input"
            aria-label={t('公开检索词', 'Public search terms')}
            value={query}
            disabled={disabled}
            maxLength={90}
            placeholder={t('只填方法名或通用词', 'Use a method name or general terms')}
            onChange={(e) => {
              setQuery(e.target.value);
              setSources(undefined);
              choose(undefined);
              setError('');
            }}
          />
          <button type="submit" className="secondary-btn" disabled={disabled || !query.trim()}>
            <Search size={14} />
            {t('查找资料', 'Find sources')}
          </button>
        </form>
        {sources?.length === 0 && (
          <small role="status">
            {t(
              '暂时没找到可用的出处。可以换个通用词，或直接用当前材料。',
              'No usable sources found. Try other terms or continue with your selection.',
            )}
          </small>
        )}
        {sources?.map((item) => (
          <div key={item.id} className="companion-source-choice">
            <div className="companion-row">
              <label className="companion-option">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={selection === item.id}
                  onChange={(e) => choose(e.target.checked ? item.id : undefined)}
                />
                {item.title}
              </label>
              <a target="_blank" rel="noopener noreferrer" href={item.url}>
                {t('原文', 'Open')} <ExternalLink size={12} />
              </a>
            </div>
            <small>{item.excerpt}</small>
          </div>
        ))}
        {loading && (
          <button type="button" className="link-btn" onClick={() => request.current?.abort()}>
            <X size={13} />
            {t('停止查找', 'Stop search')}
          </button>
        )}
        {error && (
          <span role="alert" className="companion-error">
            {error}
          </span>
        )}
        {method && source && onVerify && (
          <div className="companion-row">
            <small>
              {t(
                `将方法名、用途和选中的资料摘录发给 ${target}，不附带对话或记忆。`,
                `Send the method, use and selected passage to ${target}. No chat or memory included.`,
              )}
            </small>
            <button
              type="button"
              className="secondary-btn"
              disabled={disabled && !cancelVerification}
              onClick={cancelVerification ?? (() => onVerify(source.id))}
            >
              {cancelVerification ? t('停止核对', 'Stop checking') : t('核对这份资料', 'Check this source')}
            </button>
          </div>
        )}
      </div>
    </details>
  );
}
