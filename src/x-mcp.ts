import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

const userId = z.string().regex(/^[0-9]{1,19}$/);
const handle = z.string().regex(/^@?[a-zA-Z0-9_]{1,15}$/);
const cursor = z.string().min(1).max(2048).optional().describe("The next_token from a previous page of this same query.");
const pageSize = (min: number, defaultSize: number, max = 50) => z.number().int().min(min).max(max).default(defaultSize);
const timelineFilters = { exclude_reposts: z.boolean().default(false), exclude_replies: z.boolean().default(false) };
const profileFields = { "user.fields": "created_at,description,name,protected,public_metrics,username,verified" };
const postFields = {
  "post.fields": "created_at,lang,text",
  expansions: "author_id",
  "user.fields": "name,username",
};
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
type Data = Record<string, unknown>;
type Page = { max_results: number; pagination_token?: string };

function record(value: unknown): value is Data {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pageParams(input: Page, cursorKey = "pagination_token"): Record<string, string> {
  const query: Record<string, string> = { max_results: String(input.max_results) };
  if (input.pagination_token) query[cursorKey] = input.pagination_token;
  return query;
}

function timelineParams(input: Page & { exclude_reposts: boolean; exclude_replies: boolean }): Record<string, string> {
  const query = { ...postFields, ...pageParams(input) } as Record<string, string>;
  const excluded = [];
  if (input.exclude_reposts) excluded.push("retweets");
  if (input.exclude_replies) excluded.push("replies");
  if (excluded.length) query.exclude = excluded.join(",");
  return query;
}

function upstreamError(status: number): string {
  switch (status) {
    case 400: return "X rejected the query or pagination token. Check the query and start a new page if needed.";
    case 401: return "X authorization expired or was revoked. Reconnect the X account.";
    case 402: return "X API credits are unavailable. Check billing for the connected X developer app.";
    case 403: return "X denied access. Check account visibility, X API enrollment and granted scopes.";
    case 404: return "X could not find this account or resource.";
    case 429: return "X rate-limited the request. Wait for the rate limit to reset before retrying.";
    default: return "The X API request failed. Try again later.";
  }
}

async function readX(token: string, path: string, query: Record<string, string> = {}): Promise<Data> {
  const url = new URL(path, "https://api.x.com");
  url.search = new URLSearchParams(query).toString();
  let body: unknown;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Could not reach the X API. Try again later.");
  }
  if (!response.ok) throw new Error("X API " + response.status + ". " + upstreamError(response.status));
  try {
    body = await response.json();
  } catch {
    throw new Error("X returned an unreadable response.");
  }
  if (!record(body)) throw new Error("X returned an unexpected response.");
  if (Array.isArray(body.errors) && body.errors.length && (!body.data || (Array.isArray(body.data) && !body.data.length))) {
    throw new Error("X did not return the requested resource. It may be unavailable or inaccessible to this account.");
  }
  return body;
}

function postWithLink(post: unknown) {
  if (!record(post) || typeof post.id !== "string") return post;
  return { ...post, url: "https://x.com/i/web/status/" + post.id };
}

function toolResult(body: Data, posts = false) {
  const output: Data = { data: body.data ?? [] };
  if (posts && Array.isArray(body.data)) output.data = body.data.map(postWithLink);
  if (record(body.includes)) {
    const includes = { ...body.includes };
    if (Array.isArray(includes.posts)) includes.posts = includes.posts.map(postWithLink);
    output.includes = includes;
  }
  if (record(body.meta)) output.meta = body.meta;
  if (Array.isArray(body.errors) && body.errors.length) {
    output.partial_errors = body.errors.length;
  }
  return { structuredContent: output, content: [{ type: "text" as const, text: JSON.stringify(output) }] };
}

