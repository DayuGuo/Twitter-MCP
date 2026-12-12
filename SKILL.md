---
name: x-mcp-setup
description: Install, deploy, and connect the personal read-only X (Twitter) MCP server on Cloudflare Workers. Use when setting up DayuGuo/Twitter-MCP, wrangler, X API credentials, or connecting the deployed MCP URL to ChatGPT, Claude, Claude Code, Grok, Codex, Cursor, or another remote MCP client.
---

# X MCP setup

This file is the only setup guide. `skills/x-mcp-setup/SKILL.md` only points here.

Guide the owner in their language, one screen at a time. If they write Chinese, use Chinese. Do routine terminal work yourself. Leave Cloudflare account choice, browser login, X consent, and every secret to the owner.

Never put a secret in the chat, a command argument, a shell history you control, a commit, a screenshot, or a log. Secrets are `X_CLIENT_ID`, `X_CLIENT_SECRET`, `MCP_BEARER_TOKEN`, OAuth codes, refresh tokens, and private X content. If one of those appears in the chat, tell the owner to rotate it at the source and do not repeat the value.

Do not buy X credits or change billing. Do not deploy over a Worker you cannot prove is this installation.

## Release to install

Install git tag **`v1.1.0`**. Do not clone or curl `main`.

```sh
git clone --branch v1.1.0 --depth 1 https://github.com/DayuGuo/Twitter-MCP.git
cd Twitter-MCP
```

If that tag is missing, stop. Tell the owner to publish git tag `v1.1.0` on the commit they want people to install. Do not fall back to `main` or another branch.

If `Twitter-MCP` already exists, do not reuse it unless `git describe --tags --exact-match` inside it prints `v1.1.0`, or the owner explicitly wants that working tree deployed. Say which one you are using. Do not clone a second copy into the same directory.

## Where the owner already is

From the checkout, run `npm run setup -- status`. Add `--live` only after a deploy exists. Local state is `.setup/state.json` and `.setup/wrangler.json`. Both are gitignored. Keep the same Worker name, Cloudflare account, KV namespace, and X app on a retry.

If they only want to connect an existing Worker, skip deploy. Run `npm run setup -- connect`, check the real HTTPS URL, then go to **Connect the client**.

## Check prerequisites

Stop at the first missing item and say what to install. Do not continue with a substitute.

