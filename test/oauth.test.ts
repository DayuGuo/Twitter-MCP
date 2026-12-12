import assert from 'node:assert/strict';
import test from 'node:test';
import { XRefreshCoordinator } from '../src/auth-coordinator';
import {
  CALLBACK,
  X_SCOPES,
  allowedClientCallback,
  currentUser,
  ownerSelector,
  requestXTokens,
  secretsEqual,
  validRegistration,
  xAuthorizeUrl,
} from '../src/auth-x';
import type { Env } from '../src/types';

const env = {
  PUBLIC_ORIGIN: 'https://x-reader.example',
  OWNER_X_HANDLE: '@reader',
  X_CLIENT_ID: 'public-client',
  X_CLIENT_SECRET: 'fixture-only',
} as Env;

test('DCR accepts documented MCP client callbacks and read scopes only', () => {
  for (const uri of [
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com/connector/oauth/cb-123_A',
    'https://claude.ai/api/mcp/auth_callback',
    'https://www.cursor.com/agents/mcp/oauth/callback',
    'https://grok.com/connectors-oauth-exchange-code/',
    'http://127.0.0.1:54321/callback',
    'http://127.0.0.1/callback/XuuuHAzzHOni',
    'http://localhost:8787/callback',
    'http://[::1]:3118/callback',
  ])
    assert.equal(allowedClientCallback(uri), true, uri);
  for (const uri of [
    'https://chatgpt.com.evil.example/connector/oauth/a',
    'https://other.example/connector/oauth/a',
    'https://claude.com/api/mcp/auth_callback',
    'https://chatgpt.com/connector/oauth/../../other',
    'https://chatgpt.com/connector/oauth/a?redirect=https://other.example',
    'http://chatgpt.com/connector/oauth/a',
    'http://127.0.0.1.evil/callback',
    'http://127.0.0.1/steal',
    'http://127.0.0.1/callback/../../other',
    'http://127.0.0.1/callback?next=https://evil.example',
    'https://user:pass@claude.ai/api/mcp/auth_callback',
    'cursor://anysphere.cursor-mcp/oauth/callback',
  ])
    assert.equal(allowedClientCallback(uri), false, uri);
  const allowed = 'https://chatgpt.com/connector/oauth/a';
  assert.ok(validRegistration({ redirect_uris: [allowed], scope: 'x:read offline_access' }));
  assert.ok(
    validRegistration({
      redirect_uris: [
        'https://www.cursor.com/agents/mcp/oauth/callback',
        'cursor://anysphere.cursor-mcp/oauth/callback',
      ],
    }),
  );
  assert.equal(validRegistration({ redirect_uris: ['cursor://anysphere.cursor-mcp/oauth/callback'] }), false);
  assert.equal(validRegistration({ redirect_uris: [allowed, 'https://other.example/'] }), false);
  assert.equal(validRegistration({ redirect_uris: [allowed], scope: 'x:write' }), false);
});

test('a missing, empty, short, or blank bearer secret never matches', async () => {
  const long = 'a'.repeat(32);
  assert.equal(await secretsEqual(long, undefined), false);
  assert.equal(await secretsEqual('', ''), false);
  assert.equal(await secretsEqual('short-token', 'short-token'), false);
  assert.equal(await secretsEqual('x'.repeat(31), 'x'.repeat(31)), false);
  assert.equal(await secretsEqual(' '.repeat(40), ' '.repeat(40)), false);
  assert.equal(await secretsEqual(long, long), true);
  assert.equal(await secretsEqual(`${long}x`, long), false);
});

test('X authorization uses its stable Worker callback, readonly scopes and S256 proof', async () => {
  const url = await xAuthorizeUrl(env, 'state-123', 'random-verifier');
  assert.equal(url.origin, 'https://x.com');
  assert.equal(url.searchParams.get('redirect_uri'), env.PUBLIC_ORIGIN + CALLBACK);
  assert.equal(url.searchParams.get('scope'), X_SCOPES);
  assert.equal(url.searchParams.get('state'), 'state-123');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.notEqual(url.searchParams.get('code_challenge'), 'random-verifier');
  assert.equal(url.searchParams.has('client_secret'), false);
});

