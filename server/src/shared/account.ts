export interface SessionError {
  code: string;
  message: string;
  retryable: boolean;
  status?: number;
}

export interface SessionIdentity {
  name?: string;
  email?: string;
}

export interface SessionState {
  status: 'disconnected' | 'connecting' | 'connected' | 'reauth_required';
  sharing: boolean;
  profileId?: string;
  profileLabel?: string;
  identity?: SessionIdentity;
  error?: SessionError;
}

export interface LoginProfile {
  id: string;
  label: string;
  status: SessionState['status'];
  sharing: boolean;
  identity?: SessionIdentity;
  requiresNewRegistration?: boolean;
  pending?: boolean;
}

export interface ChatGPTModel {
  slug: string;
  displayName: string;
}

// Implemented by the operating system credential store. No plaintext fallback.
export interface CredentialEncryption {
  id: string;
  isAvailable(): Promise<boolean> | boolean;
  encrypt(plain: string): Promise<Uint8Array> | Uint8Array;
  decrypt(data: Uint8Array): Promise<string> | string;
}
