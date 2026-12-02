---
name: x-mcp-setup
description: Install, resume, connect, or troubleshoot the personal read-only X (Twitter) MCP Worker for ChatGPT web. Use for configuring Cloudflare, registering the X app, or connecting the deployed reader to ChatGPT.
---

# X MCP Setup

Guide the owner in their language, one screen at a time. Perform routine terminal and configuration work when authorized. Leave X/Cloudflare account selection, login, consent, and secret entry to the owner. Use their chosen browser where available. If browser control is unavailable, give the specific page, field and next action, then resume from there.

## Pick up where the owner is

- For an existing installation, start with the existing checkout and Worker origin. For a new install, open or clone [DayuGuo/Twitter-MCP](https://github.com/DayuGuo/Twitter-MCP) into an available directory. If this skill was installed by itself, check the current workspace before cloning a second copy.
- From the checkout, read `README.md` or `README.zh-CN.md` and the Node requirement in `package.json`. Start with `npm run setup -- status`. Add `--live` to inspect the deployed installation. Local state lives in `.setup/state.json` and `.setup/wrangler.json`. A browser-only chat can guide the owner to run the commands in a local terminal.
- If asked only to connect an existing Worker, skip development and deployment. Check the actual HTTPS endpoint, then continue with **Connect ChatGPT**.
- Keep the same Worker, Cloudflare account, KV namespace and X app during an update or retry. If the chosen Worker already exists but cannot be associated with this checkout, resolve its identity before deploying over it.
- Keep status notes to deployment names, URLs and completed steps. Secret values, OAuth codes, refresh tokens and private X data have no place in chat, screenshots, command arguments, source or Git.

## Set up the personal Worker

1. Use `npm ci` for the locked dependencies. Check Cloudflare login with `npx wrangler whoami`. Use interactive `npx wrangler login` if needed. For multiple accounts, select the intended account with `--account ACCOUNT_ID` on the deploy command. For a new installation, run `npm run setup -- deploy --name WORKER_NAME --owner X_OWNER` with the chosen Worker name and the owner’s X handle or numeric ID. For a managed installation, `npm run setup -- deploy` reuses its configuration when a deploy is requested. Keep the account and identifier consistent. Do not purchase X credits or change billing during setup.
2. Run `npm run setup -- connect`. Give the owner the **actual Worker callback URL** ending in `/oauth/x/callback`. In the X Developer Console, open the application for this installation or create one. Under user authentication choose **Web app, automated app or bot** (confidential). Use the displayed **X Web App callback** and **X Web App website** for the two required X fields. A reusable Worker callback avoids per-ChatGPT-connection edits to the X app.
3. The credentials belong to the X app's **OAuth 2.0** section. Consumer Key, Consumer Secret and app-only Bearer Token serve different flows. Direct the owner to enter the values as Worker secrets `X_CLIENT_ID` and `X_CLIENT_SECRET` in the Cloudflare dashboard, or type them at hidden Wrangler prompts in their own terminal. Use the checked-out README for the exact commands. Do not inspect the X one-time credentials dialog or a populated secret input with a browser tool. Never ask the owner to paste a secret into the conversation. If credentials shown in a chat were compromised, replace the affected secret at X first.
4. For a handle-based installation, have the owner check the X account they use for the first authorization. The Worker pins that account's numeric ID on successful sign-in. If the owner is signed into a different X account, switch accounts before continuing.
5. Run `npm run setup -- verify` against the recorded deployment. An anonymous MCP challenge and discoverable OAuth endpoints demonstrate reachability. The connected-account tool verifies X authorization separately.

## Connect ChatGPT

Open [ChatGPT Plugins](https://chatgpt.com/plugins), select **+ → Add custom MCP server**, and use the deployed Worker's HTTPS MCP URL. Select **OAuth** and **Dynamic Client Registration (DCR)** or leave it on automatic registration when offered. Leave OAuth client credentials in ChatGPT empty. If asked for scopes, enter `x:read offline_access`. X receives the Worker's callback, while ChatGPT receives a redirect from the Worker. If the owner already created a direct X connector, add this as a separate connection so its static X credentials and callback do not carry over.

Create and install the plugin. On the Worker consent screen choose **Continue with X**, select the permitted X account, and review the requested access. If the creation control is absent, check the current account or workspace's custom MCP permissions. Installing an agent skill locally does not add a tool to an existing ChatGPT conversation.

## Verify and resume

If a deployed update adds a tool to an existing connection, open **Plugins → X Reader → Manage app → Refresh tools** in ChatGPT and check the tool list. The home timeline uses the existing X read permissions. [OpenAI refresh guide](https://developers.openai.com/plugins/deploy/connect-chatgpt#refresh-metadata)

In a fresh ChatGPT chat, select the plugin with `@` and request the connected account's handle via `x_get_me`. Have the owner check the returned handle against their account privately. Then try one small read of the desired feature, such as three bookmarks or one post from the Following feed via `x_get_home_timeline`. An empty page can be a successful result. For a larger timeline read, follow the returned cursor up to the owner's requested limit. Keep private feed content and tokens out of diagnostic reports. X bills eligible records under the owner's developer account. Distinguish a credit error from rate limiting and stop bulk retries.

Report the observed outcome of local setup, Worker reachability, ChatGPT installation and consent, and a tool call in ChatGPT. If the owner has not completed a manual step, name the exact remaining screen and action. For a failed connection, preserve the existing deployment and narrow the problem to the public URL, ChatGPT registration, X sign-in, or the X API response before retrying.
