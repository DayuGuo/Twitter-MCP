import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

const origin = 'https://reader.example';
const callback = 'https://chatgpt.com/connector/oauth/fixture';
const resource = `${origin}/mcp`;

function form(values, headers = {}) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(values).toString(),
  };
}

function cookies(response) {
  return response.headers
    .getSetCookie()
    .filter((v) => !v.includes('Max-Age=0'))
    .map((v) => v.split(';')[0])
    .join('; ');
}

// The public callback is exercised in workerd with actual provider/KV/DO bindings.
// Outbound fetch is replaced so the test needs neither X credentials nor API credits.
test('ChatGPT registration, consent, X login, private bookmarks and token renewal', {
  timeout: 30000,
}, async (t) => {
  const bundle = await build({
    entryPoints: ['src/index.ts'],
    bundle: true,
    platform: 'neutral',
    format: 'esm',
    mainFields: ['module', 'main'],
    conditions: ['workerd', 'worker', 'browser'],
    external: ['cloudflare:*', 'node:*'],
    write: false,
  });
  const xCalls = [];
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0].text,
      compatibilityDate: '2026-05-01',
      compatibilityFlags: ['nodejs_compat'],
      kvNamespaces: ['OAUTH_KV'],
      durableObjects: { X_REFRESH: { className: 'XRefreshCoordinator', useSQLite: true } },
      bindings: {
        PUBLIC_ORIGIN: origin,
        OWNER_X_HANDLE: 'reader',
        X_CLIENT_ID: 'fixture-client',
        X_CLIENT_SECRET: 'fixture-secret',
        MCP_BEARER_TOKEN: 'bearer-fixture-token-0123456789abcdef',
        INSTALLATION_ID: 'local-test',
      },
      outboundService: async (request) => {
        const url = new URL(request.url);
        assert.equal(url.origin, 'https://api.x.com');
        xCalls.push(url.pathname);
        if (url.pathname === '/2/oauth2/token') {
          const params = new URLSearchParams(await request.text());
          assert.equal(params.get('grant_type'), 'authorization_code');
          assert.equal(params.get('redirect_uri'), origin + '/oauth/x/callback');
          assert.ok(params.get('code_verifier'));
          assert.match(request.headers.get('Authorization'), /^Basic /);
          return Response.json({
            access_token: 'fixture-x-access',
            refresh_token: 'fixture-x-refresh',
            token_type: 'bearer',
            expires_in: 7200,
          });
        }
        assert.equal(request.headers.get('Authorization'), 'Bearer fixture-x-access');
        if (url.pathname === '/2/users/me') return Response.json({ data: { id: '123', username: 'reader' } });
        if (url.pathname === '/2/users/123/bookmarks')
          return Response.json({ data: [{ id: '456', text: 'Private bookmark fixture' }] });
        throw new Error('Unexpected X API route: ' + url.pathname);
      },
    }),
  );
  t.after(() => mf.dispose());
  const dispatch = (path, options = {}) =>
    mf.dispatchFetch(new URL(path, origin).href, { redirect: 'manual', ...options });
  const token = (values) => dispatch('/oauth/token', form(values));
  const mcp = (accessToken, method, params, id) =>
    dispatch('/mcp', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });

  assert.equal((await (await dispatch('/health')).json()).configured, true);
  assert.equal(
    (await (await dispatch('/.well-known/oauth-protected-resource/mcp')).json()).resource,
    resource,
  );
  const unauthorized = await dispatch('/mcp', { method: 'POST' });
  assert.equal(unauthorized.status, 401);
  assert.match(unauthorized.headers.get('WWW-Authenticate'), /resource_metadata=/);

  const register = (redirectUri) =>
    dispatch('/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'ChatGPT test',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
  assert.equal((await register('https://unrelated.example/callback')).status, 400);
  assert.equal((await register('https://claude.ai/api/mcp/auth_callback')).status, 201);
  assert.equal((await register('http://127.0.0.1:54321/callback/abc')).status, 201);
  assert.equal((await register('https://grok.com/connectors-oauth-exchange-code/')).status, 201);
  assert.equal(
    (
      await dispatch('/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Cursor',
          redirect_uris: [
            'https://www.cursor.com/agents/mcp/oauth/callback',
            'cursor://anysphere.cursor-mcp/oauth/callback',
          ],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        }),
      })
    ).status,
    201,
  );
  assert.equal((await register('cursor://anysphere.cursor-mcp/oauth/callback')).status, 400);
  const unlinked = await mcp('bearer-fixture-token-0123456789abcdef', 'tools/list', {}, 9);
  assert.equal(unlinked.status, 401);
  assert.match(await unlinked.text(), /\/link/);
  const registration = await register(callback);
  assert.equal(registration.status, 201);
  const { client_id } = await registration.json();
  const verifier = randomBytes(48).toString('base64url');
  const authorization = new URL('/authorize', origin);
  authorization.search = new URLSearchParams({
    response_type: 'code',
    client_id,
    state: 'chatgpt-state',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    resource,
    redirect_uri: callback,
    scope: 'x:read offline_access',
  });
  const consent = await dispatch(authorization);
  assert.equal(consent.status, 200);
  const formAction = consent.headers.get('Content-Security-Policy').split(';').map((s) => s.trim())
    .find((directive) => directive.startsWith('form-action '));
  // Chromium checks the redirect destination of a form submission, including a user cancellation.
  assert.deepEqual(
    new Set(formAction.split(/\s+/).slice(1)),
    new Set([
      "'self'",
      'https://x.com',
      'https://chatgpt.com',
      'https://claude.ai',
      'https://www.cursor.com',
      'https://grok.com',
      'http://127.0.0.1:*',
      'http://localhost:*',
    ]),
  );
  const consentHtml = await consent.text();
  assert.match(consentHtml, /Allow this app to read your X account/);
  assert.match(consentHtml, /chatgpt\.com/);
  const handle = /name="handle" value="([^"]+)"/.exec(consentHtml)[1];
  const approval = await dispatch(
    '/authorize',
    form({ handle, decision: 'approve' }, { Cookie: cookies(consent), Origin: origin }),
  );
  assert.equal(approval.status, 302);
  const xLogin = new URL(approval.headers.get('Location'));
  assert.equal(xLogin.origin, 'https://x.com');
  const returnUrl = new URL(xLogin.searchParams.get('redirect_uri'));
  returnUrl.search = new URLSearchParams({ state: xLogin.searchParams.get('state'), code: 'x-fixture-code' });
  const missingCookie = await dispatch(returnUrl);
  assert.equal(missingCookie.status, 400);
  assert.match(await missingCookie.text(), /browser session cookie was missing/);
  const returned = await dispatch(returnUrl, { headers: { Cookie: cookies(approval) } });
  assert.equal(returned.status, 302);
  const downstream = new URL(returned.headers.get('Location'));
  assert.equal(downstream.origin + downstream.pathname, callback);
  assert.equal(downstream.searchParams.get('state'), 'chatgpt-state');
  const usedLink = await dispatch(returnUrl, { headers: { Cookie: cookies(approval) } });
  assert.equal(usedLink.status, 400);
  assert.match(await usedLink.text(), /expired or was already submitted/);

  const grantResponse = await token({
    grant_type: 'authorization_code',
    client_id,
    code: downstream.searchParams.get('code'),
    redirect_uri: callback,
    code_verifier: verifier,
    resource,
  });
  assert.equal(grantResponse.status, 200);
  const grant = await grantResponse.json();
  assert.ok(grant.refresh_token);
  assert.notEqual(grant.access_token, 'fixture-x-access');
  assert.equal((await mcp('invalid', 'tools/list', {}, 1)).status, 401);
  const initialized = await mcp(
    grant.access_token,
    'initialize',
    {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'fixture', version: '1' },
    },
    1,
  );
  assert.equal((await initialized.json()).result.serverInfo.name, 'twitter-x-mcp');
  const bookmarks = await mcp(
    grant.access_token,
    'tools/call',
    { name: 'x_get_bookmarks', arguments: { max_results: 1 } },
    2,
  );
  assert.equal((await bookmarks.json()).result.structuredContent.data[0].text, 'Private bookmark fixture');
  const renewed = await token({
    client_id,
    grant_type: 'refresh_token',
    refresh_token: grant.refresh_token,
    resource,
  });
  assert.equal(renewed.status, 200);
  assert.ok((await renewed.json()).access_token);
  const bearer = await mcp('bearer-fixture-token-0123456789abcdef', 'tools/call', {
    name: 'x_get_me',
    arguments: {},
  }, 3);
  assert.equal((await bearer.json()).result.structuredContent.data.username, 'reader');
  assert.equal((await mcp('not-the-owner-bearer-token-0123456789', 'tools/list', {}, 4)).status, 401);

  const loopback = new URL('/authorize', origin);
  const loopClient = await register('http://127.0.0.1:8787/callback');
  const { client_id: loopId } = await loopClient.json();
  loopback.search = new URLSearchParams({
    response_type: 'code',
    client_id: loopId,
    state: 'loop-state',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update('loop-verifier').digest('base64url'),
    resource,
    redirect_uri: 'http://127.0.0.1:8787/callback',
    scope: 'x:read offline_access',
  });
  const loopConsent = await dispatch(loopback);
  assert.equal(loopConsent.status, 200);
  assert.match(await loopConsent.text(), /on your computer/);

  const link = await dispatch('/link', { method: 'POST' });
  assert.equal(link.status, 302);
  const linkLogin = new URL(link.headers.get('Location'));
  const linkReturn = new URL(linkLogin.searchParams.get('redirect_uri'));
  linkReturn.search = new URLSearchParams({
    state: linkLogin.searchParams.get('state'),
    code: 'x-link-code',
  });
  const linkResult = await dispatch(linkReturn, { headers: { Cookie: cookies(link) } });
  assert.equal(linkResult.status, 200);
  assert.match(await linkResult.text(), /linked/i);
  const linkedBearer = await mcp('bearer-fixture-token-0123456789abcdef', 'tools/call', {
    name: 'x_get_me',
    arguments: {},
  }, 5);
  assert.equal((await linkedBearer.json()).result.structuredContent.data.id, '123');
  assert.deepEqual(xCalls, [
    '/2/oauth2/token',
    '/2/users/me',
    '/2/users/123/bookmarks',
    '/2/users/me',
    '/2/oauth2/token',
    '/2/users/me',
    '/2/users/me',
  ]);
});

