import {
  AuthorizationError,
  ExternalTokenError,
  OAuthError,
  authorizationErrorRedirect,
  type ConsentDescription,
  type ResolveExternalTokenInput,
  type TokenExchangeCallbackOptions,
} from '@cloudflare/workers-oauth-provider';
import {
  allowedClientCallback,
  base64url,
  CALLBACK,
  currentUser,
  loadOwnerSession,
  matchesOwner,
  ownerSelector,
  refreshXTokens,
  requestXTokens,
  saveOwnerSession,
  SCOPES,
  secretsEqual,
  xAuthorizeUrl,
  XTokenError,
} from './auth-x';
import type { AccessProps, Env, GrantProps } from './types';

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const FORM_ACTION =
  "'self' https://x.com https://chatgpt.com https://claude.ai https://www.cursor.com https://grok.com http://127.0.0.1:* http://localhost:*";
const LINK_TTL = 600;

function redirect(headers: Headers, target: string): Response {
  headers.set('Location', target);
  headers.set('Cache-Control', 'no-store');
  headers.set('Referrer-Policy', 'no-referrer');
  return new Response(null, { status: 302, headers });
}
function message(text: string, status: number, headers = new Headers()): Response {
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('Referrer-Policy', 'no-referrer');
  return new Response(text, { status, headers });
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get('Cookie');
  if (!header) return;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
}

function linkCookie(state: string, maxAge: number): string {
  return `x_link=${state}; HttpOnly; Secure; SameSite=Lax; Path=${CALLBACK}; Max-Age=${maxAge}`;
}

function consentPage(details: ConsentDescription, handle: string): string {
  const name = escapeHtml(details.clientName);
  const host = escapeHtml(details.redirectHost);
  const unverified = details.clientDomain
    ? `Published by ${escapeHtml(details.clientDomain)}.`
    : 'This app registered itself. Its name is not verified.';
  const loopback = details.redirectIsLoopback
    ? '<p><strong>This sends access to an app on your computer.</strong> Any local program can listen on that port. Continue only if you just started signing in from that app.</p><p lang="zh-CN"><strong>授权会回到你这台电脑上的应用。</strong>本机任何程序都可能占用该端口。请确认是你刚刚发起的登录。</p>'
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect X Reader</title></head><body>
<h1>Allow this app to read your X account?</h1>
<p>${unverified} Access returns to <strong>${host}</strong> (<code>${escapeHtml(details.redirectUri)}</code>).</p>
<p>Requested name: <code>${name}</code>. It can read your profile, posts, Following timeline, bookmarks and following list, and search public posts. Requests use your X API credits. Read access refreshes until you revoke it.</p>
<p lang="zh-CN">允许这个应用读取你的 X 个人资料、帖子、「正在关注」时间线、书签和关注列表，并搜索公开帖子。请求使用你的 X API 额度。读取授权会自动续期，直到你撤销它。</p>
${loopback}
<form action="/authorize" method="post"><input type="hidden" name="handle" value="${escapeHtml(handle)}">
<button name="decision" value="approve">Continue with X / 使用 X 继续</button>
<button name="decision" value="deny">Cancel / 取消</button></form></body></html>`;
}

async function handleLink(req: Request, env: Env): Promise<Response> {
  const selector = ownerSelector(env);
  if (!selector || !env.X_CLIENT_ID || !env.X_CLIENT_SECRET)
    return message('Configure the X OAuth client credentials and owner, then open /link again.', 503);
  if (req.method === 'GET') {
    const headers = new Headers();
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    headers.set('Content-Security-Policy', "default-src 'none'; form-action 'self' https://x.com; base-uri 'none'; frame-ancestors 'none'");
    headers.set('Referrer-Policy', 'no-referrer');
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Link X Reader</title></head><body>
<h1>Link your X account</h1>
<p>This stores read access on your Worker for clients that send your bearer token. It does not show the token.</p>
<p lang="zh-CN">这一步把 X 的读取授权保存在你的 Worker 上，供使用 bearer token 的客户端调用。页面不会显示 token。</p>
<form action="/link" method="post"><button>Continue with X / 使用 X 继续</button></form></body></html>`;
    return new Response(html, { headers });
  }
  if (req.method !== 'POST') return message('Method not allowed.', 405);
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.OAUTH_KV.put(`link:${state}`, JSON.stringify({ verifier }), { expirationTtl: LINK_TTL });
  const headers = new Headers();
  headers.append('Set-Cookie', linkCookie(state, LINK_TTL));
  return redirect(headers, (await xAuthorizeUrl(env, state, verifier)).href);
}

