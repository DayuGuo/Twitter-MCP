import type { Env, OwnerSession, XTokens } from './types';

export const SCOPES = ['x:read', 'offline_access'];
export const X_SCOPES = 'tweet.read users.read bookmark.read follows.read offline.access';
export const CALLBACK = '/oauth/x/callback';
const encoder = new TextEncoder();

export function ownerSelector(env: Pick<Env, 'OWNER_X_ID' | 'OWNER_X_HANDLE'>): string | undefined {
  if (env.OWNER_X_ID) return /^[1-9][0-9]{0,19}$/.test(env.OWNER_X_ID) ? `id:${env.OWNER_X_ID}` : undefined;
  const handle = env.OWNER_X_HANDLE?.replace(/^@/, '').toLowerCase();
  return handle && /^[a-z0-9_]{1,15}$/.test(handle) ? `handle:${handle}` : undefined;
}

// HTTPS callbacks published by the client vendors. Grok's connector docs do not
// list a redirect URI; the grok.com path is the one Grok submits to DCR.
const EXACT_HTTPS_CALLBACKS = new Set([
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://claude.ai/api/mcp/auth_callback',
  'https://www.cursor.com/agents/mcp/oauth/callback',
  'https://grok.com/connectors-oauth-exchange-code',
]);
// Cursor registers this beside its HTTPS and loopback callbacks. Codes are never sent here.
const CURSOR_PRIVATE_USE = 'cursor://anysphere.cursor-mcp/oauth/callback';

function callbackUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 512) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  return url;
}

/** Redirects that may receive an authorization code. */
export function allowedClientCallback(value: unknown): boolean {
  const url = callbackUrl(value);
  if (!url) return false;
  if (url.protocol === 'https:') {
    const exact = url.origin + url.pathname.replace(/\/+$/, '');
    return (
      EXACT_HTTPS_CALLBACKS.has(exact) ||
      /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(exact)
    );
  }
  if (url.protocol !== 'http:') return false;
  const host = url.hostname.toLowerCase();
  // RFC 8252: ignore the port on loopback. Only the documented callback paths.
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') return false;
  const path = url.pathname.replace(/\/+$/, '') || '/';
  return /^\/callback(?:\/[A-Za-z0-9_-]+)?$/.test(path);
}

function registrableRedirect(value: unknown): boolean {
  return allowedClientCallback(value) || value === CURSOR_PRIVATE_USE || value === CURSOR_PRIVATE_USE + '/';
}

export function validRegistration(metadata: Record<string, unknown>): boolean {
  const redirects = metadata.redirect_uris;
  const scope = metadata.scope;
  return (
    Array.isArray(redirects) &&
    redirects.length > 0 &&
    redirects.every(registrableRedirect) &&
    redirects.some(allowedClientCallback) &&
    (scope === undefined ||
      (typeof scope === 'string' &&
        scope
          .split(/\s+/)
          .filter(Boolean)
          .every((s) => SCOPES.includes(s))))
  );
}

export async function secretsEqual(presented: string, secret: string | undefined): Promise<boolean> {
  // Blank, whitespace-only, and short values never match, even when both sides are identical.
  if (!secret || secret.trim().length < 32 || secret.length > 512) return false;
  if (presented.trim().length < 32 || presented.length > 512) return false;
  const [left, right] = await Promise.all([hash(secret), hash(presented)]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export async function hash(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest('SHA-256', encoder.encode(text));
}

export async function xAuthorizeUrl(env: Env, state: string, verifier: string): Promise<URL> {
  const url = new URL('https://x.com/i/oauth2/authorize');
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: env.X_CLIENT_ID,
    redirect_uri: env.PUBLIC_ORIGIN + CALLBACK,
    scope: X_SCOPES,
    state,
    code_challenge: base64url(new Uint8Array(await hash(verifier))),
    code_challenge_method: 'S256',
  }).toString();
  return url;
}

// Caller chooses how to disclose invalid grants versus retryable upstream failures.
export class XTokenError extends Error {
  constructor(readonly invalidGrant: boolean) {
    super('X token exchange failed.');
  }
}

