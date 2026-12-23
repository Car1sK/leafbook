import { defaultText, installLoginFile, readLoginFile, requireLoginSupport, supportsCredentialStorage, verifyLoginBytes } from './account-install.js';
import type {
  ChatGPTModel,
  CredentialEncryption,
  LoginProfile,
  SessionError,
  SessionState,
} from '../shared/account.js';
import type { ChatMessage } from '../types.js';

// Only the operations used by Study Book belong in this contract. The optional
// login implementation owns OAuth, profile persistence and model transports.
export interface ChatGPTClient {
  getSession(): Promise<SessionState>;
  listProfiles(): Promise<LoginProfile[]>;
  selectProfile(id: string): Promise<SessionState>;
  signIn(input?: {
    profileId?: string;
    label?: string;
    newProfile?: boolean;
    reconsent?: boolean;
  }): Promise<SessionState>;
  cancelSignIn(): void;
  disconnect(): Promise<void>;
  listModels(opts: { signal?: AbortSignal }): Promise<ChatGPTModel[]>;
  streamResponse(request: {
    expectedProfileId?: string;
    model: string;
    instructions: string;
    input: string | ChatMessage[];
    signal?: AbortSignal;
    onDelta?: (delta: string) => void;
    webSearch?: boolean;
  }): Promise<{ text: string; webSources?: string[]; usage?: unknown }>;
}

export interface AccountModule {
  streamResponse: (
    accessToken: string,
    options: Parameters<ChatGPTClient['streamResponse']>[0],
    signal: AbortSignal,
  ) => ReturnType<ChatGPTClient['streamResponse']>;
  CHATGPT_USAGE_URL: string;
  ChatGPTError: new (...args: never[]) => Error & { toJSON(): SessionError };
  createChatGPT(config: {
    appId: string;
    appName: string;
    redirectPort: number;
    storageDir: string;
    credentialEncryption: CredentialEncryption;
    openBrowser(url: string): Promise<void>;
  }): ChatGPTClient;
}

