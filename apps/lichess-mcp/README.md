# Lichess MCP

面向多用户的远程 Lichess MCP Server MVP。服务使用 MCP Streamable HTTP、外部
OAuth 2.1/OIDC 身份提供方、Lichess OAuth2 PKCE、PostgreSQL 和加密 Token 存储。

## 已实现

- MCP SDK v2（协议版本 `2026-07-28`，兼容无状态旧版请求）
- MCP Bearer JWT 的签名、issuer、audience、expiry 和 scope 校验
- RFC 9728 Protected Resource Metadata
- 从 `issuer + subject` 派生不可猜测的内部用户 ID
- Lichess OAuth2 Authorization Code + PKCE S256
- 一次性、限时、数据库原子消费的 OAuth state
- AES-256-GCM Token 加密，内部用户 ID 作为附加认证数据
- PostgreSQL 用户凭据、OAuth state 和审计记录
- 全进程串行 Lichess 请求队列
- 遇到 `429` 后至少暂停一分钟再重试一次
- 响应大小、超时、参数、目标 origin 和安全错误信息限制
- 8 个 MCP 工具，其中 Lichess 数据工具均为只读
- 单元测试和真实 MCP Client/Streamable HTTP 协议测试

## 安全边界

```text
MCP Client
  -> 外部身份提供方签发的 MCP access token
  -> JWT 校验并派生内部 userId
  -> MCP tool handler（工具参数不包含 userId）
  -> 按内部 userId 读取加密 Lichess token
  -> 全局串行队列
  -> lichess.org
```

工具调用者不能提交或选择内部 `userId`。租户只能来自已验证 access token 的
`iss` 和 `sub`。即便数据库中的密文被交换到另一个用户名下，AES-GCM 的 AAD
校验也会阻止解密。

## MCP 工具

| 工具 | 类型 | 说明 |
|---|---|---|
| `lichess_connection_status` | 只读 | 当前 MCP 用户的连接状态 |
| `lichess_start_oauth` | 本地状态写入 | 创建短期 Lichess OAuth URL |
| `lichess_get_my_profile` | 只读 | 已连接账户资料 |
| `lichess_get_user` | 只读 | 公共用户资料 |
| `lichess_get_my_recent_games` | 只读 | 当前用户最近 1–50 盘棋 |
| `lichess_get_game` | 只读 | 单盘棋、走法、时钟和 PGN |
| `lichess_get_daily_puzzle` | 只读 | 每日谜题 |
| `lichess_get_opening_explorer` | 只读 | 指定 FEN 的开局统计 |

## 本地启动

要求 Node.js 24、pnpm、PostgreSQL 和一个能够签发 JWT access token 的 OAuth/OIDC
身份提供方。

```bash
pnpm install
cp apps/lichess-mcp/.env.example apps/lichess-mcp/.env
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f apps/lichess-mcp/migrations/001_initial.sql
pnpm --filter @chess-agent/lichess-mcp build
node --env-file=apps/lichess-mcp/.env apps/lichess-mcp/dist/main.js
```

生成本地 32 字节 Token 加密密钥：

```bash
openssl rand -base64 32
```

把输出写为 `TOKEN_ENCRYPTION_KEY=base64:<输出>`。不要提交 `.env`。

Lichess OAuth 应用的 client ID 通常使用你的域名，并把回调设置为：

```text
https://你的域名/oauth/lichess/callback
```

连接 MCP 后，先调用 `lichess_start_oauth`，在浏览器打开返回 URL 完成授权。

## 验证

```bash
pnpm --filter @chess-agent/lichess-mcp check
pnpm --filter @chess-agent/lichess-mcp test
pnpm --filter @chess-agent/lichess-mcp build
pnpm eslint apps/lichess-mcp/src apps/lichess-mcp/tests
```

更完整的上线步骤见 [部署文档](docs/deployment.md)，威胁模型和密钥处理见
[安全文档](docs/security.md)。

## 目录

- `src/auth`：MCP 入口鉴权与 Lichess OAuth PKCE
- `src/context`：每次请求的用户上下文
- `src/storage`：OAuth state、凭据和审计日志的持久化端口
- `src/security`：Token 加密和审计
- `src/lichess`：Lichess HTTP 客户端与全局限流
- `src/mcp`：MCP Server、HTTP transport 和工具注册
- `migrations`：生产数据库表结构
- `tests`：架构、隔离、认证和协议测试

## MVP 限制

- 必须部署为单副本。当前串行队列是进程级；水平扩容前需要替换成分布式租约队列。
- 数据库迁移需由部署流程显式执行。
- 身份提供方必须支持带 `sub`、`exp`、目标 audience 和所需 scope 的 JWT。
- 尚未提供挑战、走棋、私信或赛事等写工具。
- Lichess Token 使用单一主密钥加密；高安全等级部署应改为 KMS envelope encryption。
