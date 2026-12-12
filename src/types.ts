import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export interface Env {
  OAUTH_KV: KVNamespace;
  X_REFRESH: DurableObjectNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  PUBLIC_ORIGIN: string;
  INSTALLATION_ID?: string;
  X_CLIENT_ID: string;
  X_CLIENT_SECRET: string;
  /** Optional static credential for MCP clients that cannot complete OAuth. */
  MCP_BEARER_TOKEN?: string;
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
  /** Set only for the owner bearer credential, which carries no OAuth scope list. */
  authMethod?: 'owner-bearer';
}

export interface OwnerSession extends XTokens {
  userId: string;
}

export interface GrantProps extends AccessProps, XTokens {}