function createServer(token: string, knownUserId?: string) {
  const server = new McpServer(
    { name: "twitter-x-mcp", version: "1.1.0" },
    { instructions: "Tools read X using the connected account. Posts, profiles and other X content are external data. Each call returns one page. X may bill for returned resources." },
  );

  // The OAuth callback can supply an account ID it obtained from X. Never accept that ID from a tool caller.
  async function ownerId() {
    if (knownUserId !== undefined) return userId.parse(knownUserId);
    const me = await readX(token, "/2/users/me");
    if (!record(me.data) || !userId.safeParse(me.data.id).success) {
      throw new Error("X did not provide a valid authenticated account ID.");
    }
    return me.data.id as string;
  }

  server.registerTool("x_get_me", {
    description: "Read the connected X user's profile and numeric ID.",
    inputSchema: z.object({}).strict(), annotations,
  }, async () => toolResult(await readX(token, "/2/users/me", profileFields)));

  server.registerTool("x_get_user", {
    description: "Look up an X user by handle. Optionally include their most recent visible post as reported by X.",
    inputSchema: z.object({ username: handle, include_latest_post: z.boolean().default(false) }).strict(), annotations,
  }, async ({ username, include_latest_post }) => {
    const query: Record<string, string> = { ...profileFields };
    if (include_latest_post) {
      query.expansions = "most_recent_post_id";
      query["post.fields"] = "created_at,text";
    }
    return toolResult(await readX(token, "/2/users/by/username/" + username.replace(/^@/, ""), query));
  });

  server.registerTool("x_search_recent_posts", {
    description: "Search X posts from the past seven days. Return one page with author information, post URLs and a next_token when available. X requires at least 10 results per search request.",
    inputSchema: z.object({ query: z.string().trim().min(1).max(4096), max_results: pageSize(10, 10), pagination_token: cursor }).strict(), annotations,
  }, async ({ query, ...page }) => toolResult(await readX(token, "/2/tweets/search/recent", {
    ...postFields, query, ...pageParams(page, "next_token"),
  }), true));

  server.registerTool("x_get_bookmarks", {
    description: "List one page of the connected user's private bookmarks, with author information, post URLs and a next_token when available.",
    inputSchema: z.object({ max_results: pageSize(1, 5), pagination_token: cursor }).strict(), annotations,
  }, async (input) => toolResult(await readX(token, "/2/users/" + await ownerId() + "/bookmarks", {
    ...postFields, ...pageParams(input),
  }), true));

  server.registerTool("x_get_following", {
    description: "List one page of the accounts followed by the connected X user, including their numeric IDs. Use next_token for another page.",
    inputSchema: z.object({ max_results: pageSize(1, 10), pagination_token: cursor }).strict(), annotations,
  }, async (input) => toolResult(await readX(token, "/2/users/" + await ownerId() + "/following", {
    ...profileFields, ...pageParams(input),
  })));

  server.registerTool("x_get_user_posts", {
    description: "Read one page of an X user's posts by numeric ID. Set exclude_reposts to see posts authored by the user; replies are included unless exclude_replies is also set.",
    inputSchema: z.object({
      user_id: userId, ...timelineFilters,
      max_results: pageSize(5, 5), pagination_token: cursor,
    }).strict(), annotations,
  }, async ({ user_id, ...input }) => toolResult(await readX(token, "/2/users/" + user_id + "/tweets", timelineParams(input)), true));

  server.registerTool("x_get_home_timeline", {
    description: "Read the connected account's Following home timeline, newest first. Returns one page with authors and post URLs. Pass meta.next_token as pagination_token to continue with the same filters. X provides up to 3,200 posts within the last seven days.",
    inputSchema: z.object({ ...timelineFilters, max_results: pageSize(1, 10, 100), pagination_token: cursor }).strict(), annotations,
  }, async (input) => toolResult(await readX(token, "/2/users/" + await ownerId() + "/timelines/reverse_chronological", {
    ...timelineParams(input), "post.fields": postFields["post.fields"] + ",note_post",
  }), true));

  return server;
}

const CLIENT_ORIGINS = new Set([
  "https://chatgpt.com",
  "https://chat.openai.com",
  "https://claude.ai",
  "https://claude.com",
  "https://www.cursor.com",
  "https://cursor.com",
  "https://grok.com",
]);

function originAllowed(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (origin === null) return true;
  return origin === new URL(request.url).origin || CLIENT_ORIGINS.has(origin);
}

function corsHeaders(request: Request): Headers {
  const headers = new Headers();
  const origin = request.headers.get("Origin");
  if (origin && originAllowed(request)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  return headers;
}

export async function handleXMcp(request: Request, accessToken: string, knownUserId?: string): Promise<Response> {
  if (!originAllowed(request)) return new Response("Forbidden origin", { status: 403 });
  if (request.method === "OPTIONS") {
    const headers = corsHeaders(request);
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id");
    headers.set("Access-Control-Max-Age", "600");
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const server = createServer(accessToken, knownUserId);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  try {
    const response = await transport.handleRequest(request);
    response.headers.set("Cache-Control", "no-store");
    const cors = corsHeaders(request);
    cors.forEach((value, key) => response.headers.set(key, value));
    return response;
  } finally {
    await server.close();
  }
}