// The component can include provider-supplied codes and diagnostics in toJSON().
// Keep only known codes and generate the text here, including for saved sessions.
export function accountMessage(code: string, uiText: typeof defaultText): string | undefined {
  switch (code) {
    case 'connection_changed':
      return uiText('账号连接已变化，请在设置中确认当前账号后重试。',
        'The connected account changed. Check the selected account in Settings and try again.');
    case 'client_not_enabled':
    case 'subscription_sharing_v2_client_not_enabled':
      return uiText('当前应用暂未被 OpenAI 服务端开放 Sign in with ChatGPT 权限，你可以先切换为自定义 API Key 模式继续使用。',
        'OpenAI has not enabled Sign in with ChatGPT for this app. You can use your own API key instead.');
    case 'sharing_not_enabled':
      return uiText('你已登录 ChatGPT，但尚未开启套餐额度共享。请在重新授权时允许共享额度，或在设置中改用自定义 API Key。',
        'You’re signed in to ChatGPT. Allow plan sharing when you authorize the app again, or switch to your own API key in Settings.');
    case 'subscription_sharing_user_not_eligible':
    case 'subscription_sharing_v2_user_not_eligible':
      return uiText('此 ChatGPT 账号或工作区不支持套餐额度共享。', 'Plan sharing is unavailable for this ChatGPT account or workspace.');
    case 'subscription_sharing_usage_unavailable':
      return uiText('暂时无法查询 ChatGPT 用量，请稍后重试。', 'Cannot check ChatGPT usage right now. Try again shortly.');
    case 'subscription_sharing_user_unavailable':
    case 'subscription_sharing_v2_user_unavailable':
      return uiText('此 ChatGPT 账号或工作区暂不可用，请稍后重试。', 'This ChatGPT account or workspace is temporarily unavailable. Try again shortly.');
    case 'subscription_sharing_unsupported_capability':
    case 'subscription_sharing_route_not_supported':
    case 'subscription_sharing_v2_route_not_supported':
      return uiText('ChatGPT 套餐额度共享不支持此请求。', 'This request is unavailable with ChatGPT plan sharing.');
    case 'subscription_sharing_invalid_user':
    case 'subscription_sharing_v2_invalid_user':
    case 'chatpass_v2_scope_not_authorized':
    case 'chatpass_v2_invalid_authorization_context':
    case 'invalid_token':
    case 'invalid_api_key':
    case 'authentication_error':
    case 'permission_denied':
      return uiText('ChatGPT 未授权此请求，请检查所选账号和授权范围。', 'ChatGPT denied this request. Check the selected account and its permissions.');
    case 'registration_upgrade_required':
      return uiText('此账号沿用旧版登录方式，请添加账号以启用新的本机回调地址。原连接已保留。',
        'This account uses an older sign-in method. Add an account to register the new local callback address. Your existing connection is unchanged.');
    case 'invalid_client':
    case 'registration_incomplete':
    case 'discovery_failed':
      return uiText('无法确认 ChatGPT 登录配置，请重新登录。', 'Cannot verify the ChatGPT sign-in settings. Sign in again.');
    case 'invalid_grant':
    case 'invalid_refresh_token':
    case 'token_expired':
    case 'refresh_token_expired':
    case 'refresh_token_invalidated':
    case 'refresh_token_reused':
    case 'reauth_required':
    case 'invalid_token_response':
    case 'invalid_id_token':
      return uiText('无法验证当前 ChatGPT 登录凭据，请重新登录。', 'Cannot verify your ChatGPT credentials. Sign in again.');
    case 'identity_verification_unavailable':
    case 'refresh_not_ready':
      return uiText('暂时无法验证 ChatGPT 账号。原连接已保留，请稍后重试。',
        'ChatGPT cannot verify your account right now. Your connection is unchanged. Try again shortly.');
    case 'host_identity_invalid':
      return uiText('无法读取本机登录信息，请恢复 chatgpt-host.json 后再登录。', 'Cannot read the local sign-in details. Restore chatgpt-host.json before signing in.');
    case 'browser_unavailable':
      return uiText('无法打开浏览器，请检查默认浏览器设置后重试。', 'Cannot open the browser. Check your default browser settings and try again.');
    case 'callback_failed':
      return uiText('本机登录连接已中断，请重试。', 'The local sign-in connection closed. Try again.');
    case 'callback_port_unavailable':
      return uiText('本机登录端口不可用，请关闭重复打开的应用或更换回调端口。', 'The sign-in port is unavailable. Close other copies of the app or use a different callback port.');
    case 'account_mismatch':
      return uiText('登录账号与所选账号不符。请选择原账号，或单独添加账号。', 'The accounts do not match. Sign in with the original account or add a separate account.');
    case 'revocation_failed':
      return uiText('已移除本机凭据，但无法确认远端已断开。请在 ChatGPT 设置中断开此应用。', 'Local credentials were removed. To confirm disconnection, remove this app in ChatGPT settings.');
    case 'access_denied':
    case 'sign_in_failed':
      return uiText('未能完成 ChatGPT 登录，请重试。', 'ChatGPT sign-in did not finish. Try again.');
    case 'sign_in_required':
      return uiText('请先登录 ChatGPT 账号。', 'Sign in to ChatGPT first.');
    case 'profile_not_found':
      return uiText('找不到该账号，请刷新设置后重试。', 'Account not found. Refresh Settings and try again.');
    case 'connection_busy':
      return uiText('正在处理另一个账号操作，请稍候。', 'Another account action is in progress. Please wait.');
    case 'storage_busy':
    case 'storage_lock_lost':
      return uiText('其他应用实例可能正在更新登录凭据，请关闭重复打开的应用后重试。', 'Another instance may be updating your credentials. Close other copies of the app and try again.');
    case 'storage_unsafe':
      return uiText('请将 ChatGPT 凭据保存在仅当前用户可访问的普通目录和文件内。', 'Store ChatGPT credentials in a regular file and folder accessible only to your user account.');
    case 'storage_invalid':
    case 'storage_encrypted_invalid':
      return uiText('无法读取已保存的 ChatGPT 凭据。请检查文件权限或恢复凭据文件后再登录。', 'Cannot read the saved ChatGPT credentials. Check file permissions or restore the credential file before signing in.');
    case 'storage_error':
    case 'storage_encryption_failed':
      return uiText('无法安全保存 ChatGPT 凭据。请检查系统加密服务和目录权限后重试。', 'Cannot save ChatGPT credentials securely. Check your system credential service and folder permissions, then try again.');
    case 'storage_encryption_unavailable':
      return uiText('系统凭据服务不可用，请解锁后重试。已保存的凭据未更改。', 'Unlock the system credential store and try again. Your saved credentials are unchanged.');
    case 'storage_provider_mismatch':
      return uiText('请使用保存 ChatGPT 凭据时的系统加密服务。已保存的凭据未更改。', 'Use the system encryption service that saved these ChatGPT credentials. Your credentials are unchanged.');
    case 'storage_decryption_failed':
      return uiText('无法解密 ChatGPT 凭据。请恢复系统凭据访问权限或恢复凭据文件。已保存的凭据未更改。',
        'Cannot decrypt your ChatGPT credentials. Restore access to the system credential store or restore the credential file. Your saved credentials are unchanged.');
    case 'storage_too_large':
      return uiText('ChatGPT 凭据文件过大。已保存的凭据未更改。', 'The ChatGPT credential file is too large. Your saved credentials are unchanged.');
    case 'model_not_found':
      return uiText('此 ChatGPT 账号无法使用该模型，请选择其他模型。', 'This model is unavailable for your ChatGPT account. Choose another model.');
    case 'invalid_model_catalog':
      return uiText('无法读取 ChatGPT 模型列表，请重试。', 'Cannot read the ChatGPT model list. Try again.');
    case 'invalid_request_error':
    case 'invalid_config':
    case 'invalid_request':
      return uiText('ChatGPT 拒绝了此请求，请检查输入内容和连接设置。', 'ChatGPT rejected this request. Check your input and connection settings.');
    case 'invalid_response':
    case 'invalid_stream':
      return uiText('无法读取 ChatGPT 的响应，请重试。', 'Cannot read the ChatGPT response. Try again.');
    case 'response_too_large':
      return uiText('ChatGPT 响应过大，请缩短请求后重试。', 'The ChatGPT response was too large. Try a shorter request.');
    case 'content_filtered':
      return uiText('ChatGPT 因内容策略提前中止了输出。', 'ChatGPT stopped the response because of its content policy.');
    case 'output_truncated':
      return uiText('ChatGPT 输出达到长度上限，可保留已有文字或重试。', 'ChatGPT reached its output limit. You can keep the partial response or try again.');
    case 'response_incomplete':
    case 'stream_interrupted':
      return uiText('ChatGPT 响应中断，可保留已有文字或重试。', 'The ChatGPT response was interrupted. You can keep the partial response or try again.');
    case 'timeout':
      return uiText('等待 ChatGPT 响应超时，请重试。', 'ChatGPT timed out. Try again.');
    case 'cancelled':
      return uiText('已取消请求。', 'Request canceled.');
    case 'rate_limit_exceeded':
      return uiText('ChatGPT 请求过于频繁，请稍后重试。', 'Too many ChatGPT requests. Try again shortly.');
    case 'context_length_exceeded':
      return uiText('请求内容过长，请缩短输入内容后重试。', 'This request is too long. Shorten your input and try again.');
    case 'insufficient_quota':
      return uiText('ChatGPT 额度不足，请检查用量或切换模型服务。', 'You’ve used your ChatGPT quota. Check your usage or switch providers.');
    case 'server_error':
    case 'overloaded_error':
      return uiText('ChatGPT 暂不可用，请稍后重试。', 'ChatGPT is temporarily unavailable. Try again shortly.');
    case 'network_error':
    case 'connection_error':
    case 'unexpected_error':
      return uiText('无法连接 ChatGPT，请检查网络和代理后重试。', 'Cannot reach ChatGPT. Check your connection and proxy settings, then try again.');
  }
}

