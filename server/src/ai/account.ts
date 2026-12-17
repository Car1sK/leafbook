import { installLoginFile, readLoginFile, requireLoginSupport, supportsCredentialStorage, verifyLoginBytes } from './account-install.js';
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

// Verify and execute the same in-memory bytes even when the file is replaced concurrently.
async function decode(bytes: Buffer): Promise<AccountModule> {
  verifyLoginBytes(bytes);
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
    throw new Error('登录组件无法启动，请核对应用版本和 Node.js 环境。');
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
if (componentState === 'invalid') {
  console.warn('[LeafBook] 登录组件过期或损坏。请在设置中重新安装，仍可使用 API Key 和本机 Ollama。');
}

export async function installAccountModule(bytes: Buffer) {
  requireLoginSupport();
  const content = Buffer.from(bytes);
  const next = await decode(content);
  installLoginFile(content);
  componentState = 'installed';
  accountModule = next;
  return next;
}
