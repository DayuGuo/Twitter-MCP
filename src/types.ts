import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export interface Env {
  OAUTH_KV: KVNamespace;
  X_REFRESH: DurableObjectNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  PUBLIC_ORIGIN: string;
  INSTALLATION_ID?: string;
  X_CLIENT_ID: string;
  X_CLIENT_SECRET: string;
  OWNER_X_ID?: string;
  OWNER_X_HANDLE?: string;
}

export interface XTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface AccessProps {
  userId: string;
  ownerSelector: string;
  accessToken: string;
}

export interface GrantProps extends AccessProps, XTokens {}
