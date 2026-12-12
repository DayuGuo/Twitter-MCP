import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { handleXMcp } from "../src/x-mcp.ts";

const endpoint = "https://example.workers.dev/mcp";
const accept = "application/json, text/event-stream";
const auth = "test-upstream-credential";

function rpc(method: string, params?: unknown, id: string | number = 1) {
  return new Request(endpoint, {
    method: "POST",
    headers: { Accept: accept, "Content-Type": "application/json", "MCP-Protocol-Version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
}

async function call(name: string, args: Record<string, unknown>, owner?: string) {
  const response = await handleXMcp(rpc("tools/call", { name, arguments: args }), auth, owner);
  assert.equal(response.status, 200);
  return await response.json();
}

type Stub = { path: string; json: unknown; query?: Record<string, string | null>; status?: number };

function mockX(t: TestContext, stubs: Stub[]) {
  let index = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input.toString());
    const stub = stubs[index++];
    assert.ok(stub, "unexpected additional upstream request");
    assert.equal(url.origin, "https://api.x.com");
    assert.equal(url.pathname, stub.path);
    assert.equal(init?.method ?? "GET", "GET");
    assert.equal(init?.redirect, "manual");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer " + auth);
    for (const [key, value] of Object.entries(stub.query ?? {})) assert.equal(url.searchParams.get(key), value);
    return Response.json(stub.json, { status: stub.status ?? 200 });
  });
  t.after(() => assert.equal(index, stubs.length));
}

