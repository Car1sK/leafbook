import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ChevronDown, ChevronUp, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import type {
  UpdateStatus,
  UpdateAsset,
  UpdateSource,
  UpdateDownloadRequest,
} from '../../../server/src/shared/updates';
import { LOCAL_PROTOCOL } from '../../../server/src/shared/protocol';
import { requestJson } from '../lib/api';
import { t, useLanguage } from '../lib/language';
import '../styles/updates.css';

const autoKey = 'leafbook:updates-auto';
const ignoredKey = 'leafbook:updates-ignored';
const period = 2 * 60 * 60_000;
function displaySize(length: number) {
  if (length < 1024) return length + ' B';
  if (length < 1048576) return (length / 1024).toFixed(1) + ' KiB';
  return (length / 1048576).toFixed(1) + ' MiB';
}
function preference(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Use the current window only. */
  }
}

export function useAppUpdates() {
  useLanguage();
  const [auto, setAuto] = useState(() => preference(autoKey) !== 'off');
  const [ignored, setIgnored] = useState(() => preference(ignoredKey));
  const [supported, setSupported] = useState<boolean>();
  const [status, setStatus] = useState<UpdateStatus>();
  const [busy, setBusy] = useState<'check' | UpdateSource>();
  const [error, setError] = useState<{ text: () => string } | null>(null);
  const [received, setReceived] = useState(0);
  const [feedback, setFeedback] = useState<'latest' | 'downloaded' | ''>('');
  const running = useRef<AbortController | null>(null);
  const lastAttempt = useRef(0);

  const check = useCallback(async (manual: boolean) => {
    if (running.current) return;
    const task = new AbortController();
    running.current = task;
    lastAttempt.current = Date.now();
    setBusy('check');
    if (manual) {
      setError(null);
      setFeedback('');
    }
    try {
      const next = await requestJson<UpdateStatus>('/api/updates/check', {
        method: 'POST',
        headers: { 'x-leafbook-update': 'check' },
        signal: task.signal,
      });
      if (task.signal.aborted) return;
      setStatus(next);
      setError(null);
      if (manual) setFeedback(next.updateAvailable ? '' : 'latest');
    } catch {
      if (manual && !task.signal.aborted) setError({
        text: () => t('暂时连不上 GitHub。稍后再试，或直接打开发布页。', 'Can’t reach GitHub. Try again later or open the releases page.'),
      });
    } finally {
      if (running.current === task) {
        running.current = null;
        setBusy(undefined);
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    void requestJson<{ protocol?: number }>('/api/health')
      .then(async (health) => {
        if (!active) return;
        if (health.protocol !== LOCAL_PROTOCOL) {
          setSupported(false);
          return;
        }
        setSupported(true);
        const value = await requestJson<UpdateStatus>('/api/updates');
        if (!active || lastAttempt.current) return;
        lastAttempt.current = value.checkedAt ? Date.parse(value.checkedAt) : 0;
        setStatus(value);
      })
      .catch(() => {
        /* An unavailable server must not block the reader. */
      });
    return () => {
      active = false;
      running.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!auto || !supported) return;
    const whenVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastAttempt.current >= period) void check(false);
    };
    const first = window.setTimeout(whenVisible, 8000);
    const timer = window.setInterval(whenVisible, 5 * 60_000);
    document.addEventListener('visibilitychange', whenVisible);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', whenVisible);
    };
  }, [auto, check, supported]);

  useEffect(() => {
    if (busy !== 'mirror' && busy !== 'github') return;
    const controller = new AbortController();
    let timer: number;
    async function readProgress() {
      try {
        const value = await requestJson<{ received: number }>('/api/updates/progress', { signal: controller.signal });
        if (!controller.signal.aborted) setReceived(value.received);
      } catch {
        /* A transient progress failure should not cancel the download. */
      }
      if (!controller.signal.aborted) timer = window.setTimeout(readProgress, 1200);
    }
    timer = window.setTimeout(readProgress, 750);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [busy]);

  async function download(asset: UpdateAsset, source: UpdateSource) {
    if (running.current || !status?.latestVersion) return;
    const task = new AbortController();
    running.current = task;
    setReceived(0);
    setBusy(source);
    setError(null);
    setFeedback('');
    try {
      const data: UpdateDownloadRequest = { version: status.latestVersion, filename: asset.filename, source };
      const response = await fetch('/api/updates/download', {
        method: 'POST',
        headers: { 'x-leafbook-update': 'download', 'Content-Type': 'application/json' },
        signal: task.signal,
        body: JSON.stringify(data),
        redirect: 'error',
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        setError({ text: () => result?.error?.message || t('下载失败，请稍后重试。', 'Download failed. Try again later.') });
        return;
      }
      if (response.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream') throw Error();
      const file = await response.blob();
      if (task.signal.aborted || file.size !== asset.size) throw Error();
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = asset.filename;
      document.body.append(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setFeedback('downloaded');
    } catch {
      if (!task.signal.aborted) setError({
        text: () => t('下载未完成，请重试或切换下载来源。', 'Download incomplete. Try again or switch download sources.'),
      });
    } finally {
      running.current = null;
      setBusy(undefined);
    }
  }

  function setAutomatic(value: boolean) {
    save(autoKey, value ? 'on' : 'off');
    setAuto(value);
    if (value) void check(true);
    else if (busy === 'check') running.current?.abort();
  }
  const latest = status?.latestVersion;
  return {
    status,
    supported,
    received,
    busy,
    auto,
    error: error?.text() ?? '',
    feedback: feedback === 'latest'
      ? t('已是最新正式版', 'You have the latest stable release.')
      : feedback === 'downloaded'
        ? t('校验通过，已交给浏览器保存。请退出旧服务后再运行安装包。', 'Download verified and sent to your browser. Quit the current LeafBook service before running the installer.')
        : '',
    check,
    download,
    setAutomatic,
    notify: Boolean(status?.updateAvailable && latest && latest !== ignored),
    ignore: () => {
      if (latest) {
        save(ignoredKey, latest);
        setIgnored(latest);
      }
    },
    cancel: () => running.current?.abort(),
  };
}
type Updates = ReturnType<typeof useAppUpdates>;
export function UpdateNotice({ updates: u, onOpen }: { updates: Updates; onOpen: () => void }) {
  useLanguage();
  if (!u.notify && u.busy !== 'mirror' && u.busy !== 'github') return null;
  const version = u.status?.latestVersion;
  return (
    <button
      type="button"
      className="update-badge"
      onClick={onOpen}
      aria-label={t(`查看新版 ${version}`, `View update ${version}`)}
      title={t(`可更新至 LeafBook ${version}`, `Update to LeafBook ${version}`)}
    >
      {u.busy && u.busy !== 'check' ? <Loader2 className="spin" size={14} /> : <ArrowDownToLine size={14} />}
      <span>{t(`新版 ${version}`, `Update ${version}`)}</span>
    </button>
  );
}

export function UpdatePanel({ updates: u }: { updates: Updates }) {
  const language = useLanguage();
  const status = u.status;
  const available = status?.updateAvailable;
  const [expanded, setExpanded] = useState(Boolean(available || u.error || u.feedback));
  const [format, setFormat] = useState('');
  const assets = status?.assets ?? [];
  const selected = assets.find((a) => a.format === format) ?? assets[0];
  const downloading = u.busy === 'mirror' || u.busy === 'github';
  const show = expanded || downloading;
  const checkedAt = status?.checkedAt && new Date(status.checkedAt).toLocaleString(language, {
    month: language === 'en' ? 'short' : 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  useEffect(() => {
    if (available || u.error || u.feedback) setExpanded(true);
  }, [available, u.error, u.feedback]);
  if (u.supported === false)
    return (
      <div className="app-updates" role="status">
        {t('请重启 LeafBook 并刷新页面，启用伴学和版本更新。', 'Restart LeafBook and refresh this page to enable Learn by doing and software updates.')}
      </div>
    );
  if (!u.supported) return null;
  return (
    <section className="app-updates" aria-label={t('软件更新', 'Software updates')}>
      <div className="app-updates__row">
        <button type="button" className="link-btn" aria-expanded={show} onClick={() => setExpanded(!show)}>
          {available
            ? t(`版本更新 · ${status.currentVersion} → ${status.latestVersion}`, `Update · ${status.currentVersion} → ${status.latestVersion}`)
            : status
              ? t(`版本更新 · ${status.currentVersion}`, `Updates · ${status.currentVersion}`)
              : t('版本更新', 'Updates')}
          {show ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        <button
          type="button"
          className="link-btn"
          disabled={!!u.busy}
          onClick={() => {
            setExpanded(true);
            void u.check(true);
          }}
        >
          <RefreshCw size={12} className={u.busy === 'check' ? 'spin' : ''} />
          {u.busy === 'check' ? t('正在检查', 'Checking…') : t('检查更新', 'Check for updates')}
        </button>
      </div>
      {show && (
        <>
          {available && (
            <div className="app-updates__body">
              {status.summary && <p className="app-updates__summary">{status.summary}</p>}
              {selected ? (
                <>
                  <div className="app-updates__file">
                    {assets.length > 1 ? (
                      <select
                        aria-label={t('安装包格式', 'Installer format')}
                        disabled={downloading}
                        value={selected.format}
                        onChange={(e) => setFormat(e.target.value)}
                      >
                        {assets.map((a) => (
                          <option key={a.format} value={a.format}>
                            {a.format.toUpperCase()}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    <span>
                      {selected.filename} · {displaySize(selected.size)}
                    </span>
                  </div>
                  {downloading ? (
                    <div className="app-updates__row" role="status">
                      <span>
                        <Loader2 className="spin" size={13} />{' '}
                        {u.received > 0
                          ? u.received >= selected.size
                            ? t('正在校验…', 'Verifying…')
                            : t(
                                `已接收 ${displaySize(u.received)} · ${Math.floor((100 * u.received) / selected.size)}%`,
                                `Received ${displaySize(u.received)} · ${Math.floor((100 * u.received) / selected.size)}%`,
                              )
                          : u.busy === 'github'
                            ? t('正在连接 GitHub…', 'Connecting to GitHub…')
                            : t('正在连接镜像…', 'Connecting to mirror…')}
                      </span>
                      <button type="button" className="link-btn" onClick={u.cancel}>
                        {t('取消下载', 'Cancel download')}
                      </button>
                    </div>
                  ) : (
                    <div className="app-updates__actions">
                      <button
                        type="button"
                        className="primary-btn"
                        disabled={!!u.busy}
                        onClick={() => void u.download(selected, 'github')}
                      >
                        {t('官方下载', 'Official download')}
                      </button>
                      <button
                        type="button"
                        className="secondary-btn"
                        disabled={!!u.busy}
                        onClick={() => void u.download(selected, 'mirror')}
                      >
                        {t('镜像下载', 'Use mirror')}
                      </button>
                    </div>
                  )}
                  <small>
                    {t('两条线路都只下载安装包，校验通过后需手动运行。镜像由第三方 gh-proxy.com 加速。安装前请备份书库。', 'Both options download the installer only. The mirror uses the third-party service gh-proxy.com. After verification, back up your library and run the installer yourself.')}
                  </small>
                </>
              ) : (
                <p>{t('暂无可自动校验的本机安装包，请查看 GitHub 发布页。', 'No installer for this system can be verified automatically. Check the GitHub releases page.')}</p>
              )}
            </div>
          )}
          {u.error && (
            <span className="updates-error" role="alert">
              {u.error}
            </span>
          )}
          {u.feedback && <span role="status">{u.feedback}</span>}
          <label className="app-updates__auto">
            <input type="checkbox" checked={u.auto} onChange={(e) => u.setAutomatic(e.target.checked)} />
            {t('启动后自动检查 GitHub 正式版', 'Check GitHub for stable releases on startup')}
          </label>
          <div className="app-updates__row">
            <a
              className="link-btn"
              target="_blank"
              rel="noreferrer noopener"
              href={status?.githubReleaseUrl ?? 'https://github.com/Car1sK/leafbook/releases/latest'}
            >
              {t('GitHub 发布页', 'GitHub releases')} <ExternalLink size={12} />
            </a>
            {u.notify && !downloading && (
              <button type="button" className="link-btn" onClick={u.ignore}>
                {t('忽略此版本', 'Skip this version')}
              </button>
            )}
            {!u.notify && checkedAt && (
              <small>{t(`上次检查 ${checkedAt}`, `Last checked ${checkedAt}`)}</small>
            )}
          </div>
        </>
      )}
    </section>
  );
}
