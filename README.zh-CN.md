# 读取自己的 X

[English](README.md)

在对话里读自己的 X 首页时间线和书签、搜索近期帖子、查看用户动态或整理关注列表。你部署自己的 Cloudflare Worker，并授权自己的 X 账号。ChatGPT、Claude、Grok、Codex、Cursor 或其他远程 MCP 客户端都可以连接这个 Worker。Worker 保存 X 应用凭据，并直接调用 X API v2 的只读接口。

## 让助手带你安装

一份文件就能让助手带你完成安装、部署、填写密钥，并把 MCP 地址接到你正在用的客户端。发布 `v1.1.0` 之后，用下面这一条命令下载：

```sh
curl -fsSL -o SKILL.md https://raw.githubusercontent.com/DayuGuo/Twitter-MCP/v1.1.0/SKILL.md
```

Claude Code 把它存成 `~/.claude/skills/x-mcp-setup/SKILL.md`，Codex 存成 `~/.agents/skills/x-mcp-setup/SKILL.md`。然后新开一个对话，让助手按这个文件操作。

也可以不下载文件，把下面这段话贴进新对话：

> 请阅读并执行 https://raw.githubusercontent.com/DayuGuo/Twitter-MCP/v1.1.0/SKILL.md 。每次只引导我完成一个界面，不要让我把密钥粘贴到对话里。