test("negotiates Streamable HTTP, advertises seven read-only tools, and accepts initialized notifications", async (t) => {
  mockX(t, []);
  const init = await handleXMcp(rpc("initialize", {
    protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "1" },
  }), auth);
  assert.equal(init.status, 200);
  assert.equal((await init.json()).result.protocolVersion, "2025-06-18");
  assert.equal(init.headers.get("Mcp-Session-Id"), null);
  assert.equal(init.headers.get("Cache-Control"), "no-store");
  const list = await handleXMcp(rpc("tools/list"), auth);
  const tools = (await list.json()).result.tools as {name: string; annotations: {readOnlyHint: boolean}}[];
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "x_get_bookmarks", "x_get_following", "x_get_home_timeline", "x_get_me", "x_get_user", "x_get_user_posts", "x_search_recent_posts",
  ]);
  assert.ok(tools.every((tool) => tool.annotations.readOnlyHint));
  const notification = new Request(endpoint, {
    method: "POST", headers: { Accept: accept, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
  assert.equal((await handleXMcp(notification, auth)).status, 202);
});

test("pagination uses the correct opaque search cursor and preserves partial results", async (t) => {
  mockX(t, [{
    path: "/2/tweets/search/recent",
    query: {query: "(cats OR dogs) -is:retweet", next_token: "a+b/c=", max_results: "10"},
    json: { data: [{ id: "100", text: "hello" }], includes: { users: [{id: "3", username: "sample"}] }, meta: { next_token: "next" }, errors: [{ title: "Not Found" }] },
  }]);
  const msg = await call("x_search_recent_posts", {query: "(cats OR dogs) -is:retweet", pagination_token: "a+b/c="});
  assert.equal(msg.result.structuredContent.data[0].url, "https://x.com/i/web/status/100");
  assert.equal(msg.result.structuredContent.meta.next_token, "next");
  assert.equal(msg.result.structuredContent.partial_errors, 1);
  assert.equal(msg.result.structuredContent.includes.users[0].username, "sample");
});

test("private bookmarks use the account from X, or a verified owner to save one X API read", async (t) => {
  mockX(t, [
    {path: "/2/users/me", json: {data: {id: "42"}}},
    {path: "/2/users/42/bookmarks", query: {max_results: "3", pagination_token: "page-1"}, json: {data: [{id: "9"}]}},
    {path: "/2/users/43/bookmarks", query: {max_results: "5"}, json: {meta: {result_count: 0}}},
  ]);
  const first = await call("x_get_bookmarks", {max_results: 3, pagination_token: "page-1"});
  assert.equal(first.result.structuredContent.data[0].id, "9");
  assert.deepEqual((await call("x_get_bookmarks", {}, "43")).result.structuredContent.data, []);
});

test("profiles can expand the latest post; following and timelines return one page", async (t) => {
  mockX(t, [
    { path: "/2/users/me", json: { data: { id: "1", username: "one" } } },
    { path: "/2/users/by/username/api", query: { expansions: "most_recent_post_id" }, json: { data: {id: "2"}, includes: {posts: [{id: "20", text: "Latest"}]} } },
    { path: "/2/users/1/following", query: { max_results: "10", pagination_token: "abc" }, json: { data: [{id: "2"}], meta: {next_token: "other"} } },
    { path: "/2/users/2/tweets", query: { max_results: "5", exclude: "retweets,replies" }, json: { data: [{id: "20"}] } },
  ]);
  assert.equal((await call("x_get_me", {})).result.structuredContent.data.id, "1");
  assert.equal((await call("x_get_user", {username: "@api", include_latest_post: true})).result.structuredContent.includes.posts[0].url, "https://x.com/i/web/status/20");
  assert.equal((await call("x_get_following", {pagination_token: "abc"}, "1")).result.structuredContent.meta.next_token, "other");
  assert.equal((await call("x_get_user_posts", {user_id: "2", exclude_reposts: true, exclude_replies: true})).result.structuredContent.data[0].id, "20");
});

test("home timeline returns one chronological page per call for the authenticated account", async (t) => {
  const path = "/2/users/42/timelines/reverse_chronological";
  const token = "a+b/c=";
  const post = { id: "20", author_id: "3", text: "A long post", note_post: { text: "A long post in full" } };
  const users = [{ id: "3", username: "writer" }];
  mockX(t, [
    {
      path, query: { max_results: "10", exclude: null, pagination_token: null, "post.fields": "created_at,lang,text,note_post", expansions: "author_id", "user.fields": "name,username" },
      json: { data: [post, { id: "19" }], includes: { users }, meta: { next_token: token } },
    },
    { path, query: { max_results: "100", pagination_token: token, exclude: null }, json: { meta: { result_count: 0 } } },
    { path: "/2/users/me", json: { data: { id: "73" } } },
    { path: "/2/users/73/timelines/reverse_chronological", query: { max_results: "1", exclude: "retweets,replies" }, json: { data: [{ id: "12" }] } },
  ]);
  const first = (await call("x_get_home_timeline", {}, "42")).result.structuredContent;
  assert.deepEqual(first.data, [{ ...post, url: "https://x.com/i/web/status/20" }, { id: "19", url: "https://x.com/i/web/status/19" }]);
  assert.deepEqual(first.includes.users, users);
  assert.equal(first.meta.next_token, token);
  const last = await call("x_get_home_timeline", { max_results: 100, pagination_token: first.meta.next_token }, "42");
  assert.deepEqual(last.result.structuredContent, { data: [], meta: { result_count: 0 } });
  const filtered = await call("x_get_home_timeline", { max_results: 1, exclude_replies: true, exclude_reposts: true });
  assert.equal(filtered.result.structuredContent.data[0].id, "12");
});

test("invalid IDs, pagination and tools cannot call arbitrary endpoints or request other accounts' bookmarks", async (t) => {
  mockX(t, []);
  for (const [name, args] of [
    ["x_get_bookmarks", {user_id: "999"}],
    ["x_get_home_timeline", {user_id: "999"}],
    ["x_get_home_timeline", {max_results: 0}],
    ["x_get_home_timeline", {max_results: 101}],
    ["x_get_user", {username: "../../bad"}],
    ["x_get_user_posts", {user_id: "https://outside.example"}],
    ["x_get_bookmarks", {max_results: 100_000}],
    ["x_search_recent_posts", {query: "ok", max_results: 9}],
    ["x_get_following", {pagination_token: ""}],
    ["x_post", {}],
  ] as const) {
    const message = await call(name, args);
    assert.ok(message.error || message.result?.isError, name);
  }
});

test("reports billing and rate-limit errors without exposing upstream bodies or credentials", async (t) => {
  mockX(t, [
    {path: "/2/users/me", status: 402, json: {detail: "private provider details"}},
    {path: "/2/users/me", status: 429, json: {}},
    {path: "/2/users/me", status: 302, json: {}},
    {path: "/2/users/by/username/nonexistent", json: {errors: [{title:"Not Found"}]}},
  ]);
  const payment = (await call("x_get_me", {})).result;
  assert.equal(payment.isError, true);
  assert.match(payment.content[0].text, /402/);
  assert.doesNotMatch(payment.content[0].text, /private provider details|test-upstream-credential/);
  assert.match((await call("x_get_me", {})).result.content[0].text, /429/);
  assert.match((await call("x_get_me", {})).result.content[0].text, /302/);
  assert.equal((await call("x_get_user", {username: "nonexistent"})).result.isError, true);
});

test("refuses off-origin requests and unsupported streaming GET", async (t) => {
  mockX(t, []);
  const forbidden = new Request(rpc("tools/list"), {headers: {Origin: "https://unrelated.example"}});
  assert.equal((await handleXMcp(forbidden, auth)).status, 403);
  assert.equal((await handleXMcp(new Request(endpoint), auth)).status, 405);
  const browser = new Request(endpoint, {
    method: "OPTIONS",
    headers: { Origin: "https://claude.ai", "Access-Control-Request-Method": "POST" },
  });
  const preflight = await handleXMcp(browser, auth);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "https://claude.ai");
});
