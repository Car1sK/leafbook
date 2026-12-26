import { useEffect, useRef, useState } from 'react';
import { LoginSetup } from './LoginSetup';
import { Check, ExternalLink, Globe, KeyRound, Loader2, RefreshCw, Trash2, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { t, useLanguage } from '../lib/language';
import {
  CHATGPT_LIMIT_MESSAGE, CHATGPT_LIMIT_EN, isPlanLimit, DEFAULT_API_BASE_URL, DEFAULT_API_MODEL, emptyModelListMessage,
  hasModelConfig, LOCAL_OLLAMA_URL, localOllamaBaseUrl, normalizeBaseUrl, tryNormalizeBaseUrl,
} from '../../../server/src/shared/model-connection';
import { LanguageSettings } from './LanguageControls';
import { UpdatePanel, type useAppUpdates } from './Updates';
import { SearchSettings } from './SearchSettings';
import { useEscapeStack } from '../lib/useEscapeStack';
import {
  THEME_OPTIONS,
  type ChatGPTModel,
  type ProviderMode,
  type ProxyMode,
  type PublicSettingsResponse,
  type ThemeId,
} from '../types';

interface SettingsDrawerProps {
  updates?: ReturnType<typeof useAppUpdates>;
  open: boolean;
  settings: PublicSettingsResponse | null;
  theme: ThemeId;
  onThemeChange: (theme: ThemeId) => void;
  onSettingsChange: (next: PublicSettingsResponse) => void;
  onClose: () => void;
}

type SettingsMessage = { kind: 'success' | 'error'; text: () => string };

const API_PRESETS = [
  { label: 'OpenAI', baseUrl: DEFAULT_API_BASE_URL },
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { label: '本地 Ollama', baseUrl: LOCAL_OLLAMA_URL, localOllama: true },
];

const SHARING_NOTICE_KEY = 'study-book:chatgpt-sharing-notice';

export function SettingsDrawer({
  updates,
  open,
  settings,
  theme,
  onThemeChange,
  onSettingsChange,
  onClose,
}: SettingsDrawerProps) {
  const language = useLanguage();
  const canStore = settings !== null && settings.supportsCredentialStorage !== false;
  const hasLogin = Boolean(settings?.chatgpt.available && canStore);
  const [showInstaller, setShowInstaller] = useState(false);
  useEffect(() => { if (!open || !canStore) setShowInstaller(false); }, [open, canStore]);
  const activeTab = hasLogin && settings ? settings.providerMode : 'api-key';
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState(false);
  const [chatModels, setChatModels] = useState<ChatGPTModel[]>([]);
  const [chatModelsLoading, setChatModelsLoading] = useState(false);
  const [chatIssue, setChatError] = useState<string | { text: () => string } | null>(null);
  const chatError = typeof chatIssue === 'string' ? chatIssue : chatIssue?.text();
  const [signingIn, setSigningIn] = useState(false);
  const [pendingAuthUrl, setPendingAuthUrl] = useState<string | null>(null);
  const [showSharingNotice, setShowSharingNotice] = useState(false);
  const sharingNotified = useRef(false);

  const [baseUrl, setBaseUrl] = useState(DEFAULT_API_BASE_URL);
  const [localOllama, setLocalOllama] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiModel, setApiModel] = useState(DEFAULT_API_MODEL);
  const [apiModels, setApiModels] = useState<ChatGPTModel[]>([]);
  const apiRequest = useRef(0);
  const [apiBusy, setApiBusy] = useState(false);
  const [apiWriting, setApiWriting] = useState(false);
  const closeDrawer = () => { if (!apiWriting) onClose(); };
  const [apiMessage, setApiMessage] = useState<SettingsMessage | null>(null);

  const [proxyMode, setProxyMode] = useState<ProxyMode>('system');
  const [proxyUrlInput, setProxyUrlInput] = useState('');
  const [showProxy, setShowProxy] = useState(false);
  const proxyEdited = useRef(false);
  const [proxyBusy, setProxyBusy] = useState(false);
  const [proxyMessage, setProxyMessage] = useState<SettingsMessage | null>(null);

  useEffect(() => {
    resetApiDraft();
    setShowProxy(false);
    if (!open || !settings) {
      setProxyUrlInput('');
      return;
    }
    setSwitchError(false);
    const config = settings.apiKey;
    const firstLocalSetup = !canStore && !config.configured && !config.localOllama &&
      config.baseUrl === DEFAULT_API_BASE_URL && config.model === DEFAULT_API_MODEL;
    setBaseUrl(firstLocalSetup ? LOCAL_OLLAMA_URL : config.baseUrl ?? DEFAULT_API_BASE_URL);
    setLocalOllama(firstLocalSetup || Boolean(config.localOllama));
    setApiModel(firstLocalSetup ? '' : config.model ?? DEFAULT_API_MODEL);
    setProxyMode(settings.proxy?.mode ?? 'system');
    setProxyUrlInput(settings.proxy?.customUrl ?? '');
    proxyEdited.current = false;
    setProxyMessage(null);
    setChatError(settings.chatgpt.session.error?.message ?? null);
    setPendingAuthUrl(settings.chatgpt.pendingAuthUrl ?? null);
    setSigningIn(settings.chatgpt.session.status === 'connecting');

    if (activeTab === 'chatgpt' && settings.chatgpt.session.status === 'connected' && settings.chatgpt.session.sharing) {
      void loadChatGPTModels();
    } else {
      setChatModels([]);
    }
  }, [open, canStore, hasLogin, settings?.providerMode, settings?.chatgpt.session.profileId, settings?.chatgpt.session.status, settings?.chatgpt.session.sharing]);

  const sharingActive = open && activeTab === 'chatgpt' && settings?.chatgpt.session.status === 'connected' && settings.chatgpt.session.sharing;
  useEffect(() => {
    if (!sharingActive) {
      setShowSharingNotice(false);
      return;
    }
    if (sharingNotified.current) return;
    sharingNotified.current = true;
    try {
      if (localStorage.getItem(SHARING_NOTICE_KEY)) return;
      localStorage.setItem(SHARING_NOTICE_KEY, '1');
    } catch {
      // Storage can be disabled. Still show this just once while the app is open.
    }
    setShowSharingNotice(true);
  }, [sharingActive]);

  // While waiting for the browser OAuth callback, poll settings & check immediately when returning to this tab
  useEffect(() => {
    if (!open || activeTab !== 'chatgpt' || switching || (!signingIn && settings?.chatgpt.session.status !== 'connecting')) return;
    let active = true;
    const poll = async () => {
      try {
        const latest = await api.getSettings();
        if (!active) return;
        onSettingsChange(latest);
        setPendingAuthUrl(latest.chatgpt.pendingAuthUrl ?? null);
        if (latest.chatgpt.session.status !== 'connecting') {
          setSigningIn(false);
          if (latest.chatgpt.session.error?.message) {
            setChatError(latest.chatgpt.session.error.message);
          }
        }
      } catch {
        // ignore transient poll hiccups
      }
    };
    const timer = window.setInterval(() => void poll(), 1200);
    const onFocus = () => void poll();
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [open, activeTab, switching, signingIn, settings?.chatgpt.session.status]);

  const dialogRef = useEscapeStack(open, closeDrawer, 30);

  async function loadChatGPTModels() {
    setChatModelsLoading(true);
    setChatError(null);
    try {
      const res = await api.listChatGPTModels();
      setChatModels(res.models);
      const latest = await api.getSettings();
      onSettingsChange(latest);
    } catch (error) {
      setChatError(error instanceof Error ? error.message : { text: () => t('加载 ChatGPT 模型列表失败。', 'Could not load ChatGPT models.') });
    } finally {
      setChatModelsLoading(false);
    }
  }

  async function handleChatGPTConnect(options?: { newProfile?: boolean; profileId?: string; reconsent?: boolean }) {
    setSigningIn(true);
    setChatError(null);
    // Open tab synchronously inside the click gesture so browser popup blockers never block it
    const popup = window.open('about:blank', '_blank');
    if (popup) {
      try {
        popup.document.title = t('正在前往 ChatGPT 登录…', 'Opening ChatGPT sign-in…');
        popup.document.body.innerHTML =
          `<p style="font-family:system-ui,sans-serif;padding:32px;color:#333;">${t('正在连接 OpenAI 登录服务，请稍候…', 'Connecting to OpenAI sign-in…')}</p>`;
      } catch {
        // ignore if cross-origin
      }
    }
    try {
      const res = await api.signInChatGPT(options);
      onSettingsChange(res.settings);
      if (res.authUrl) {
        setPendingAuthUrl(res.authUrl);
        if (popup && !popup.closed) {
          try {
            popup.opener = null;
          } catch {
            // ignore
          }
          popup.location.replace(res.authUrl);
        }
      } else {
        if (popup && !popup.closed) popup.close();
        setSigningIn(false);
        setPendingAuthUrl(null);
      }
    } catch (error) {
      if (popup && !popup.closed) popup.close();
      setSigningIn(false);
      setPendingAuthUrl(null);
      if (error instanceof ApiError && error.code === 'cancelled') {
        setChatError(null);
      } else {
        setChatError(error instanceof Error ? error.message : { text: () => t('ChatGPT 登录未完成。', 'ChatGPT sign-in was incomplete.') });
      }
      const latest = await api.getSettings().catch(() => null);
      if (latest) onSettingsChange(latest);
    }
  }

  async function handleCancelSignIn() {
    await api.cancelChatGPTSignIn().catch(() => undefined);
    setSigningIn(false);
    setPendingAuthUrl(null);
    const latest = await api.getSettings().catch(() => null);
    if (latest) onSettingsChange(latest);
  }

  async function handleChatGPTDisconnect() {
    setChatError(null);
    try {
      const res = await api.disconnectChatGPT();
      onSettingsChange(res.settings);
      setChatModels([]);
    } catch (error) {
      setChatError(error instanceof Error ? error.message : { text: () => t('断开连接失败。', 'Could not disconnect from ChatGPT.') });
      const latest = await api.getSettings().catch(() => null);
      if (latest) onSettingsChange(latest);
    }
  }

  async function selectProfile(id: string) {
    setChatError(null);
    try {
      const res = await api.selectChatGPTProfile(id);
      onSettingsChange(res.settings);
    } catch (error) {
      setChatError(error instanceof Error ? error.message : { text: () => t('切换账号失败，请重试。', 'Could not switch accounts. Try again.') });
    }
  }

  async function handleSwitchMode(mode: ProviderMode) {
    if (switching) return;
    if (mode === 'chatgpt' && !hasLogin) {
      setShowInstaller(true);
      setSwitchError(false);
      resetApiDraft();
      return;
    }
    setShowInstaller(false);
    if (activeTab === mode) return;
    setSwitching(true);
    setSwitchError(false);
    try {
      onSettingsChange(await api.updateProvider({ providerMode: mode }));
    } catch {
      const saved = await api.getSettings().catch(() => null);
      if (saved) onSettingsChange(saved);
      if (saved?.providerMode !== mode) setSwitchError(true);
    } finally {
      setSwitching(false);
    }
  }

  async function handleSelectChatModel(model: string) {
    try {
      const next = await api.updateProvider({ chatgptModel: model });
      onSettingsChange(next);
    } catch (error) {
      setChatError(error instanceof Error ? error.message : { text: () => t('切换模型失败。', 'Could not switch models.') });
    }
  }

  function resetApiDraft(key = '') {
    ++apiRequest.current;
    setApiBusy(false);
    setApiKeyInput(key);
    setApiModels([]);
    setApiMessage(null);
  }

  function changeBaseUrl(next: string, useLocalOllama = false) {
    if (next === baseUrl && useLocalOllama === localOllama) return;
    // The prefilled OpenAI model is not a user choice for another service.
    const url = tryNormalizeBaseUrl(next);
    if (apiModel === DEFAULT_API_MODEL && url !== DEFAULT_API_BASE_URL && !settings?.apiKey.configured) {
      setApiModel('');
    } else if (!apiModel && url === DEFAULT_API_BASE_URL) {
      setApiModel(DEFAULT_API_MODEL);
    }
    resetApiDraft();
    setLocalOllama(useLocalOllama);
    setBaseUrl(next);
  }

  function changeApiModel(value: string) {
    ++apiRequest.current;
    setApiBusy(false);
    setApiMessage(null);
    setApiModel(value);
  }

  const saved = settings?.apiKey;
  const canUseModel = canStore || localOllama;
  const modelActionsDisabled = apiBusy || apiWriting || !canUseModel;
  const suggestLocal = !localOllama && localOllamaBaseUrl(baseUrl);
  const boundUrl = saved?.boundBaseUrl ?? (saved?.keyMatchesBaseUrl ? saved.baseUrl : undefined);
  const canReuseKeyAt = (url: string) => saved?.configured && boundUrl === url;
  const normalizedUrl = tryNormalizeBaseUrl(baseUrl);
  const canReuseKey = normalizedUrl && canReuseKeyAt(normalizedUrl);

  async function handleApiAction(action: 'models' | 'test' | 'save' | 'delete') {
    if (modelActionsDisabled) return;
    const request = ++apiRequest.current;
    let writing = false;
    let savedSettings: PublicSettingsResponse | undefined;
    let failure: (() => string) | undefined;
    function fail(text: () => string): never {
      failure = text;
      throw new Error(text());
    }
    setApiBusy(true);
    setApiMessage(null);
    try {
      const input = {
        baseUrl: action === 'delete' ? '' : normalizeBaseUrl(baseUrl, t),
        localOllama,
        ...(!localOllama && apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      };
      const model = apiModel.trim();
      if (action !== 'delete') {
        if (!localOllama && !input.apiKey && !canReuseKeyAt(input.baseUrl)) {
          fail(() => t('请填写这个接口地址对应的 API Key，使用本机 Ollama 请点击上方预设。', 'Enter the API key for this URL, or choose the Local Ollama preset.'));
        }
        setBaseUrl(input.baseUrl);
        if (action !== 'models' && !model) fail(() => t('请填写要使用的模型名称。', 'Enter a model name.'));
      }
      if (action === 'models') {
        setApiModels([]);
        const { models } = await api.listApiKeyModels(input);
        if (request !== apiRequest.current) return;
        if (!models.length) fail(() => emptyModelListMessage(localOllama, t));
        setApiModels(models);
        setApiMessage({ kind: 'success', text: () => t(`已拉取 ${models.length} 个可用模型。`, models.length === 1 ? 'Found 1 available model.' : `Found ${models.length} available models.`) });
      } else if (action === 'test') {
        const result = await api.testApiKey({ ...input, model });
        if (request !== apiRequest.current) return;
        setApiMessage({ kind: 'success', text: () => t(`连接正常（${result.model}）：${result.sampleReply || 'OK'}`, `Connected to ${result.model} · ${result.sampleReply || 'OK'}`) });
      } else {
        // Writes commit to disk independently of the drawer. Never discard their result
        // as a stale preview, even if a settings refresh invalidates a pending model list.
        writing = true;
        setApiWriting(true);
        let next: PublicSettingsResponse;
        if (action === 'save') {
          const { settings: stored } = await api.saveApiKey({ ...input, model });
          savedSettings = stored;
          const matches = ({ apiKey }: PublicSettingsResponse) => hasModelConfig(apiKey) &&
            Boolean(apiKey.localOllama) === localOllama && apiKey.baseUrl === input.baseUrl && apiKey.model === model;
          if (!matches(stored)) fail(() => t('无法确认模型设置已保存，请检查地址和密钥后重试。', 'Could not confirm that the settings were saved. Check the URL and API key, then try again.'));
          next = await api.updateProvider({ providerMode: 'api-key' });
          if (!matches(next) || next.providerMode !== 'api-key' || next.apiKey.needsActivation) {
            fail(() => t('设置已保存，但未能确认启用。请重新打开设置核对。', 'Settings saved. Reopen Settings to check whether the model is active.'));
          }
        } else {
          next = (await api.deleteApiKey()).settings;
        }
        onSettingsChange(next);
        setApiKeyInput('');
        if (action === 'delete') setApiModels([]);
        setApiMessage({
          kind: 'success',
          text: () => action === 'delete' ? t('已清除本机保存的 API Key。', 'API key removed from this device.')
            : localOllama ? t('已启用本机 Ollama。', 'Local Ollama enabled.') : t('已加密保存并启用 API Key。', 'API key encrypted, saved and enabled.'),
        });
      }
    } catch (error) {
      if (writing) {
        const current = await api.getSettings().catch(() => savedSettings);
        if (current) onSettingsChange(current);
        if (savedSettings) setApiKeyInput('');
      } else if (request !== apiRequest.current) return;
      setApiMessage({
        kind: 'error',
        text: failure ?? (() => {
          if (!(error instanceof Error)) return t('操作失败，请重试。', 'Something went wrong. Try again.');
          if (action !== 'delete' && !normalizedUrl) {
            return t(error.message, 'Use a full HTTP or HTTPS URL without credentials, query parameters, fragments or a repeated /chat/completions path.');
          }
          return error.message;
        }),
      });
    } finally {
      if (writing) setApiWriting(false);
      if (writing || request === apiRequest.current) setApiBusy(false);
    }
  }

  async function handleSelectProxyMode(nextMode: ProxyMode) {
    setShowProxy(false);
    setProxyMode(nextMode);
    setProxyMessage(null);
    if (nextMode === 'custom') {
      if (!proxyUrlInput.trim() && settings?.proxy?.lastKnownSystemAddress) {
        const hint = settings.proxy.lastKnownSystemAddress;
        setProxyUrlInput(hint.includes('://') ? hint : `http://${hint}`);
      }
      return;
    }
    setProxyBusy(true);
    try {
      const latest = await api.updateProxy({ proxyMode: nextMode });
      onSettingsChange(latest);
      setProxyUrlInput(latest.proxy?.customUrl ?? '');
      proxyEdited.current = false;
      setProxyMessage({
        kind: 'success',
        text: () => nextMode === 'system'
          ? latest.proxy?.effectiveUrl
            ? t(`已自动接管系统代理：${latest.proxy.effectiveUrl}`, `Using system proxy ${latest.proxy.effectiveUrl}`)
            : t('已设为跟随系统代理（当前未开启系统代理，开启后会自动接管）。', 'LeafBook will use the system proxy when you turn it on.')
          : t('已切换为直连模式。', 'Switched to a direct connection.'),
      });
    } catch (error) {
      setProxyMode(settings?.proxy?.mode ?? 'system');
      setProxyMessage({ kind: 'error', text: () => error instanceof Error ? error.message : t('更新代理失败。', 'Could not update the proxy.') });
    } finally {
      setProxyBusy(false);
    }
  }

  const proxyAuthBlocked = !canStore && proxyUrlInput.includes('@');

  async function handleSaveCustomProxy(e: React.FormEvent) {
    e.preventDefault();
    setShowProxy(false);
    if (proxyAuthBlocked) return;
    setProxyBusy(true);
    setProxyMessage(null);
    try {
      const latest = await api.updateProxy({
        proxyMode: 'custom',
        ...(proxyEdited.current || proxyUrlInput !== settings?.proxy?.customUrl ? { proxyUrl: proxyUrlInput.trim() } : {}),
      });
      onSettingsChange(latest);
      setProxyUrlInput(latest.proxy?.customUrl ?? '');
      proxyEdited.current = false;
      setProxyMessage({
        kind: latest.proxy?.warning ? 'error' : 'success',
        text: () => latest.proxy?.warning ?? t('自定义代理已生效，本机地址自动直连。', 'Custom proxy enabled. Local addresses bypass the proxy.'),
      });
    } catch (error) {
      setProxyMessage({ kind: 'error', text: () => error instanceof Error ? error.message : t('保存代理地址失败。', 'Could not save the proxy address.') });
    } finally {
      setProxyBusy(false);
    }
  }

  async function handleRefreshProxyStatus() {
    setShowProxy(false);
    setProxyBusy(true);
    setProxyMessage(null);
    try {
      const latest = await api.getSettings();
      onSettingsChange(latest);
      setProxyMode(latest.proxy?.mode ?? 'system');
      setProxyUrlInput(latest.proxy?.customUrl ?? '');
      proxyEdited.current = false;
      setProxyMessage({
        kind: 'success',
        text: () => latest.proxy?.effectiveUrl
          ? t(`检测完成：当前代理 ${latest.proxy.effectiveUrl}`, `Using proxy ${latest.proxy.effectiveUrl}`)
          : t('检测完成：当前系统代理未开启（直连状态）。', 'System proxy is off. Using a direct connection.'),
      });
    } catch (error) {
      setProxyMessage({ kind: 'error', text: () => error instanceof Error ? error.message : t('刷新代理状态失败。', 'Could not refresh the proxy status.') });
    } finally {
      setProxyBusy(false);
    }
  }

  if (!open) return null;

  const session = settings?.chatgpt.session ?? { status: 'disconnected' as const, sharing: false };
  const selectedChatModel = settings?.chatgpt.selectedModel;
  const profiles = settings?.chatgpt.profiles ?? [];
  const currentProfile = profiles.find(p => p.id === session.profileId) ?? (profiles.length === 1 ? profiles[0] : undefined);
  const needsRegistration = currentProfile?.requiresNewRegistration || session.error?.code === 'registration_upgrade_required';
  const activeProxy = settings?.proxy?.effectiveUrl && (
    <strong style={{ color: 'var(--accent)', fontFamily: 'var(--font-mono)' }}>{settings.proxy.effectiveUrl}</strong>
  );
  const accountBusy = signingIn || settings?.chatgpt.accountBusy;
  const effectiveStatus = signingIn ? 'connecting' : session.status;
  const manageUsage = () => window.open(settings?.chatgpt.usageUrl || 'https://chatgpt.com/settings/usage', '_blank', 'noopener,noreferrer');

  return (
    <div className="drawer-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDrawer(); }}>
      <div className="drawer" ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('AI 连接与外观设置', 'AI connection and appearance settings')} aria-busy={apiWriting}>
        <fieldset disabled={apiWriting} style={{ display: 'contents' }}>
        <div className="drawer__head">
          <h2>{t('设置', 'Settings')}</h2>
          <button type="button" className="icon-btn" onClick={closeDrawer} aria-label={t('关闭设置', 'Close settings')}>
            <X size={17} />
          </button>
        </div>

        <LanguageSettings />
        {updates && <UpdatePanel updates={updates} />}

        <div className="drawer-section">
          <h3>{t('模型连接', 'Model connection')}</h3>
          {canStore ? <div className="segmented" style={{ width: '100%' }}>
            <button
              type="button"
              style={{ flex: 1 }}
              disabled={switching || apiBusy}
              aria-pressed={showInstaller || activeTab === 'chatgpt'}
              className={showInstaller || activeTab === 'chatgpt' ? 'is-active' : ''}
              onClick={() => void handleSwitchMode('chatgpt')}
            >
              {t('ChatGPT 账号登录', 'ChatGPT sign-in')}
            </button>
            <button
              type="button"
              style={{ flex: 1 }}
              disabled={switching || apiBusy}
              aria-pressed={!showInstaller && activeTab === 'api-key'}
              className={!showInstaller && activeTab === 'api-key' ? 'is-active' : ''}
              onClick={() => void handleSwitchMode('api-key')}
            >
              {t('API Key / Ollama', 'API key / Ollama')}
            </button>
          </div> : (
            <div className="note-box">
              {settings
                ? t('当前系统不支持安全保存凭据，暂无法使用 API Key 或 ChatGPT 登录。可改用「本地 Ollama」，或直接离线阅读与复习。', 'This system can’t store API keys or ChatGPT credentials securely. Use local Ollama or read and review offline.')
                : t('尚未读取到连接设置，可点击下方「刷新检测」重试。', 'Could not load connection settings. Select “Refresh” below to try again.')}
            </div>
          )}
          {switchError && <div role="alert" className="note-box is-error">
            {t('未能确认通道切换，请检查本机服务后重试。', 'Could not confirm the provider change. Check the local service and try again.')}
          </div>}
        </div>

        {showInstaller && settings ? (
          <LoginSetup settings={settings} switching={switching} onActivate={()=>void handleSwitchMode('chatgpt')}
            onInstalled={next=>{
              onSettingsChange(next);
              setShowInstaller(next.providerMode !== 'chatgpt');
            }} />
        ) : hasLogin && activeTab === 'chatgpt' ? (
          <div className="drawer-section">
            {session.status === 'connected' && (
              <div className="login-identity">
                <strong>{session.identity?.email || session.profileLabel || t('ChatGPT 已连接', 'ChatGPT connected')}</strong>
                <button type="button" className="link-btn" disabled={accountBusy} onClick={()=>void handleChatGPTDisconnect()}>
                  {t('断开连接', 'Disconnect')}
                </button>
              </div>
            )}
            {!session.sharing && !signingIn && effectiveStatus !== 'connecting' && !needsRegistration && (
              <>
                <p className="login-note">{t('在 ChatGPT 授权页确认额度共享后，生成内容将使用你的套餐或余额。', 'Once you approve usage sharing in ChatGPT, generating content will use your plan allowance or credit balance.')}</p>
                <button type="button" className="primary-btn" disabled={accountBusy} onClick={() => void handleChatGPTConnect(
                  currentProfile?.pending ? { profileId: currentProfile.id }
                    : session.status === 'connected' ? { reconsent: true } : undefined,
                )}>{session.status === 'connected' ? t('开启额度共享', 'Enable usage sharing') : t('使用 ChatGPT 继续', 'Continue with ChatGPT')}</button>
              </>
            )}
            {showSharingNotice && sharingActive && (
              <div role="status" className="note-box is-success">
                {t('已开启额度共享。通过 ChatGPT 生成内容会计入你的套餐用量。你可以在「管理套餐额度」中查看用量、调整应用限额。', 'Usage sharing is on. Generating content counts toward your ChatGPT plan limits. Select “Manage usage” to check usage and change app limits.')}
                <button type="button" className="secondary-btn sharing-dismiss" onClick={()=>setShowSharingNotice(false)}>{t('知道了', 'Got it')}</button>
              </div>
            )}

            {(signingIn || effectiveStatus === 'connecting') && (
              <div className="note-box" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  {pendingAuthUrl
                    ? t('已打开 ChatGPT 授权页。若被浏览器拦截，可点下方按钮手动打开：', 'Finish signing in on the ChatGPT page. If your browser blocked it, open it below.')
                    : t('正在准备 OpenAI 授权链接，请稍候…', 'Preparing the OpenAI sign-in link…')}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {pendingAuthUrl && (
                    <a
                      href={pendingAuthUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="primary-btn"
                      style={{ textDecoration: 'none' }}
                    >
                      <ExternalLink size={14} /> {t('打开 ChatGPT 登录页', 'Open ChatGPT sign-in')}
                    </a>
                  )}
                  <button type="button" className="secondary-btn" onClick={() => void handleCancelSignIn()}>
                    {t('取消登录', 'Cancel sign-in')}
                  </button>
                </div>
              </div>
            )}

            {chatError && (
              <div className="note-box is-error">
                <div>{isPlanLimit(chatError)
                  ? t(CHATGPT_LIMIT_MESSAGE, CHATGPT_LIMIT_EN)
                  : chatError}</div>
                <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {isPlanLimit(chatError) && (
                    <button type="button" className="secondary-btn" onClick={manageUsage}>
                      <ExternalLink size={14} /> {t('管理套餐额度', 'Manage usage')}
                    </button>
                  )}
                  <button type="button" className="secondary-btn" onClick={() => void handleSwitchMode('api-key')}>
                    <KeyRound size={14} /> {t('切换到 API Key / Ollama', 'Switch to API key / Ollama')}
                  </button>
                </div>
              </div>
            )}

            {session.status === 'connected' && session.sharing && (
              <div className="drawer-section">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <label className="field-label" style={{ margin: 0 }}>{t('ChatGPT 模型', 'ChatGPT model')}</label>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => void loadChatGPTModels()}
                    disabled={chatModelsLoading}
                  >
                    <RefreshCw size={13} /> {chatModelsLoading ? t('加载中…', 'Loading…') : t('刷新模型', 'Refresh models')}
                  </button>
                </div>
                {chatModels.length > 0 ? (
                  <select
                    className="text-input"
                    value={selectedChatModel || chatModels[0]?.slug || ''}
                    onChange={(e) => void handleSelectChatModel(e.target.value)}
                  >
                    {selectedChatModel && !chatModels.some(m => m.slug === selectedChatModel) && (
                      <option value={selectedChatModel} disabled>{t(`${selectedChatModel}（不在当前列表中）`, `${selectedChatModel} (not listed)`)}</option>
                    )}
                    {chatModels.map((m) => (
                      <option key={m.slug} value={m.slug}>
                        {m.displayName} ({m.slug})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="note-box">
                    {chatModelsLoading ? t('正在获取可用模型列表…', 'Loading available models…') : t('未读取到可用模型，请点击上方“刷新模型”重试。', 'No models found. Select “Refresh models” to try again.')}
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                  {t('使用当前 ChatGPT 账号的套餐额度', 'Uses this account’s ChatGPT plan')}
                  {!isPlanLimit(chatError) && (
                    <button type="button" className="link-btn" onClick={manageUsage}>
                      <ExternalLink size={13} /> {t('管理套餐额度', 'Manage usage')}
                    </button>
                  )}
                </div>
              </div>
            )}

            {(profiles.length > 1 || currentProfile?.pending) && (
              <div className="drawer-section">
                <label className="field-label" style={{ margin: 0 }}>{t('ChatGPT 账号', 'ChatGPT accounts')}</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {profiles.map((p) => {
                    const connected = !p.pending && p.status === 'connected';
                    const selected = connected && p.id === session.profileId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className="secondary-btn"
                        style={{
                          justifyContent: 'space-between',
                          borderColor: selected ? 'var(--accent)' : undefined,
                        }}
                        disabled={accountBusy || selected || (!connected && p.requiresNewRegistration)}
                        onClick={() => connected ? void selectProfile(p.id) : void handleChatGPTConnect({ profileId: p.id })}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.identity?.email || p.label}</span>
                        {selected && <Check size={14} />}
                        {!connected && <span>{p.requiresNewRegistration ? t('需添加新账号', 'New account required') : p.pending ? t('继续登录', 'Resume sign-in') : t('重新登录', 'Sign in again')}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {(profiles.length > 0 || session.status === 'connected' || needsRegistration) && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => void handleChatGPTConnect({ newProfile: true })}
                disabled={accountBusy}
              >
                {needsRegistration ? t('添加新账号', 'Add new account') : t('添加另一个账号', 'Add another account')}
              </button>
            )}

            <div className="note-box">
              {t('登录组件仅限许可允许的非商业用途。账号凭据由 Windows 或 macOS 在本机加密保存。停用组件不会删除账号。', 'The sign-in component is for noncommercial use only, as permitted by its license. Windows or macOS encrypts credentials on this device. Disabling the component keeps your accounts.')}
            </div>
          </div>
        ) : (
          <form className="drawer-section" onSubmit={(e) => { e.preventDefault(); void handleApiAction('save'); }}>
            {settings?.apiKey.needsActivation && canUseModel && (
              <div className="note-box">{t('模型服务尚未启用。请核对接口地址和模型，再点「保存并启用」。', 'The model is inactive. Check the API URL and model, then select “Save and enable”.')}</div>
            )}
            <div className="preset-row">
              {API_PRESETS.filter(preset => canStore || preset.localOllama).map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="preset-chip"
                  aria-pressed={baseUrl === preset.baseUrl && Boolean(preset.localOllama) === localOllama}
                  onClick={() => changeBaseUrl(preset.baseUrl, preset.localOllama)}
                >
                  {preset.localOllama ? t(preset.label, 'Local Ollama') : preset.label}
                </button>
              ))}
            </div>

            <div>
              <label className="field-label" htmlFor="api-base-url"
                title={canStore ? t('支持基础地址（如 .../v1）或完整对话接口地址', 'Enter a base URL (e.g. …/v1) or the full chat endpoint URL') : undefined}>
                {t('接口地址', 'API URL')}
              </label>
              <input
                id="api-base-url"
                className="text-input"
                type="url"
                value={baseUrl}
                onChange={(e) => changeBaseUrl(e.target.value)}
                onBlur={() => {
                  if (normalizedUrl && (suggestLocal || !localOllamaBaseUrl(normalizedUrl))) setBaseUrl(normalizedUrl);
                }}
                placeholder={canStore ? 'https://api.openai.com/v1' : LOCAL_OLLAMA_URL}
                required
              />
            </div>

            {suggestLocal && (
              <div className="note-box ollama-suggestion">
                {t('这是本机 Ollama 地址。切换后使用 /v1 接口，不发送密钥。', 'Local Ollama URL detected. Switch to use /v1 without sending a key.')}
                <button type="button" className="primary-btn" onClick={() => changeBaseUrl(suggestLocal, true)}>{t('切换到免密模式', 'Use without a key')}</button>
              </div>
            )}
            {localOllama ? (
              <div className="note-box">{t('本机 Ollama 无需 API Key。请启动 Ollama，选择已在本机下载的模型。', 'Local Ollama needs no API key. Start Ollama and select a model downloaded to this device.')}</div>
            ) : canStore && <div>
              <label className="field-label" htmlFor="api-key-input">
                {t('API Key（本机系统级加密保存）', 'API key (encrypted by your OS)')}
              </label>
              <input
                id="api-key-input"
                className="text-input"
                type="password"
                autoComplete="new-password"
                value={apiKeyInput}
                onChange={(e) => resetApiDraft(e.target.value)}
                placeholder={
                  canReuseKey
                    ? saved?.keyHint
                      ? t(`已保存（${saved.keyHint}），留空沿用该密钥`, `Leave blank to reuse the saved key (${saved.keyHint})`)
                      : t('已保存，留空沿用该密钥', 'Leave blank to reuse the saved key')
                    : t('输入 sk-... 或对应服务密钥', 'Enter sk-… or your provider’s API key')
                }
              />
              {saved?.configured && !canReuseKey && !apiKeyInput.trim() && (
                <div style={{ marginTop: 6, fontSize: 12, color: 'var(--warn)' }}>
                  {t('接口地址已改，请重新填写新地址对应的 API Key（旧密钥不会发往新地址）。', 'The URL changed. Enter a key for this URL. Your saved key won’t be sent to the new address.')}
                </div>
              )}
            </div>}

            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 5 }}>
                <label className="field-label" htmlFor="api-model-input" style={{ margin: 0 }}>{t('模型名称', 'Model name')}</label>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => void handleApiAction('models')}
                  disabled={modelActionsDisabled}
                >
                  <RefreshCw size={12} /> {t('拉取模型列表', 'Fetch models')}
                </button>
              </div>
              <input
                id="api-model-input"
                className="text-input"
                disabled={!canUseModel}
                value={apiModel}
                onChange={(e) => changeApiModel(e.target.value)}
                placeholder={localOllama ? t('例如 qwen2.5:7b', 'E.g. qwen2.5:7b') : t('例如 gpt-4o-mini、deepseek-chat', 'E.g. gpt-4o-mini or deepseek-chat')}
                required
              />
              {apiModels.length > 0 && (
                <div id="api-model-suggestions" className="model-options" role="group" aria-label={t('可选模型', 'Available models')}>
                  {apiModels.map(({ slug }) => (
                    <button key={slug} type="button" aria-pressed={apiModel.trim() === slug}
                      onClick={() => changeApiModel(slug)}>
                      {slug}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {apiMessage && (
              <div className={`note-box ${apiMessage.kind === 'error' ? 'is-error' : 'is-success'}`}>
                {apiMessage.text()}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="submit" className="primary-btn" style={{ flex: 1 }} disabled={modelActionsDisabled}>
                {apiBusy && <Loader2 size={14} className="spin" />} {t('保存并启用', 'Save and enable')}
              </button>
              <button type="button" className="secondary-btn" onClick={() => void handleApiAction('test')} disabled={modelActionsDisabled}>
                {t('测试连接', 'Test connection')}
              </button>
              {canStore && !localOllama && settings?.apiKey.configured && (
                <button
                  type="button"
                  className="icon-btn"
                  title={t('清除已保存的 API Key', 'Remove saved API key')}
                  onClick={() => void handleApiAction('delete')}
                  disabled={apiBusy}
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          </form>
        )}

        <SearchSettings canStore={canStore} hasLogin={hasLogin} connected={settings?.chatgpt.session.status === 'connected' && settings.chatgpt.session.sharing} />
        {/* Network Proxy (No TUN Required!) */}
        <div className="drawer-section" style={{ paddingTop: 14, borderTop: '1px solid var(--border-hairline)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <h3 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Globe size={14} /> {t('网络代理', 'Network proxy')}
            </h3>
            <button
              type="button"
              className="link-btn"
              style={{ fontSize: 12 }}
              disabled={proxyBusy}
              onClick={() => void handleRefreshProxyStatus()}
              title={t('重新读取当前系统代理状态', 'Check the system proxy again')}
            >
              <RefreshCw size={12} className={proxyBusy ? 'spin' : ''} /> {t('刷新检测', 'Refresh')}
            </button>
          </div>

          <div className="segmented" style={{ width: '100%', marginBottom: 8 }}>
            <button
              type="button"
              style={{ flex: 1 }}
              className={proxyMode === 'system' ? 'is-active' : ''}
              disabled={proxyBusy}
              onClick={() => void handleSelectProxyMode('system')}
            >
              {t('跟随系统代理', 'System proxy')}
            </button>
            <button
              type="button"
              style={{ flex: 1 }}
              className={proxyMode === 'custom' ? 'is-active' : ''}
              disabled={proxyBusy}
              onClick={() => void handleSelectProxyMode('custom')}
            >
              {t('自定义代理', 'Custom proxy')}
            </button>
            <button
              type="button"
              style={{ flex: 1 }}
              className={proxyMode === 'direct' ? 'is-active' : ''}
              disabled={proxyBusy}
              onClick={() => void handleSelectProxyMode('direct')}
            >
              {t('直连', 'Direct')}
            </button>
          </div>

          <p style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
            {settings?.proxy?.effectiveUrl ? (
              language === 'en'
                ? <>Using {activeProxy} ({settings.proxy.source === 'system' ? 'system proxy' : settings.proxy.source === 'custom' ? 'custom proxy' : 'environment variable'}). Local addresses bypass the proxy.</>
                : <>当前已生效：{activeProxy}（{settings.proxy.source === 'system' ? '自动跟随系统代理' : settings.proxy.source === 'custom' ? '自定义代理' : '环境变量'}，本机地址自动直连）</>
            ) : proxyMode === 'direct' ? (
              t('当前已强制直连，不经过任何代理。', 'All connections bypass proxies.')
            ) : (
              t('当前直连。若使用代理软件，开启「系统代理」即可自动接管，无需开 TUN。', 'Connected directly. Turn on the system proxy in your proxy app to use it automatically. TUN mode is optional.')
            )}
          </p>

          {settings?.proxy?.warning && (
            <div className="note-box is-error" style={{ marginBottom: 8 }}>
              {settings.proxy.warning}
            </div>
          )}

          {proxyMode === 'custom' && (
            <form onSubmit={(e) => void handleSaveCustomProxy(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="proxy-address">
                <input
                  className="text-input"
                  type={showProxy ? 'text' : 'password'}
                  autoComplete="new-password"
                  spellCheck={false}
                  aria-label={t('自定义代理地址', 'Custom proxy address')}
                  aria-invalid={proxyAuthBlocked}
                  aria-describedby={!canStore ? 'proxy-credentials-note' : undefined}
                  value={proxyUrlInput}
                  onChange={(e) => { proxyEdited.current = true; setProxyUrlInput(e.target.value); setProxyMessage(null); }}
                  placeholder={t('例如 http://127.0.0.1:7897 或 127.0.0.1:7890', 'E.g. http://127.0.0.1:7897 or 127.0.0.1:7890')}
                  disabled={proxyBusy}
                />
                <button type="button" className="secondary-btn" disabled={proxyBusy}
                  aria-label={showProxy ? t('隐藏代理地址', 'Hide proxy address') : t('显示代理地址', 'Show proxy address')} onClick={() => setShowProxy(!showProxy)}>
                  {showProxy ? t('隐藏', 'Hide') : t('显示', 'Show')}
                </button>
                <button type="submit" className="primary-btn" disabled={proxyBusy || !proxyUrlInput.trim() || proxyAuthBlocked}>
                  {proxyBusy ? <Loader2 size={13} className="spin" /> : t('保存', 'Save')}
                </button>
              </div>
              {!canStore && (
                <div id="proxy-credentials-note" className={proxyAuthBlocked ? 'note-box is-error' : 'login-note'}>
                  {t('此系统只能保存不含用户名和密码的代理地址。', 'This system can only save proxy addresses without a username or password.')}
                </div>
              )}
              {settings?.proxy?.lastKnownSystemAddress && (
                <button
                  type="button"
                  className="link-btn"
                  style={{ alignSelf: 'flex-start', fontSize: 12 }}
                  onClick={() => {
                    const addr = settings.proxy!.lastKnownSystemAddress!;
                    proxyEdited.current = true;
                    setShowProxy(false);
                    setProxyUrlInput(addr.includes('://') ? addr : `http://${addr}`);
                  }}
                >
                  {t(`一键填入本机代理端口（${settings.proxy.lastKnownSystemAddress}）`, `Use detected address (${settings.proxy.lastKnownSystemAddress})`)}
                </button>
              )}
            </form>
          )}

          {proxyMessage && (
            <div className={`note-box ${proxyMessage.kind === 'error' ? 'is-error' : 'is-success'}`} style={{ marginTop: 8 }}>
              {proxyMessage.text()}
            </div>
          )}
        </div>

        {/* Theme Switcher inside Drawer too */}
        <div className="drawer-section" style={{ marginTop: 'auto', paddingTop: 14, borderTop: '1px solid var(--border-hairline)' }}>
          <h3>{t('外观主题', 'Theme')}</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {THEME_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="secondary-btn"
                style={{
                  justifyContent: 'space-between',
                  padding: '9px 12px',
                  borderColor: theme === opt.id ? 'var(--accent)' : undefined,
                  background: theme === opt.id ? 'var(--accent-soft)' : undefined,
                }}
                onClick={() => onThemeChange(opt.id)}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                  <span
                    className="theme-dot-swatch"
                    style={{ width: 12, height: 12, background: opt.swatchBg, borderColor: opt.swatchAccent }}
                  />
                  <span style={{ textAlign: 'left' }}>
                    <strong style={{ display: 'block', fontSize: 13 }}>{opt.name}</strong>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 400 }}>{opt.desc}</span>
                  </span>
                </span>
                {theme === opt.id && <Check size={15} style={{ color: 'var(--accent)' }} />}
              </button>
            ))}
          </div>
        </div>
        </fieldset>
      </div>
    </div>
  );
}
