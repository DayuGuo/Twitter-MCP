import type { Env, XTokens } from './types';

export const SCOPES = ['x:read', 'offline_access'];
export const X_SCOPES = 'tweet.read users.read bookmark.read follows.read offline.access';
export const CALLBACK = '/oauth/x/callback';
const encoder = new TextEncoder();

export function ownerSelector(env: Pick<Env, 'OWNER_X_ID' | 'OWNER_X_HANDLE'>): string | undefined {
  if (env.OWNER_X_ID) return /^[1-9][0-9]{0,19}$/.test(env.OWNER_X_ID) ? `id:${env.OWNER_X_ID}` : undefined;
  const handle = env.OWNER_X_HANDLE?.replace(/^@/, '').toLowerCase();
  return handle && /^[a-z0-9_]{1,15}$/.test(handle) ? `handle:${handle}` : undefined;
}

export function chatGptCallback(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    /^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9_-]+)\/?$/.test(
      value,
    )
  );
}

export function validRegistration(metadata: Record<string, unknown>): boolean {
  const redirects = metadata.redirect_uris;
  const scope = metadata.scope;
  return (
    Array.isArray(redirects) &&
    redirects.length > 0 &&
    redirects.every(chatGptCallback) &&
    (scope === undefined ||
      (typeof scope === 'string' &&
        scope
          .split(/\s+/)
          .filter(Boolean)
          .every((s) => SCOPES.includes(s))))
  );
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