1. **Node.js 22.14 or newer**, plus npm. `node -v` must be at least `v22.14.0`. This is the `engines` field in `package.json`.
2. **Git.** `git --version`.
3. **A Cloudflare account** that can create Workers, a KV namespace, and a SQLite-backed Durable Object. Wrangler is installed by `npm ci` in the checkout. Do not require a global install. The account needs a `workers.dev` subdomain.
4. **An X developer account** with an app that can use OAuth 2.0 user authentication and the X API. The owner pays for API usage and can set a spending cap in the X console. [Cloudflare Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [X API pricing](https://docs.x.com/x-api/getting-started/pricing)

Ask which client they want before the last step: ChatGPT, Claude (web or desktop), Claude Code, Grok, Codex, Cursor, or another remote MCP client. You can deploy before they choose. The connection steps differ.

## Deploy

Run these from the checkout you just entered. Do not `cd Twitter-MCP` again if you are already there.

```sh
npm ci
npm run setup -- status
npx wrangler whoami
```

If `whoami` is not logged in, the owner runs `npx wrangler login` in their own terminal and finishes the browser login. Do not log in as them. If several accounts are listed, they choose one. Pass that account on deploy: `--account ACCOUNT_ID`.

```sh
npm run setup -- deploy --name twitter-x-mcp --owner @THEIR_HANDLE
npm run setup -- connect
```

`@THEIR_HANDLE` may instead be the numeric X user id. The Worker name must be unique in that Cloudflare account; pick another name if deploy says the name is taken. A later deploy from the same checkout is `npm run setup -- deploy` with no extra flags.

`connect` prints three URLs. Keep them. Do not invent substitutes.

- **X Web App website** — the Worker origin
- **X Web App callback** — that origin plus `/oauth/x/callback`
- **MCP URL** — that origin plus `/mcp`

The first successful X login pins the numeric user id. If they use a handle, they must authorize that exact account the first time.

## Register the X app

Send them to [the X developer console](https://console.x.com/). Official reference: [X app settings](https://docs.x.com/fundamentals/developer-apps).

If a dialog is showing a Consumer Key and Bearer Token, close it. Those are not the values this Worker uses. Open the app under **Apps**, then **User authentication settings → Set up** or **OAuth 2.0 Keys → Edit settings**.

- App type: **Web app, automated app or bot** (confidential client).
- Permission: **Read**, when the form asks.
- **Callback URI / redirect URL**: the Worker callback from `connect`, including `/oauth/x/callback`.
- **Website URL**: the Worker origin from `connect`.

They save the OAuth 2.0 **Client ID** and **Client Secret** in a password manager. You never ask them to paste either value here. Do not open or read the one-time credentials dialog with a browser tool.

## Set secrets

The owner types every secret. You do not run `wrangler secret put`, do not pipe a value into it, and do not pass a secret as an argument.

They run these in their own terminal, from the checkout, and paste each value at the hidden prompt:

```sh
npx wrangler secret put X_CLIENT_ID --config .setup/wrangler.json
npx wrangler secret put X_CLIENT_SECRET --config .setup/wrangler.json
```

`X_CLIENT_ID` and `X_CLIENT_SECRET` are required. They are the OAuth 2.0 client id and secret, not the Consumer Key or the app-only Bearer Token.

**`MCP_BEARER_TOKEN` is optional.** Set it when the client cannot complete OAuth and instead sends `Authorization: Bearer`. Skip it when the client will use OAuth (ChatGPT, Claude sign-in, Claude Code without a header, Codex `mcp login`, Cursor OAuth).

When they need it, they generate it themselves and do not show it to you:

```sh
openssl rand -base64 32 | tr -d '\n'
npx wrangler secret put MCP_BEARER_TOKEN --config .setup/wrangler.json
```

They copy that one line into the hidden prompt and into their password manager. It must be at least 32 characters and must not be only spaces. A blank, short, or spaces-only value is rejected. The client then sees an invalid token, not their X account. The same line is what they later put in the client, still without sending it to this chat. Do not add a newline to the stored value.

The Cloudflare dashboard is an alternative. Open the **Cloudflare Worker settings** URL from `connect`, go to **Variables and Secrets**, add the same secret names, and deploy the settings. They still must not paste the values into chat.

After the secrets are saved, you run:

```sh
npm run setup -- verify
```

That checks the Worker identity, OAuth discovery, the DCR endpoint, PKCE, and the unauthenticated MCP challenge. It reports whether both X secret bindings exist. It does not print secret values. A passing verify does not prove X accepted the credentials. Calling `x_get_me` from the connected client does.

### Link X for a bearer client

OAuth clients store the X session while the owner approves the consent screen. Bearer clients need that session too.

If no OAuth client has connected yet, the owner opens `https://THEIR_WORKER/link` in a browser, chooses **Continue with X**, and approves the account configured at deploy. The page never shows the token. Then bearer clients can call `/mcp`.

If an OAuth client already connected successfully, skip `/link`. The Worker stored the same session.

## Connect the client

Use the MCP URL from `connect`. It is HTTPS and ends in `/mcp`. The Worker speaks **Streamable HTTP** and returns JSON. It does not implement the legacy SSE-only transport. Clients that try Streamable HTTP first work. A client that only speaks legacy SSE does not.

OAuth clients leave the client id and secret empty so the Worker can register them (dynamic client registration). If a form asks for scopes, use `x:read offline_access`. The owner approves on the Worker page, then on X. The consent page names the redirect host. A loopback redirect (Claude Code, Codex, Cursor desktop) warns that a program on their computer is receiving the login. They continue only if they just started that sign-in.

These screens were checked against the vendor docs linked below. If a label is not on the screen, open that doc. Do not invent a menu path.

### ChatGPT

Docs: [Connecting custom MCP servers](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) and [Add a custom MCP server](https://developers.openai.com/api/docs/guides/custom-mcp-server). Plugins page: [chatgpt.com/plugins](https://chatgpt.com/plugins).

Custom MCP on ChatGPT web is documented for **Business, Enterprise, and Edu**. The current help article says you do **not** turn on Developer Mode first. Workspace permission **Create plugins with MCPs** must allow the account. If this plan cannot add a custom MCP server, say so and use another client.

1. Open **Plugins**.
2. Select the plus button, then **Add custom MCP server**.
3. Name it **X Reader**. Under **Connection**, paste the MCP URL.
4. Choose **OAuth**. Leave client id and secret empty. If the form asks how the client registers, choose dynamic client registration. This server does not advertise Client ID Metadata Documents, so DCR is the path. Scopes, if asked: `x:read offline_access`.
5. Check **I understand and want to continue**, then **Create as a plugin**.
6. Install it. On the Worker page choose **Continue with X** and authorize the owner account.
7. In a new chat, type `@` and select **X Reader**.

To refresh tools later, open that plugin’s details in app settings and refresh the app. [Tool refresh](https://developers.openai.com/api/docs/guides/custom-mcp-server).

### Claude on the web, desktop, and Cowork

Docs: [Add a connector that isn’t in the directory](https://claude.com/docs/connectors/custom/add-unlisted), [Authentication](https://claude.com/docs/connectors/building/authentication), and [Get started with custom connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-mcp-servers).

Custom connectors are available on Free (one connector), Pro, Max, Ultra, Team, and Enterprise. Claude calls the Worker from Anthropic’s cloud on port **443**. Do not put a non-443 port in the URL. The hosted callback is `https://claude.ai/api/mcp/auth_callback`. Claude Desktop, mobile, and Cowork use that same account connector. `claude_desktop_config.json` is for a local process, not for this Worker.

1. Open the **Connectors** directory.
2. Select **Add**, then **Add custom connector**.
3. Enter the MCP URL. Set the name to **X Reader** if asked.
4. For sign-in, keep **OAuth** (or **Sign in**). Leave Claude’s client id and secret empty so it uses dynamic client registration. Alternatively choose **API key** or **request headers** and have the owner enter the bearer token themselves.
5. Select **Add**, then **Connect** if it is shown, and finish **Continue with X**.

From Claude Code 2.1.330 or later (Team and Enterprise: 2.1.332 or later), `claude mcp add --web x-reader https://THEIR_WORKER/mcp` adds the connector to the claude.ai account instead of only to Claude Code. [Claude Code MCP docs](https://code.claude.com/docs/en/mcp).

### Claude Code

Same doc: [Connect Claude Code to tools via MCP](https://code.claude.com/docs/en/mcp).

Prefer OAuth so the token never sits on a command line:

```sh
claude mcp add --transport http x-reader https://THEIR_WORKER/mcp
```

The owner then runs `/mcp` inside Claude Code and signs in. Claude Code uses a loopback redirect such as `http://127.0.0.1:<port>/callback` or `http://localhost:<port>/callback`. This Worker accepts that path on any port.

A static header also works. The owner runs it in their own terminal, with their own token. You do not assemble or run that command:

```sh
claude mcp add --transport http x-reader https://THEIR_WORKER/mcp \
  --header "Authorization: Bearer <token they keep>"
```

They must open `/link` first if no OAuth client has connected. JSON config needs `"type": "http"` when a `url` is set. `streamable-http` is an accepted alias.

### Grok

Docs: [Connectors](https://docs.grok.com/grok/connectors) and [Remote MCP tools](https://docs.grok.com/developers/tools/remote-mcp). Grok’s connector page does not publish an OAuth redirect URI. This Worker accepts the redirect Grok has been submitting, `https://grok.com/connectors-oauth-exchange-code/`, and also accepts a bearer token. Grok’s own docs say both OAuth (including dynamic client registration) and a static bearer or `authorization` value are supported.

Web:

1. Open [grok.com/connectors](https://grok.com/connectors).
2. Select **New Connector**, then **Custom**.
3. Enter the MCP URL and finish the authentication it asks for.
4. If it opens the Worker consent page, choose **Continue with X**. If OAuth registration fails, use the API-key or header field and the bearer token instead. The owner types that token. They open `/link` first when no OAuth session exists.

The URL must be public HTTPS. Grok rejects localhost and private addresses.

For the xAI API, set the remote MCP tool’s `authorization` field to the bearer token in the owner’s own secret store. Do not put it in this chat. `server_url` is the MCP URL. Only Streaming HTTP and SSE are documented; this Worker implements Streaming HTTP (Streamable HTTP), not legacy SSE.

### Codex CLI

Docs: [Model Context Protocol](https://learn.chatgpt.com/docs/extend/mcp) and [config reference](https://learn.chatgpt.com/docs/config-file/config-reference). Config file: `~/.codex/config.toml`.

The documented `codex mcp add --url` example is for a pre-registered OAuth client id. This Worker has no pre-registered client. Do not pass `--oauth-client-id`. Write the Streamable HTTP server and then log in:

```toml
[mcp_servers.x-reader]
url = "https://THEIR_WORKER/mcp"
```

```sh
codex mcp login x-reader
```

OAuth is the default when no bearer token is set. Codex uses `http://127.0.0.1/callback`, and appends a callback id when the server does not complete issuer checks. This Worker accepts both. Do not add that loopback URL to the X app. The X app keeps the Worker callback only. If login prints a callback URL, it is not a secret. You may read that URL. You may not read a token. In a terminal without a browser, the owner runs `codex mcp login x-reader --no-browser`, opens the printed URL, and pastes the full redirect URL back. That redirect URL is not a token.

Bearer alternative. You may write this config. The owner exports the variable in their own shell. You never write the token into the file:

```toml
[mcp_servers.x-reader]
url = "https://THEIR_WORKER/mcp"
bearer_token_env_var = "X_MCP_BEARER"
```

### Other clients, including Cursor

Cursor docs: [cursor.com/docs/mcp](https://cursor.com/docs/mcp). Cursor calls Streamable HTTP and SSE OAuth-capable. Its documented redirects are `https://www.cursor.com/agents/mcp/oauth/callback` and `http://localhost:8787/callback`. Both are accepted. Cursor also registers `cursor://anysphere.cursor-mcp/oauth/callback`. This Worker allows that URI to be registered and does not send codes to it. Desktop sign-in uses the localhost callback.

Project file `.cursor/mcp.json`, or global `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "x-reader": {
      "url": "https://THEIR_WORKER/mcp"
    }
  }
}
```

Omit `headers` so Cursor can use OAuth. For a bearer token, reference an environment variable. Do not commit the token:

```json
{
  "mcpServers": {
    "x-reader": {
      "url": "https://THEIR_WORKER/mcp",
      "headers": {
        "Authorization": "Bearer ${env:X_MCP_BEARER}"
      }
    }
  }
}
```

Any other remote client needs a public HTTPS Streamable HTTP endpoint. Give it the MCP URL. Prefer OAuth with dynamic client registration, PKCE, and scopes `x:read offline_access`. Discovery is the `401` from `/mcp` (`WWW-Authenticate` includes `resource_metadata`) and `/.well-known/oauth-authorization-server`. If the client cannot do OAuth, it may send `Authorization: Bearer` with `MCP_BEARER_TOKEN` after `/link`.

A redirect that is not in the Worker’s allowlist is rejected on purpose. The allowlist is: ChatGPT’s connector callbacks, `https://claude.ai/api/mcp/auth_callback`, Cursor’s `https://www.cursor.com` callback, Grok’s `https://grok.com/connectors-oauth-exchange-code/` path, and loopback `http://127.0.0.1`, `localhost`, or `[::1]` with path `/callback` or `/callback/<id>`. Do not widen that list during setup.

## Confirm

In the connected client, ask which X account is connected (`x_get_me`). The owner checks the handle privately. Then one small read: three bookmarks, or one post from the Following timeline (`x_get_home_timeline`). An empty page is a successful read. Do not ask them to paste bookmarks or timeline text back into this chat.

Report only: local setup result, `verify` result, whether consent finished, and whether `x_get_me` returned. If a manual step remains, name the screen and the action. On a failure, keep the deployment and narrow it to the public URL, client registration, X sign-in, or the X API error before retrying.

X bills the owner’s developer account for returned records. A credit error is not a rate limit. Do not retry in a loop.

## If something fails

| What they see | What to check |
| --- | --- |
| Dynamic registration is unavailable | The URL is this Worker and ends in `/mcp`. Run `npm run setup -- verify`. This server does not advertise Client ID Metadata Documents. Choose DCR, or use the bearer token. |
| X says the callback does not match | The X app’s redirect URL is the full Worker callback, including `/oauth/x/callback`. |
| X says this account is not allowed | Sign in as the owner from deploy. The first success pins that numeric id. |
| X reports exhausted credits or a rate limit | Credits: X console billing. Rate limit: wait until the reset time. |
| `verify` passes but the client cannot read | Finish install and the X consent in that client, then call `x_get_me` in a new chat. |
| Bearer call says the token is invalid | The secret is missing, shorter than 32 characters, only spaces, or not the value in the client. Set `MCP_BEARER_TOKEN` again with `openssl rand -base64 32 \| tr -d '\n'`. A rejected secret does not grant access. |
| Bearer call says the X account is not linked | The secret was accepted. Open `/link` and approve the owner account. |
| ChatGPT is missing the home timeline tool | Deploy the update, then refresh the plugin from its details page in ChatGPT. The existing X grant already includes read scopes. |
| A client only supports legacy SSE | This Worker will not answer it. Use a Streamable HTTP client. |

## Limits to remember

- One X account, the owner configured at deploy. Read-only tools.
- The bearer token is a password for that account’s X data. Do not share the Worker as a public service.
- Client ID Metadata Documents are off. Clients that refuse dynamic client registration use the bearer token.
- Do not change the redirect allowlist to “accept whatever the client sends.”
