import { useRef, useState } from 'react';
import { ArrowUpFromLine, Download, Loader2 } from 'lucide-react';
import { api } from '../lib/api';
import type { PublicSettingsResponse } from '../types';

interface Props {
  settings: PublicSettingsResponse;
  onInstalled: (settings: PublicSettingsResponse) => void;
  onActivate: () => void;
  switching: boolean;
}

export function LoginSetup({ settings, onInstalled, onActivate, switching }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const release = settings.chatgpt.installer;
  async function install(file?: File) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const next = file ? await api.installChatGPT(file) : await api.reactivateChatGPT();
      if (!next?.chatgpt.available) throw new Error('安装未完成，请重新打开设置查看。');
      onInstalled(next);
    } catch (error) {
      setError(error instanceof Error ? error.message : '安装失败，请选择当前版本的登录组件。');
    } finally {
      setBusy(false);
    }
  }
  if (settings.supportsCredentialStorage === false) {
    return (
      <div className="note-box">
        当前系统不支持保存账号凭据。可在 Windows 或 macOS 使用 ChatGPT 登录，也可在此电脑使用本机 Ollama。
      </div>
    );
  }
  if (settings.chatgpt.available) {
    return (
      <section className="drawer-section">
        <h3>登录组件已安装</h3>
        <p className="login-note">当前模型连接仍然保留。切换后可登录或选取已有账号。</p>
        <button type="button" className="primary-btn" disabled={switching} onClick={onActivate}>
          切换到 ChatGPT
        </button>
      </section>
    );
  }
  if (!release) return <div className="note-box">请先更新并重启 LeafBook，再安装登录组件。</div>;

  return (
    <section className="drawer-section">
      <h3>安装 ChatGPT 登录组件</h3>
      <p className="login-note">
        {release.state === 'invalid' && '已有组件与当前版本不匹配，已停用，请重新下载当前版本。'}
        {release.state === 'disabled' && '本机已安装组件，目前处于停用状态。'}
        这是公开的可选组件，仅限
        <a href={release.licenseUrl} target="_blank" rel="noopener noreferrer">
          许可允许的非商业用途
        </a>
        。登录后生成内容会消耗你的 ChatGPT 套餐额度。
      </p>
      {release.state === 'disabled' && (
        <button type="button" className="primary-btn" disabled={busy} onClick={() => void install()}>
          重新启用本机组件
        </button>
      )}
      <ol className="login-steps">
        <li>
          <a className="secondary-btn" href={release.downloadUrl} target="_blank" rel="noopener noreferrer">
            <Download size={14} /> 下载组件
          </a>
          <p>前往 GitHub 公开组件页，点击右上角「Download raw file」下载原文件（请勿按 Ctrl+S 保存网页）。</p>
        </li>
        <li>
          <input
            hidden
            ref={input}
            type="file"
            accept=".sb-login,.txt"
            aria-label="选择登录组件文件"
            onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void install(file);
            }}
          />
          <button type="button" className="primary-btn" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? <Loader2 size={14} className="spin" /> : <ArrowUpFromLine size={14} />}
            {busy ? '正在校验…' : '选择文件并安装'}
          </button>
          <p>
            选择刚下载的 <code>{release.filename}</code>（浏览器自动加上 .txt 后缀也可直接选择）。校验通过后即刻生效，无需重启。
          </p>
        </li>
      </ol>
      {error && (
        <div role="alert" className="note-box is-error">
          {error}
        </div>
      )}
    </section>
  );
}
