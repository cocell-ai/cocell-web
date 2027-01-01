# CoCell Web 0.1

在浏览器中查看项目、使用 Codex、Claude Code 和 Gemini CLI、处理审批并维护设备。会话保存在运行原生工具的设备上。嵌入式聊天组件位于 [acp-chat](acp-chat/)。

## 本机启动

使用 Node.js 22.18+ 和 pnpm 10。把 [CoCell](https://github.com/cocell-ai/cocell) 检出到相邻的 `../co-cell`。按其 README 安装 CLI、启动 Connector 并注册一个项目。回到 Web 仓库执行以下命令。

```sh
pnpm --dir ../co-cell install --frozen-lockfile
pnpm --dir ../co-cell build
pnpm --dir acp-chat install --frozen-lockfile
pnpm --dir acp-chat build
pnpm install --frozen-lockfile
pnpm build
COCELL_WEB_MODE=local pnpm start
```

访问 <http://127.0.0.1:7320>。本机模式通过当前用户的 Connector 套接字自动发现已注册工具，无需 PostgreSQL 或网页登录。只监听本机，切勿把这个免登录端口转发给其他人。管理页面需要多机模式。

## 多机启动

为 Web 准备独立 PostgreSQL 数据库和账号，首次使用时应用 [sql/schema.sql](sql/schema.sql)。通过运行环境注入以下配置，运行 `pnpm start`。

| 变量 | 用途 |
| --- | --- |
| `COCELL_WEB_DATABASE_URL` | Web 登录库连接 |
| `COCELL_WEB_TOKEN` | 与 Server 相同的管理令牌，至少 16 位，随机生成并私密保存 |
| `COCELL_URL` | Server 地址，跨机用 `wss://`，本机默认 `ws://127.0.0.1:7310` |
| `COCELL_WEB_BIND`、`PORT` | 默认 `127.0.0.1` 和 `7320` |
| `COCELL_WEB_ORIGIN` | 启用端口预览时填写 Web 的 HTTPS 源，并配置相应的通配子域名、证书和转发 |

只面向互信用户。经 HTTPS 访问，代理需正确传递 Host 和 X-Forwarded-Proto，并支持 WebSocket 和流式响应。登录者拥有管理权限。浏览器 Cookie 在访问时续期 400 天，服务端登录无自动过期时间。离开共享设备前请退出登录。泄露时轮换 Server 和 Web 的共享令牌并重启，旧登录会失效。

## 接入原生工具

在设备上使用同一普通用户完成原生 CLI 登录。多机模式可从设备维护页安装组件，安装或卸载后在空闲时重启 Connector。已有服务可在私有的 `~/.cocell/config/device-commands.json` 中注册命令，使用形如 `[{"name":"gemini-acp","path":"/绝对路径/gemini-acp"}]` 的数组，文件权限设为 600。自定义配置目录以 CLI 为准。

| 工具 | 设备端要求 |
| --- | --- |
| Codex | 安装 Codex，启动独立 App Server，用 `codex-app-server` 代理其 Unix socket |
| Claude Code | 先装 Claude Code，再装 [Claude App Server](https://github.com/cocell-ai/claude-app-server)，使用 `claude-app-server` 代理 |
| Gemini CLI | 按需启动。受管 CLI 内置 `gemini-acp` 代理。已有 Gemini 可执行 `cocell manager enable` 并重启 Connector。原生 CLI 需要先配置认证才能列出历史 |

默认根据 `cocell-manager` 和代理命令发现工具。也可给 Web 设置 `COCELL_NATIVE_AGENTS='{"local":["gemini"],"laptop":["codex","claude-code","gemini"]}'` 显式指定，配置优先于自动发现。手动部署可参考 [host](host/) 下的代理脚本，确保可执行并配置对应套接字或服务入口。

[会话占用与冲突说明](tmp/docs/session-ownership.md) 列出支持范围及已验证版本。结束当前任务并释放会话后再切换客户端。Web 空闲 30 分钟尝试释放，遇到占用或历史变化会拦截发送。Gemini CLI 0.44.1 的旧会话恢复已禁用，0.74.1 已验证可恢复。

## 验证与更新

运行 `pnpm typecheck`、`node --test server/*.test.ts` 和 `pnpm --dir acp-chat test:fixtures`。本地容器构建使用 `./build.sh`，需要 Docker Buildx。发布镜像为 `ghcr.io/cocell-ai/cocell-web:sha-<提交 SHA>`，部署时记录并使用镜像摘要。通过 `/api/version` 核对运行版本，回退时恢复上一个已验证摘要。

[MIT 许可证](LICENSE) · [第三方测试材料许可](acp-chat/fixtures/licenses/NOTICE)
