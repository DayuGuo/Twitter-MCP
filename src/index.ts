import OAuthProvider from '@cloudflare/workers-oauth-provider';
import { ownerSelector, SCOPES, validRegistration } from './auth-x';
import { authHandler, exchangeGrant, resolveOwnerBearer } from './oauth';
import { handleXMcp } from './x-mcp';
import type { AccessProps, Env } from './types';

export { XRefreshCoordinator } from './auth-coordinator';

const authenticatedMcp = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (new URL(request.url).pathname !== '/mcp') return new Response('Not found.', { status: 404 });
    if (!env.X_CLIENT_ID || !env.X_CLIENT_SECRET)
      return new Response('X OAuth credentials are missing.', { status: 503 });
    const identity = ctx as ExecutionContext & { auth?: { scope: string[] }; props?: AccessProps };
    const props = identity.props;
    if (!props?.accessToken || !props.userId || props.ownerSelector !== ownerSelector(env))
      return new Response('Forbidden.', { status: 403 });
    // The provider leaves scope empty for a validated external bearer credential.
    const scopeOk = props.authMethod === 'owner-bearer' || Boolean(identity.auth?.scope.includes('x:read'));
    if (!scopeOk) return new Response('Forbidden.', { status: 403 });
    return handleXMcp(request, props.accessToken, props.userId);
  },
};

export function providerFor(origin: string): OAuthProvider<Env> {
  return new OAuthProvider<Env>({
    apiRoute: '/mcp',
    apiHandler: authenticatedMcp,
    defaultHandler: authHandler,
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    resourceMetadata: { resource: origin + '/mcp', authorization_servers: [origin] },
    requiredScopes: ['x:read'],
    scopesSupported: SCOPES,
    resolveExternalToken: resolveOwnerBearer,
    clientRegistrationCallback: ({ clientMetadata }) => {
      if (!validRegistration(clientMetadata))
        return { description: 'Only supported MCP client callbacks and read scopes are allowed.' };
    },
    accessTokenTTL: 3600,
    refreshTokenTTL: 90 * 86400,
    refreshTokenIdleTTL: 90 * 86400,
    tokenExchangeCallback: exchangeGrant,
  });
}

function publicOrigin(raw: string | undefined): string | undefined {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.username && !url.password && url.origin === raw.replace(/\/$/, ''))
      return url.origin;
  } catch {
    /* Incomplete setup. */
  }
}

let cached: { origin: string; provider: OAuthProvider<Env> } | undefined;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const origin = publicOrigin(env.PUBLIC_ORIGIN);
    const url = new URL(request.url);
    const configured = Boolean(origin && ownerSelector(env) && env.X_CLIENT_ID && env.X_CLIENT_SECRET);
    if (url.pathname === '/health' && request.method === 'GET') {
      return Response.json(
        { service: 'twitter-x-mcp', installation_id: env.INSTALLATION_ID, configured, mode: 'read-only' },
        {
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    }
    if (!origin || !ownerSelector(env)) return new Response('X Reader setup is incomplete.', { status: 503 });
    if (url.origin !== origin) return new Response('Use the configured public origin.', { status: 404 });
    if (!cached || cached.origin !== origin) cached = { origin, provider: providerFor(origin) };
    return cached.provider.fetch(request, { ...env, PUBLIC_ORIGIN: origin }, ctx);
  },
};