test('unset, empty, short, and blank bearer secrets do not unlock MCP', { timeout: 30000 }, async (t) => {
  const bundle = await build({
    entryPoints: ['src/index.ts'],
    bundle: true,
    platform: 'neutral',
    format: 'esm',
    mainFields: ['module', 'main'],
    conditions: ['workerd', 'worker', 'browser'],
    external: ['cloudflare:*', 'node:*'],
    write: false,
  });
  const base = {
    PUBLIC_ORIGIN: origin,
    OWNER_X_HANDLE: 'reader',
    X_CLIENT_ID: 'fixture-client',
    X_CLIENT_SECRET: 'fixture-secret',
    INSTALLATION_ID: 'local-test',
  };
  const cases = [
    ['unset', undefined, 'bearer-fixture-token-0123456789abcdef'],
    ['empty', '', ''],
    ['short', 'short-token', 'short-token'],
    ['blank', ' '.repeat(40), ' '.repeat(40)],
  ];
  for (const [label, secret, presented] of cases) {
    const bindings = { ...base };
    if (secret !== undefined) bindings.MCP_BEARER_TOKEN = secret;
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: bundle.outputFiles[0].text,
        compatibilityDate: '2026-05-01',
        compatibilityFlags: ['nodejs_compat'],
        kvNamespaces: ['OAUTH_KV'],
        durableObjects: { X_REFRESH: { className: 'XRefreshCoordinator', useSQLite: true } },
        bindings,
        outboundService: () => {
          throw new Error('X was called for ' + label);
        },
      }),
    );
    t.after(() => mf.dispose());
    const response = await mf.dispatchFetch(new URL('/mcp', origin).href, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + presented,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const body = await response.text();
    assert.equal(response.status, 401, label + ' ' + body);
    assert.doesNotMatch(body, /\/link|twitter-x-mcp/, label);
  }
});
