import { useRef, useState } from 'react';
import { ArrowUpFromLine, Download, Loader2 } from 'lucide-react';
import { api } from '../lib/api';
import { t, useLanguage } from '../lib/language';
import type { PublicSettingsResponse } from '../types';

interface Props {
  settings: PublicSettingsResponse;
  onInstalled: (settings: PublicSettingsResponse) => void;
  onActivate: () => void;
  switching: boolean;
}

export function LoginSetup({ settings, onInstalled, onActivate, switching }: Props) {
  const language = useLanguage();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: () => string } | null>(null);
  const release = settings.chatgpt.installer;
  async function install(file?: File) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = file ? await api.installChatGPT(file) : await api.reactivateChatGPT();
      if (!next?.chatgpt.available) {
        setError({ text: () => t('安装未完成，请重新打开设置查看。', 'Installation is incomplete. Reopen Settings to check.') });
        return;
      }
      onInstalled(next);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      setError({ text: () => message || t('安装失败，请选择当前版本的登录组件。', 'Installation failed. Choose the sign-in component for this LeafBook version.') });
    } finally {
      setBusy(false);
    }
  }
  if (settings.supportsCredentialStorage === false) {
    return (
      <div className="note-box">
        {t('当前系统不支持保存账号凭据。可在 Windows 或 macOS 使用 ChatGPT 登录，也可在此电脑使用本机 Ollama。', 'This system can’t store credentials. Sign in to ChatGPT on Windows or macOS, or use local Ollama on this computer.')}
      </div>
    );
  }
  if (settings.chatgpt.available) {
    return (
      <section className="drawer-section">
        <h3>{t('登录组件已安装', 'Sign-in component installed')}</h3>
        <p className="login-note">{t('当前模型连接仍然保留。切换后可登录或选取已有账号。', 'Your current model connection is saved. Switch to ChatGPT to sign in or choose an existing account.')}</p>
        <button type="button" className="primary-btn" disabled={switching} onClick={onActivate}>
          {t('切换到 ChatGPT', 'Switch to ChatGPT')}
        </button>
      </section>
    );
  }
  if (!release) return <div className="note-box">{t('请先更新并重启 LeafBook，再安装登录组件。', 'Update and restart LeafBook before installing the sign-in component.')}</div>;
  const license = (
    <a href={release.licenseUrl} target="_blank" rel="noopener noreferrer">
      {t('许可允许的非商业用途', 'noncommercial use as permitted by the license')}
    </a>
  );

  return (
    <section className="drawer-section">
      <h3>{t('安装 ChatGPT 登录组件', 'Install ChatGPT sign-in')}</h3>
      <p className="login-note">
        {release.state === 'invalid' && t('已有组件与当前版本不匹配，已停用，请重新下载当前版本。', 'The installed component is incompatible and has been disabled. Download the matching version. ')}
        {release.state === 'disabled' && t('本机已安装组件，目前处于停用状态。', 'The component is installed but disabled. ')}
        {language === 'en'
          ? <>This optional public component is for {license} only. Once signed in, you’ll use your ChatGPT plan allowance to generate content.</>
          : <>这是公开的可选组件，仅限{license}。登录后生成内容会消耗你的 ChatGPT 套餐额度。</>}
      </p>
      {release.state === 'disabled' && (
        <button type="button" className="primary-btn" disabled={busy} onClick={() => void install()}>
          {t('重新启用本机组件', 'Re-enable component')}
        </button>
      )}
      <ol className="login-steps">
        <li>
          <a className="secondary-btn" href={release.downloadUrl} target="_blank" rel="noopener noreferrer">
            <Download size={14} /> {t('下载组件', 'Download component')}
          </a>
          <p>{t('前往 GitHub 公开组件页，点击右上角「Download raw file」下载原文件（请勿按 Ctrl+S 保存网页）。', 'On GitHub, click “Download raw file” at the top right. Ctrl+S saves the web page instead.')}</p>
        </li>
        <li>
          <input
            hidden
            ref={input}
            type="file"
            accept=".sb-login,.txt"
            aria-label={t('选择登录组件文件', 'Choose the sign-in component file')}
            onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void install(file);
            }}
          />
          <button type="button" className="primary-btn" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? <Loader2 size={14} className="spin" /> : <ArrowUpFromLine size={14} />}
            {busy ? t('正在校验…', 'Verifying…') : t('选择文件并安装', 'Choose file and install')}
          </button>
          <p>
            {language === 'en'
              ? <>Select <code>{release.filename}</code>, even if your browser added .txt. It’s ready to use after verification. No restart needed.</>
              : <>选择刚下载的 <code>{release.filename}</code>（浏览器自动加上 .txt 后缀也可直接选择）。校验通过后即刻生效，无需重启。</>}
          </p>
        </li>
      </ol>
      {error && (
        <div role="alert" className="note-box is-error">
          {error.text()}
        </div>
      )}
    </section>
  );
}