export async function requestXTokens(
  env: Env,
  parameters: URLSearchParams,
  fetcher: typeof fetch = fetch,
): Promise<XTokens> {
  const credentials = btoa(
    `${encodeURIComponent(env.X_CLIENT_ID)}:${encodeURIComponent(env.X_CLIENT_SECRET)}`,
  );
  const response = await fetcher('https://api.x.com/2/oauth2/token', {
    method: 'POST',
    redirect: 'manual',
    headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: parameters,
    signal: AbortSignal.timeout(15000),
  });
  const body = (await response.json().catch(() => null)) as {
    error?: unknown;
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
    token_type?: unknown;
  } | null;
  if (!response.ok) throw new XTokenError(response.status === 400 && body?.error === 'invalid_grant');
  const refreshToken = body?.refresh_token ?? parameters.get('refresh_token');
  if (
    typeof body?.access_token !== 'string' ||
    !body.access_token ||
    typeof refreshToken !== 'string' ||
    !refreshToken ||
    typeof body.expires_in !== 'number' ||
    !Number.isFinite(body.expires_in) ||
    body.expires_in < 90 ||
    typeof body.token_type !== 'string' ||
    body.token_type.toLowerCase() !== 'bearer'
  )
    throw new XTokenError(false);
  return { accessToken: body.access_token, refreshToken, expiresAt: Date.now() + body.expires_in * 1000 };
}

export interface XUser {
  id: string;
  username: string;
}
export async function currentUser(token: string, fetcher: typeof fetch = fetch): Promise<XUser> {
  const response = await fetcher('https://api.x.com/2/users/me', {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw new Error('X could not verify the signed-in account. Check X API credits and access.');
  const data = ((await response.json()) as { data?: Partial<XUser> }).data;
  if (
    typeof data?.id !== 'string' ||
    !/^[1-9][0-9]{0,19}$/.test(data.id) ||
    typeof data.username !== 'string'
  )
    throw new Error('Invalid X identity response.');
  return { id: data.id, username: data.username };
}

export async function matchesOwner(env: Env, selector: string, user: XUser): Promise<boolean> {
  if (selector.startsWith('id:')) return selector === `id:${user.id}`;
  const id = env.X_REFRESH.idFromName(`owner:${env.PUBLIC_ORIGIN}:${selector}`);
  const result = await env.X_REFRESH.get(id).fetch('https://internal/owner', {
    method: 'POST',
    body: JSON.stringify({
      userId: user.id,
      matchesHandle: selector === `handle:${user.username.toLowerCase()}`,
    }),
  });
  if (!result.ok && result.status !== 403) throw new Error('Owner verification unavailable.');
  return result.ok;
}

function ownerObject(env: Env, selector: string) {
  return env.X_REFRESH.get(env.X_REFRESH.idFromName(`owner:${env.PUBLIC_ORIGIN}:${selector}`));
}

export async function saveOwnerSession(env: Env, selector: string, session: OwnerSession): Promise<void> {
  const result = await ownerObject(env, selector).fetch('https://internal/session', {
    method: 'PUT',
    body: JSON.stringify(session),
  });
  if (!result.ok) throw new Error('Could not store the X session.');
}

export async function loadOwnerSession(env: Env, selector: string): Promise<OwnerSession | undefined> {
  const result = await ownerObject(env, selector).fetch('https://internal/session');
  if (result.status === 404) return;
  if (!result.ok) throw new Error('Owner session is unavailable.');
  return result.json<OwnerSession>();
}

export async function refreshXTokens(env: Env, refreshToken: string): Promise<XTokens> {
  const name = base64url(new Uint8Array(await hash(`x-refresh-id:${refreshToken}`)));
  const id = env.X_REFRESH.idFromName(`refresh:${name}`);
  const result = await env.X_REFRESH.get(id).fetch('https://internal/refresh', {
    method: 'POST',
    body: refreshToken,
  });
  if (!result.ok) throw new XTokenError(result.status === 401);
  return result.json<XTokens>();
}
