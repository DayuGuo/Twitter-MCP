import {
  AuthorizationError,
  OAuthError,
  authorizationErrorRedirect,
  type TokenExchangeCallbackOptions,
} from '@cloudflare/workers-oauth-provider';
import {
  base64url,
  CALLBACK,
  chatGptCallback,
  currentUser,
  matchesOwner,
  ownerSelector,
  refreshXTokens,
  requestXTokens,
  SCOPES,
  xAuthorizeUrl,
  XTokenError,
} from './auth-x';
import type { Env, GrantProps } from './types';

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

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

export const authHandler = {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/' && req.method === 'GET')
      return message('X Reader MCP. In ChatGPT Plugins add this server: ' + env.PUBLIC_ORIGIN + '/mcp', 200);
    if (!['/authorize', CALLBACK].includes(url.pathname)) return message('Not found.', 404);
    const selector = ownerSelector(env);
    if (!selector || !env.X_CLIENT_ID || !env.X_CLIENT_SECRET)
      return message('Configure the X OAuth client credentials and owner, then retry.', 503);
    const oauth = env.OAUTH_PROVIDER;
    try {
      if (url.pathname === '/authorize' && req.method === 'GET') {
        const auth = await oauth.parseAuthRequest(req);
        if (!chatGptCallback(auth.redirectUri) || auth.scope.some((s) => !SCOPES.includes(s)))
          return message('Unsupported OAuth client or scope.', 400);
        const consent = await oauth.beginConsent(auth);
        consent.headers.set('Content-Type', 'text/html; charset=utf-8');
        consent.headers.set('Cache-Control', 'no-store');
        consent.headers.set(
          'Content-Security-Policy',
          "default-src 'none'; form-action 'self' https://x.com https://chatgpt.com; base-uri 'none'; frame-ancestors 'none'",
        );
        consent.headers.set('Referrer-Policy', 'no-referrer');
        const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect X Reader to ChatGPT</title></head><body>
<h1>Allow ChatGPT to read your X account?</h1>
<p>ChatGPT can read your profile, posts, Following timeline, bookmarks and following list, and search for public posts. Requests use your X API credits. This connection can refresh its read access until revoked.</p>
<p lang="zh-CN">允许 ChatGPT 读取你的 X 个人资料、帖子、「正在关注」时间线、书签和关注列表，并搜索公开帖子。请求使用你的 X API 额度。授权会自动续期，直到你撤销它。</p>
<p>Return to <code>${escapeHtml(auth.redirectUri)}</code>.</p>
<form action="/authorize" method="post"><input type="hidden" name="handle" value="${escapeHtml(consent.handle)}">
<button name="decision" value="approve">Continue with X / 使用 X 继续</button>
<button name="decision" value="deny">Cancel / 取消</button></form></body></html>`;
        return new Response(html, { headers: consent.headers });
      }
      if (url.pathname === '/authorize' && req.method === 'POST') {
        const form = await req.formData();
        const handle = form.get('handle');
        if (typeof handle !== 'string') return message('Restart authorization from ChatGPT.', 400);
        if (form.get('decision') !== 'approve') {
          const denied = await oauth.denyConsent(req, handle);
          return new Response(null, { status: 302, headers: denied.headers });
        }
        const approved = await oauth.approveConsent(req, handle, { scope: SCOPES });
        if (!chatGptCallback(approved.request.redirectUri)) return message('Unsupported OAuth client.', 400);
        const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
        const upstream = await oauth.beginUpstream(approved.request, {
          data: { verifier, selector },
          headers: approved.headers,
        });
        return redirect(upstream.headers, (await xAuthorizeUrl(env, upstream.state, verifier)).href);
      }
      if (url.pathname === CALLBACK && req.method === 'GET') {
        const tx = await oauth.finishUpstream<{ verifier: string; selector: string }>(req);
        if (!chatGptCallback(tx.request.redirectUri) || tx.data.selector !== selector)
          return message('Configuration changed. Reconnect from ChatGPT.', 400, tx.headers);
        if (url.searchParams.has('error'))
          return redirect(tx.headers, authorizationErrorRedirect(tx.request, 'access_denied'));
        const code = url.searchParams.get('code');
        if (!code)
          return message('X returned no authorization code. Reconnect from ChatGPT.', 400, tx.headers);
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
            'X could not verify the signed-in account. Check your X API credits and access, then reconnect from ChatGPT.',
            502,
            tx.headers,
          );
        }
        if (!(await matchesOwner(env, selector, user)))
          return message('This X account is not the configured owner.', 403, tx.headers);
        const props: GrantProps = { ...tokens, userId: user.id, ownerSelector: selector };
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
            'The browser session cookie was missing. Reconnect from ChatGPT and finish in the same browser.',
          'This authorization belongs to a different browser session; start again':
            'The browser session changed. Start a fresh connection from ChatGPT.',
          'This authorization expired or was already used; start again':
            'This sign-in link expired or was already submitted. Open the plugin in ChatGPT and click Connect again.',
        };
        return message(details[err.description] ?? 'The OAuth request could not be validated. Reconnect from ChatGPT.', 400);
      }
      if (err instanceof XTokenError)
        return message(
          'X token exchange failed. Check the X OAuth 2.0 Web App credentials and callback URI, then reconnect from ChatGPT.',
          400,
        );
      return message('Authorization could not be completed. Restart the connection from ChatGPT.', 400);
    }
  },
};

export async function exchangeGrant(options: TokenExchangeCallbackOptions<Env>) {
  const grant = options.props as GrantProps;
  if (
    !grant?.userId ||
    grant.userId !== options.userId ||
    grant.ownerSelector !== ownerSelector(options.env)
  ) {
    throw new OAuthError('invalid_grant', {
      description: 'Owner configuration changed. Reconnect from ChatGPT.',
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
          description: 'X authorization expired. Reconnect from ChatGPT.',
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