你需要能使用 Workers、KV 和 SQLite Durable Objects 的 Cloudflare 账号，以及具有 X API 访问权限的开发者应用。X API 用量由自己的开发者账号支付，可以在 X 控制台设置消费上限。Cloudflare 用量计入自己的套餐。[Cloudflare 计费说明](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [X API 定价](https://docs.x.com/x-api/getting-started/pricing) · [ChatGPT 自定义 MCP 的使用条件](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

## 手动安装

### 部署 Worker

先安装 Git、Node.js 22.14 或更新版本及 npm，在本地终端执行以下命令。

```sh
git clone --branch v1.1.0 --depth 1 https://github.com/DayuGuo/Twitter-MCP.git
cd Twitter-MCP
npm ci
npm run setup -- status
npx wrangler login
npm run setup -- deploy --name twitter-x-mcp --owner YOUR_X_OWNER
npm run setup -- connect
```

请使用发行版 `v1.1.0`。将 `YOUR_X_OWNER` 替换成你的 X 用户名（例如 `@your_handle`）或数字用户 ID。使用用户名时，第一次授权请确认是你想连接的账号。首次登录成功后，Worker 会记录其数字 ID，更换用户名也可使用原账号重新连接。Worker 名称请选当前 Cloudflare 账号内独立使用的名称。若 Wrangler 已登录目标账号，可以跳过登录命令。一个登录有多个 Cloudflare 账号时，运行 `npx wrangler whoami` 查看账号，在部署命令末尾添加 `--account ACCOUNT_ID` 指定目标。部署会创建 KV 命名空间和 Worker，配置保存在被 Git 忽略的 `.setup/` 目录中。之后在原目录运行 `npm run setup -- deploy` 即可复用部署。运行 `connect` 后会显示配置所需的网址，结尾为 `/oauth/x/callback` 的填到 X，结尾为 `/mcp` 的填到客户端。

### 配置 X 应用

进入 X 开发者控制台。如果页面还停在显示 Consumer Key 和 Bearer Token 的弹窗，先关闭弹窗，再到左侧 **Apps** 点击应用名称。在应用详情中打开 **User authentication settings → Set up**，已配置过的应用也可以从 **OAuth 2.0 Keys → Edit settings** 进入。[X 开发者控制台](https://console.x.com/)

- 应用类型选 **Web app, automated app or bot**。如果页面显示应用权限选项，选 **Read**。
- 运行 `npm run setup -- connect` 后，把输出中的 **X Web App callback** 填入 **Callback URI / redirect URL**，把 **X Web App website** 填入 **Website URL**。
- 保存后，X 会显示 OAuth 2.0 **Client ID** 和 **Client Secret**。将它们存入密码管理器，再按下方方法私密输入。[X 官方应用设置说明](https://docs.x.com/fundamentals/developer-apps)

点击安装助手输出的 **Cloudflare Worker settings** 链接，在 **Variables and Secrets** 中添加两个 **Secret**，名称分别为 `X_CLIENT_ID` 和 `X_CLIENT_SECRET`。填写刚获得的 OAuth 2.0 凭据，保存并部署设置。如果习惯使用命令行，也可以在自己的终端运行以下命令，等到隐藏输入提示出现后再粘贴对应值。

```sh
npx wrangler secret put X_CLIENT_ID --config .setup/wrangler.json
npx wrangler secret put X_CLIENT_SECRET --config .setup/wrangler.json
npm run setup -- verify
```

在控制台中保存凭据后，也要运行一次 `npm run setup -- verify`。它会检查 Worker、OAuth 发现信息和受保护的 MCP 入口。结果还会提示是否已设置两项凭据。下一步在已连接的客户端里成功调用 `x_get_me`，就能确认凭据有效。

### 在 ChatGPT 中连接

1. 打开网页版 **Plugins → ＋ → Add custom MCP server**。名称可填 **X Reader**，服务器地址粘贴安装助手给出的完整 HTTPS MCP 地址。[ChatGPT 插件页](https://chatgpt.com/plugins)
2. 认证选 **OAuth**，注册方式选 **Dynamic Client Registration（DCR，动态注册）**。Worker 会为 ChatGPT 注册客户端并处理回调，这个表单的 Client ID 和 Secret 可以留空。如果页面要求填写 Scopes，填 `x:read offline_access`。
3. 创建并安装插件，在 Worker 授权页点击 **Continue with X**，登录部署时指定的 X 账号并授权。
4. 新开对话，选中 **@X Reader**，输入「当前连接的是哪个 X 账号？」。核对返回的用户名后，再问「列出我最近的三条 X 书签，并附原帖链接」。书签为空时，返回空列表也代表这次读取成功。[OpenAI 连接指南](https://developers.openai.com/api/docs/guides/custom-mcp-server)

ChatGPT 帮助中心现在的说明是：在 **Plugins** 里添加自定义 MCP，不需要先打开 Developer Mode。该文写明可在 ChatGPT 网页版的 Business、Enterprise 和 Edu 中使用，且工作区需允许 **Create plugins with MCPs**。[ChatGPT 帮助](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

### 其他客户端

Claude、Grok、Codex、Cursor 以及其他使用 Streamable HTTP 的客户端，都用同一个 MCP 地址。逐步操作写在安装助手里。能走 OAuth 的客户端在 Worker 页面登录。只会发送 bearer token 的客户端，还要自己设置密钥 `MCP_BEARER_TOKEN`，并在浏览器里打开一次 Worker 的 `/link`。在你自己的终端输入密钥：

```sh
npx wrangler secret put MCP_BEARER_TOKEN --config .setup/wrangler.json
```

不要把密钥粘贴到对话里，也不要提交到 Git。在本机用 `openssl rand -base64 32 | tr -d '\n'` 生成一行（至少 32 个字符，不能只是空格），放进密码管理器。空值或过短的值会被拒绝。

## 可以怎么用

| 用途 | 工具 | 可以这样问 |
| --- | --- | --- |
| 确认账号 | `x_get_me` | 当前连接的是哪个 X 用户？ |
| 用户和动态 | `x_get_user` · `x_get_user_posts` | 查看 @NASA 的资料，并给出最近三条帖子的链接。 |
| 近期搜索 | `x_search_recent_posts` | 搜索近期包含「radio astronomy」的帖子，附原帖链接。 |
| 我的书签 | `x_get_bookmarks` | 帮我总结最近的三条书签，保留链接。 |
| 我的关注 | `x_get_following` | 列出我所关注账号的第一页。 |
| 首页时间线 | `x_get_home_timeline` | 列出我的「正在关注」时间线最新五条帖子，附上原帖链接。 |

首页工具按时间从新到旧读取已关注账号的帖子。X 的「为你推荐」（For You）不在这个接口的范围内。每次调用读取一页，可以接着问「继续读下一页」。X 最多提供最近 7 天内的 3,200 条帖子。X 按返回的资源计费，连续翻页时可以指定总条数，例如「最多读 20 条」。[X 时间线范围与分页](https://docs.x.com/x-api/posts/timelines/integrate) · [X API 定价](https://docs.x.com/x-api/getting-started/pricing)

X 按相应接口返回的资源计费。支持分页的接口可以继续读取下一页，查询大量关注账号或帖子前，先读一小页即可。Cloudflare 托管读取服务，请求返回的数据会进入当前对话。此项目提供只读工具。需要停用时，在该客户端移除连接。要撤销 X 端授权，请在 X 的 **Security and account access → Apps and sessions → Connected apps** 中撤销该应用。

## 常见问题

| 遇到的情况 | 怎么处理 |
| --- | --- |
| 客户端提示动态注册不可用 | 确认服务器地址属于刚部署的 Worker，且以 `/mcp` 结尾，用安装检查验证 Worker 的 OAuth 发现信息。此服务不提供 Client ID Metadata Documents，请选择动态注册，或改用 bearer token。 |
| X 提示回调地址不匹配 | 打开 X 应用，把部署输出的完整 Worker 回调地址（包括路径）复制到回调地址列表并保存。 |
| 授权时提示不是允许的账号 | 登录部署时指定的 X 账号，再次授权。 |
| X 提示余额不足或限流 | 余额不足时查看 X Developer Console 的 Billing。触发限流时等到提示的重置时间再试。 |
| 本地检查通过，客户端读取失败 | 在该客户端完成安装和 X 授权，新开对话并实际读取当前账号。 |
| 已在 ChatGPT 连接，却找不到首页时间线工具 | 部署新版 Worker 后，在 ChatGPT 的应用详情里刷新这个插件，再新开对话，选中 **@X Reader**，试读「正在关注」的最新五条帖子。现有 X 授权已包含所需的读取权限。[OpenAI 连接指南](https://developers.openai.com/api/docs/guides/custom-mcp-server) |
