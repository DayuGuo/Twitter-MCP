import { hash, requestXTokens, XTokenError } from './auth-x';
import type { Env, XTokens } from './types';

interface Rotation {
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
  expiresAt: number;
}
const REPLAY_WINDOW_MS = 10 * 60 * 1000;

// One object per previous X refresh token. Concurrent exchanges and retries after
// an interrupted downstream response must receive the same rotated credentials.
// A separate object per configured handle pins the first verified immutable ID.
export class XRefreshCoordinator {
  private inFlight?: Promise<XTokens>;
  private readonly state: DurableObjectState;
  private readonly env: Env;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    if (path === '/owner') {
      const { userId, matchesHandle } = await request.json<{ userId: string; matchesHandle: boolean }>();
      if (!/^[1-9][0-9]{0,19}$/.test(userId)) return new Response(null, { status: 403 });
      const allowed = await this.state.storage.transaction(async (txn) => {
        const pinned = await txn.get<string>('owner');
        if (pinned) return pinned === userId;
        if (matchesHandle !== true) return false;
        await txn.put('owner', userId);
        return true;
      });
      return new Response(null, { status: allowed ? 204 : 403 });
    }
    if (path !== '/refresh') return new Response(null, { status: 404 });
    const previous = await request.text();
    if (!previous) return new Response(null, { status: 400 });
    this.inFlight ??= this.rotate(previous).finally(() => {
      this.inFlight = undefined;
    });
    try {
      return Response.json(await this.inFlight, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
      return new Response(null, { status: error instanceof XTokenError && error.invalidGrant ? 401 : 503 });
    }
  }

  private async rotate(previous: string): Promise<XTokens> {
    // Only the holder of the original high-entropy refresh token can recover
    // the retry record. Neither that token nor the derived key is persisted here.
    const key = await crypto.subtle.importKey(
      'raw',
      await hash(`x-refresh-cache-key:${previous}`),
      'AES-GCM',
      false,
      ['encrypt', 'decrypt'],
    );
    const cached = await this.state.storage.get<Rotation>('rotation');
    if (cached && cached.expiresAt > Date.now()) {
      const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: cached.iv }, key, cached.ciphertext);
      return JSON.parse(new TextDecoder().decode(bytes)) as XTokens;
    }
    const tokens = await requestXTokens(
      this.env,
      new URLSearchParams({ grant_type: 'refresh_token', refresh_token: previous }),
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(JSON.stringify(tokens)),
    );
    const expiresAt = Math.min(Date.now() + REPLAY_WINDOW_MS, tokens.expiresAt - 60000);
    await this.state.storage.put('rotation', { iv, ciphertext, expiresAt });
    await this.state.storage.setAlarm(expiresAt);
    return tokens;
  }

  async alarm(): Promise<void> {
    const cached = await this.state.storage.get<Rotation>('rotation');
    if (cached && cached.expiresAt <= Date.now()) await this.state.storage.delete('rotation');
    else if (cached) await this.state.storage.setAlarm(cached.expiresAt);
  }
}