async function finishLink(req: Request, env: Env, url: URL): Promise<Response | null> {
  const state = url.searchParams.get('state');
  if (!state || !/^[A-Za-z0-9_-]{32,128}$/.test(state)) return null;
  const raw = await env.OAUTH_KV.get(`link:${state}`);
  if (!raw) return null;
  await env.OAUTH_KV.delete(`link:${state}`);
  const headers = new Headers();
  headers.append('Set-Cookie', linkCookie('', 0));
  if (readCookie(req, 'x_link') !== state)
    return message('This sign-in link does not match this browser. Open /link and start again.', 400, headers);
  let verifier: string;
  try {
    const parsed = JSON.parse(raw) as { verifier?: unknown };
    if (typeof parsed.verifier !== 'string' || !parsed.verifier) throw new Error('expired');
    verifier = parsed.verifier;
  } catch {
    return message('This sign-in link expired. Open /link and start again.', 400, headers);
  }
  const selector = ownerSelector(env);
  if (!selector) return message('Configure the owner, then open /link again.', 503, headers);
  if (url.searchParams.has('error'))
    return message('X did not approve access. Open /link and try again.', 400, headers);
  const code = url.searchParams.get('code');
  if (!code) return message('X returned no authorization code. Open /link and try again.', 400, headers);
  const tokens = await requestXTokens(
    env,
    new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: env.PUBLIC_ORIGIN + CALLBACK,
      code_verifier: verifier,
    }),
  );
  let user;
  try {
    user = await currentUser(tokens.accessToken);
  } catch {
    return message(
      'X could not verify the signed-in account. Check your X API credits and access, then open /link again.',
      502,
      headers,
    );
  }
  if (!(await matchesOwner(env, selector, user)))
    return message('This X account is not the configured owner.', 403, headers);
  await saveOwnerSession(env, selector, { ...tokens, userId: user.id });
  return message(
    'This X account is linked. Bearer-token clients can call the MCP endpoint. You can close this page.',
    200,
    headers,
  );
}

export const authHandler = {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/' && req.method === 'GET')
      return message('X Reader MCP. Connect a client to ' + env.PUBLIC_ORIGIN + '/mcp', 200);
    if (url.pathname === '/link') return handleLink(req, env);
    if (!['/authorize', CALLBACK].includes(url.pathname)) return message('Not found.', 404);
    const selector = ownerSelector(env);
    if (!selector || !env.X_CLIENT_ID || !env.X_CLIENT_SECRET)
      return message('Configure the X OAuth client credentials and owner, then retry.', 503);
    const oauth = env.OAUTH_PROVIDER;
    try {
      if (url.pathname === '/authorize' && req.method === 'GET') {
        const auth = await oauth.parseAuthRequest(req);
        if (!allowedClientCallback(auth.redirectUri) || auth.scope.some((s) => !SCOPES.includes(s)))
          return message('Unsupported OAuth client or scope.', 400);
        const details = await oauth.describeConsent(auth);
        const consent = await oauth.beginConsent(auth);
        consent.headers.set('Content-Type', 'text/html; charset=utf-8');
        consent.headers.set('Cache-Control', 'no-store');
        consent.headers.set(
          'Content-Security-Policy',
          `default-src 'none'; form-action ${FORM_ACTION}; base-uri 'none'; frame-ancestors 'none'`,
        );
        consent.headers.set('Referrer-Policy', 'no-referrer');
        return new Response(consentPage(details, consent.handle), { headers: consent.headers });
      }
      if (url.pathname === '/authorize' && req.method === 'POST') {
        const form = await req.formData();
        const handle = form.get('handle');
        if (typeof handle !== 'string') return message('Restart authorization from your MCP client.', 400);
        if (form.get('decision') !== 'approve') {
          const denied = await oauth.denyConsent(req, handle);
          return new Response(null, { status: 302, headers: denied.headers });
        }
        const approved = await oauth.approveConsent(req, handle, { scope: SCOPES });
        if (!allowedClientCallback(approved.request.redirectUri)) return message('Unsupported OAuth client.', 400);
        const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
        const upstream = await oauth.beginUpstream(approved.request, {
          data: { verifier, selector },
          headers: approved.headers,
        });
        return redirect(upstream.headers, (await xAuthorizeUrl(env, upstream.state, verifier)).href);
      }
      if (url.pathname === CALLBACK && req.method === 'GET') {
        const linked = await finishLink(req, env, url);
        if (linked) return linked;
        const tx = await oauth.finishUpstream<{ verifier: string; selector: string }>(req);
        if (!allowedClientCallback(tx.request.redirectUri) || tx.data.selector !== selector)
          return message('Configuration changed. Reconnect from your MCP client.', 400, tx.headers);
        if (url.searchParams.has('error'))
          return redirect(tx.headers, authorizationErrorRedirect(tx.request, 'access_denied'));
        const code = url.searchParams.get('code');
        if (!code)
          return message('X returned no authorization code. Reconnect from your MCP client.', 400, tx.headers);
        const tokens = await requestXTokens(
          env,
          new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: env.PUBLIC_ORIGIN + CALLBACK,
            code_verifier: tx.data.verifier,
          }),
        );
        let user;
        try {
          user = await currentUser(tokens.accessToken);
        } catch {
          return message(
            'X could not verify the signed-in account. Check your X API credits and access, then reconnect.',
            502,
            tx.headers,
          );
        }
        if (!(await matchesOwner(env, selector, user)))
          return message('This X account is not the configured owner.', 403, tx.headers);
        const props: GrantProps = { ...tokens, userId: user.id, ownerSelector: selector };
        try {
          await saveOwnerSession(env, selector, { ...tokens, userId: user.id });
        } catch {
          /* The client grant below still completes. Bearer clients can open /link. */
        }
        const grant = await oauth.completeAuthorization({
          request: tx.request,
          userId: user.id,
          metadata: {},
          scope: tx.request.scope,
          props,
        });
        return redirect(tx.headers, grant.redirectTo);
      }
      return message('Method not allowed.', 405);
    } catch (err) {
      if (err instanceof AuthorizationError) {
        if (err.redirectTo) return redirect(new Headers(), err.redirectTo);
        // These descriptions are fixed strings from the provider. Other errors may contain request data.
        const details: Record<string, string> = {
          'This authorization was not started in this browser; start again':
            'The browser session cookie was missing. Reconnect from your MCP client and finish in the same browser.',
          'This authorization belongs to a different browser session; start again':
            'The browser session changed. Start a fresh connection from your MCP client.',
          'This authorization expired or was already used; start again':
            'This sign-in link expired or was already submitted. Start the connection again.',
        };
        return message(details[err.description] ?? 'The OAuth request could not be validated. Reconnect from your MCP client.', 400);
      }
      if (err instanceof XTokenError)
        return message(
          'X token exchange failed. Check the X OAuth 2.0 Web App credentials and callback URI, then try the connection again.',
          400,
        );
      return message('Authorization could not be completed. Restart the connection from your MCP client.', 400);
    }
  },
};

