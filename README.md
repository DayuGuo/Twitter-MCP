# X Reader for ChatGPT

[简体中文](README.zh-CN.md)

Read your X home timeline and bookmarks, search recent posts, look up a user, or review the accounts you follow from ChatGPT web. You deploy a personal Cloudflare Worker and authorize your X account. ChatGPT connects to your Worker using OAuth. The Worker holds the X app credentials and calls the X API v2 read endpoints directly.

## Install with the setup skill

In Codex, use the following prompt to install the [setup skill](skills/x-mcp-setup/SKILL.md) from GitHub.

> Install the skill at `skills/x-mcp-setup` from `DayuGuo/Twitter-MCP`.

Start a new Codex chat with this request.

> Use $x-mcp-setup to connect my X account to ChatGPT web. Check whether I already have a deployment, and guide me one screen at a time.

The skill works with a local terminal and walks you through your Cloudflare login, the private credential entry and X consent. The deployed Worker supplies the tools in ChatGPT. You need a Cloudflare account with Workers, KV and SQLite-backed Durable Objects, an X developer account and app with API access, and a ChatGPT account or workspace that allows custom MCP servers. X bills API usage to your developer account. You can set a spending limit in the X console. Cloudflare resource usage counts toward your plan. [Cloudflare pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [X API pricing](https://docs.x.com/x-api/getting-started/pricing) · [ChatGPT custom MCP access](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

## Manual installation

### Deploy the Worker

Install Git and Node.js 22.14 or newer with npm. Run the following in a terminal.

```sh
git clone https://github.com/DayuGuo/Twitter-MCP.git
cd Twitter-MCP
npm ci
npm run setup -- status
npx wrangler login
npm run setup -- deploy --name twitter-x-mcp --owner YOUR_X_OWNER
npm run setup -- connect
```

Replace `YOUR_X_OWNER` with your X handle (for example, `@your_handle`) or numeric X user ID. When using a handle, authorize the intended account on first use. The Worker pins its numeric X ID on that first sign-in for subsequent connections, even if the handle changes. Use a distinct Worker name in your Cloudflare account. If Wrangler is already authenticated to the intended account, skip the login. If you can access multiple Cloudflare accounts, select the one shown by `npx wrangler whoami` by adding `--account ACCOUNT_ID` to the deploy command. Deployment creates the KV namespace and Worker and records the configuration in the gitignored `.setup/` directory. For a later deployment from the same checkout, use `npm run setup -- deploy` to reuse it. Keep the X and ChatGPT URLs printed by `connect` handy. The public X redirect ends in `/oauth/x/callback`. The ChatGPT server URL ends in `/mcp`.

### Register the X application

Open your app in the X Developer Console. If you are looking at the initial Consumer Key and Bearer Token dialog, close it and click your app name under **Apps**. In the app details, choose **User authentication settings → Set up** or **OAuth 2.0 Keys → Edit settings**. [X Developer Console](https://console.x.com/)

- Select **Web app, automated app or bot** (confidential client). If the form includes a permission level, choose **Read**.
- Use the two X values printed by `npm run setup -- connect`. Paste **X Web App callback** into **Callback URI / redirect URL** and **X Web App website** into **Website URL**.
- Save the app settings and keep the OAuth 2.0 **Client ID** and **Client Secret** in your password manager. Use the private input method below. [X app settings and OAuth](https://docs.x.com/fundamentals/developer-apps)

Open the Cloudflare Worker settings link printed by setup and find **Variables and Secrets**. Add **two secrets** named `X_CLIENT_ID` and `X_CLIENT_SECRET`, enter the OAuth 2.0 values, and deploy the settings. Alternatively, run the following in your own interactive terminal. Enter each value at the hidden prompt.

```sh
npx wrangler secret put X_CLIENT_ID --config .setup/wrangler.json
npx wrangler secret put X_CLIENT_SECRET --config .setup/wrangler.json
npm run setup -- verify
```

Run `npm run setup -- verify` after saving dashboard secrets as well. The public check inspects the Worker, its OAuth discovery and the protected MCP endpoint. It also reports whether both secret bindings are present. A successful `x_get_me` call in ChatGPT confirms the credentials work.

### Connect ChatGPT

1. Open **Plugins → + → Add custom MCP server** in ChatGPT web. Name it **X Reader** and paste your Worker's full HTTPS MCP URL as supplied by setup. [ChatGPT Plugins](https://chatgpt.com/plugins)
2. Select **OAuth** and allow **Dynamic Client Registration** (DCR). The Worker registers ChatGPT and handles the callback. Leave client ID and secret empty in this form. If the form asks for scopes, enter `x:read offline_access`.
3. Create and install the plugin. On the Worker consent screen, choose **Continue with X** and authorize the X account configured for your Worker.
4. In a new chat select **@X Reader** and ask “Which X handle is connected?” Verify the returned handle. Then ask “List my three most recent bookmarks with links.” A successful empty list is a valid response for an account with no bookmarks. [OpenAI connection guide](https://developers.openai.com/plugins/deploy/connect-chatgpt)

## What the connection can read

| Need | Tools | Example prompt |
| --- | --- | --- |
| Connected account | `x_get_me` | Which X account is connected? |
| Profile and posts | `x_get_user` · `x_get_user_posts` | Look up @NASA and link to three of its recent posts. |
| Recent search | `x_search_recent_posts` | Find recent posts containing “radio astronomy” and link the originals. |
| My bookmarks | `x_get_bookmarks` | Summarize three of my latest bookmarks with links. |
| My following | `x_get_following` | List the first page of accounts I follow. |
| My home timeline | `x_get_home_timeline` | Show the five latest posts from my Following feed with links. |

The home timeline shows posts from accounts you follow, newest first. X’s “For You” recommendations are outside this endpoint’s scope. Each call reads one page. Ask for the next page to continue. X limits this feed to the latest 3,200 posts or seven days, whichever comes first. Set a post limit when requesting multiple pages because X charges for the records returned. [X timeline limits and pagination](https://docs.x.com/x-api/posts/timelines/integrate) · [X API pricing](https://docs.x.com/x-api/getting-started/pricing)

X charges for eligible records returned, including reads of account data. The tools support paging where the X endpoint does. For a large search or following list, ask for a small page before fetching more. Your connected ChatGPT conversation receives the requested records and Cloudflare hosts the service that retrieves them. This project exposes read-only tools. To disconnect, remove the connection in ChatGPT. To revoke the underlying X authorization, open **Security and account access → Apps and sessions → Connected apps** in X and revoke the app.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| Dynamic registration is unavailable | Verify that the server URL belongs to your deployed Worker and ends with `/mcp`. Open the Worker's OAuth metadata using the install check. |
| X reports a callback mismatch | Copy the Worker's full callback from setup into X's redirect URL list, including the path. |
| X denies access to this account | Choose the X account registered as the owner during setup. |
| X reports exhausted credits or a rate limit | Inspect X Developer Console billing for exhausted credits. For a rate limit, wait for the indicated reset before trying again. |
| A local check passes but ChatGPT cannot read | Complete plugin installation and account consent in ChatGPT. Then call the connected-account tool from a new conversation. |
| Connected, but the home timeline tool is missing | After deploying the updated Worker, open **Plugins → X Reader → Manage app → Refresh tools** in ChatGPT. Start a new chat, select **@X Reader** and ask for five posts from your Following feed. The existing X authorization already includes the required read permissions. [OpenAI refresh guide](https://developers.openai.com/plugins/deploy/connect-chatgpt#refresh-metadata) |