test('X token exchange uses Basic client authentication, keeps or updates refresh token, rejects missing refresh at login', async () => {
  const upstream = { token_type: 'bearer', access_token: 'fixture-access', expires_in: 7200 };
  const original = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'previous-fixture' });
  const mockFetch = async (input: RequestInfo | URL, options?: RequestInit) => {
    assert.equal(input, 'https://api.x.com/2/oauth2/token');
    assert.match(new Headers(options?.headers).get('Authorization')!, /^Basic /);
    assert.equal((options?.body as URLSearchParams).has('client_secret'), false);
    return Response.json(upstream);
  };
  assert.equal((await requestXTokens(env, original, mockFetch)).refreshToken, 'previous-fixture');
  assert.equal(
    (
      await requestXTokens(env, original, async () =>
        Response.json({ ...upstream, refresh_token: 'rotated-fixture' }),
      )
    ).refreshToken,
    'rotated-fixture',
  );
  await assert.rejects(
    requestXTokens(env, new URLSearchParams({ grant_type: 'authorization_code' }), mockFetch),
  );
  await assert.rejects(
    currentUser('fixture-access', async () =>
      Response.json({ data: { id: 'nonnumeric', username: 'reader' } }),
    ),
  );
});

function fakeCoordinator() {
  const map = new Map<string, unknown>();
  const storage = {
    get: async (key: string) => map.get(key),
    put: async (key: string, value: unknown) => {
      map.set(key, value);
    },
    delete: async (key: string) => {
      map.delete(key);
    },
    transaction: async (run: Function) => run(storage),
    setAlarm: async () => undefined,
  };
  return { coordinator: new XRefreshCoordinator({ storage } as unknown as DurableObjectState, env), map };
}

test('handle based setup pins the immutable owner ID and rejects a recycled handle', async () => {
  assert.equal(ownerSelector(env), 'handle:reader');
  assert.equal(ownerSelector({ OWNER_X_ID: '456', OWNER_X_HANDLE: 'reader' }), 'id:456');
  assert.equal(ownerSelector({ OWNER_X_ID: 'bad', OWNER_X_HANDLE: 'reader' }), undefined);
  const { coordinator } = fakeCoordinator();
  const claim = async (userId: string, matchesHandle: boolean) =>
    coordinator.fetch(
      new Request('https://internal/owner', {
        method: 'POST',
        body: JSON.stringify({ userId, matchesHandle }),
      }),
    );
  assert.equal((await claim('333', false)).status, 403);
  assert.equal((await claim('123', true)).status, 204);
  assert.equal((await claim('456', true)).status, 403);
  assert.equal((await claim('123', false)).status, 204);
});

test('owner session is stored as ciphertext and round-trips for the same secret', async () => {
  const { coordinator, map } = fakeCoordinator();
  const session = {
    userId: '123',
    accessToken: 'super-secret-access',
    refreshToken: 'super-secret-refresh',
    expiresAt: Date.now() + 7200_000,
  };
  const denied = await coordinator.fetch(
    new Request('https://internal/session', { method: 'PUT', body: JSON.stringify({ ...session, userId: 'nope' }) }),
  );
  assert.equal(denied.status, 400);
  const saved = await coordinator.fetch(
    new Request('https://internal/session', { method: 'PUT', body: JSON.stringify(session) }),
  );
  assert.equal(saved.status, 204);
  const stored = map.get('session') as { accessToken?: string; ciphertext: ArrayBuffer };
  assert.equal(stored.accessToken, undefined);
  assert.equal(new TextDecoder().decode(stored.ciphertext).includes('super-secret-access'), false);
  assert.deepEqual(await (await coordinator.fetch(new Request('https://internal/session'))).json(), session);
});

test('concurrent and retried refreshes share a single upstream rotation and persist only ciphertext', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({
      access_token: 'new-access-fixture',
      refresh_token: 'new-refresh-fixture',
      token_type: 'bearer',
      expires_in: 7200,
    });
  });
  const { coordinator, map } = fakeCoordinator();
  const rotate = () =>
    coordinator.fetch(
      new Request('https://internal/refresh', { method: 'POST', body: 'previous-refresh-fixture' }),
    );
  const [a, b] = await Promise.all([rotate(), rotate()]);
  const first = await a.json();
  assert.deepEqual(await b.json(), first);
  assert.deepEqual(await (await rotate()).json(), first);
  assert.equal(calls, 1);
  assert.equal(JSON.stringify([...map.values()]).includes('fixture'), false);
});