// Verify and execute the same in-memory bytes even when the file is replaced concurrently.
async function decode(bytes: Buffer, uiText = defaultText): Promise<AccountModule> {
  verifyLoginBytes(bytes, uiText);
  try {
    const specifier = 'data:text/javascript;base64,' + bytes.toString('base64');
    const module = await import(/* @vite-ignore */ specifier);
    if (
      typeof module.createChatGPT !== 'function' ||
      typeof module.ChatGPTError !== 'function' ||
      typeof module.streamResponse !== 'function' ||
      module.CHATGPT_USAGE_URL !== 'https://chatgpt.com/settings/usage'
    ) {
      throw new Error();
    }
    return module;
  } catch {
    throw new Error(uiText('登录组件无法启动，请核对应用版本和 Node.js 环境。',
      'Cannot start the sign-in component. Check the app version and your Node.js installation.'));
  }
}

const installed = supportsCredentialStorage ? readLoginFile() : { state: 'absent' as const };
export let accountModule: AccountModule | undefined;
export let componentState = installed.state;
if (installed.state === 'installed') {
  try {
    accountModule = await decode(installed.bytes);
  } catch {
    componentState = 'invalid';
  }
}

export async function installAccountModule(bytes: Buffer, uiText = defaultText) {
  requireLoginSupport(uiText);
  const content = Buffer.from(bytes);
  const next = await decode(content, uiText);
  installLoginFile(content, undefined, uiText);
  componentState = 'installed';
  accountModule = next;
  return next;
}