export async function resolveOwnerBearer(
  input: ResolveExternalTokenInput<Env>,
): Promise<{ props: AccessProps; audience: string } | null> {
  if (!(await secretsEqual(input.token, input.env.MCP_BEARER_TOKEN))) return null;
  const selector = ownerSelector(input.env);
  if (!selector || !input.env.PUBLIC_ORIGIN) return null;
  let session = await loadOwnerSession(input.env, selector);
  if (!session) {
    throw new ExternalTokenError('invalid_token', {
      description: 'X account is not linked. Open /link in a browser and approve the configured owner account.',
      statusCode: 401,
    });
  }
  if (session.expiresAt - Date.now() < 120000) {
    try {
      session = { ...session, ...(await refreshXTokens(input.env, session.refreshToken)) };
      await saveOwnerSession(input.env, selector, session);
    } catch (error) {
      if (error instanceof XTokenError && error.invalidGrant) {
        throw new ExternalTokenError('invalid_token', {
          description: 'X authorization expired. Open /link and approve the configured owner account again.',
          statusCode: 401,
        });
      }
      throw new ExternalTokenError('temporarily_unavailable', {
        description: 'X token renewal is temporarily unavailable.',
        statusCode: 503,
      });
    }
  }
  return {
    audience: input.env.PUBLIC_ORIGIN + '/mcp',
    props: {
      userId: session.userId,
      ownerSelector: selector,
      accessToken: session.accessToken,
      authMethod: 'owner-bearer',
    },
  };
}

export async function exchangeGrant(options: TokenExchangeCallbackOptions<Env>) {
  const grant = options.props as GrantProps;
  if (
    !grant?.userId ||
    grant.userId !== options.userId ||
    grant.ownerSelector !== ownerSelector(options.env)
  ) {
    throw new OAuthError('invalid_grant', {
      description: 'Owner configuration changed. Reconnect from your MCP client.',
    });
  }
  let tokens = {
    accessToken: grant.accessToken,
    refreshToken: grant.refreshToken,
    expiresAt: grant.expiresAt,
  };
  // A refresh request can arrive early; use the existing X session up to its safety margin.
  if (tokens.expiresAt - Date.now() < 120000) {
    try {
      tokens = await refreshXTokens(options.env, tokens.refreshToken);
    } catch (error) {
      if (error instanceof XTokenError && error.invalidGrant)
        throw new OAuthError('invalid_grant', {
          description: 'X authorization expired. Reconnect from your MCP client.',
        });
      throw new OAuthError('temporarily_unavailable', {
        statusCode: 503,
        description: 'X token renewal is temporarily unavailable.',
      });
    }
  }
  return {
    newProps: { ...grant, ...tokens },
    accessTokenProps: {
      userId: grant.userId,
      ownerSelector: grant.ownerSelector,
      accessToken: tokens.accessToken,
    },
    accessTokenTTL: Math.max(60, Math.floor((tokens.expiresAt - Date.now()) / 1000) - 30),
  };
}
