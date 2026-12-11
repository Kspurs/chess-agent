# 部署指南

## 1. 域名与 TLS

为服务准备固定 HTTPS 域名，例如 `https://mcp.example.com`。配置：

```text
PUBLIC_BASE_URL=https://mcp.example.com
MCP_RESOURCE_URL=https://mcp.example.com/mcp
LICHESS_REDIRECT_URI=https://mcp.example.com/oauth/lichess/callback
MCP_ALLOWED_HOSTS=mcp.example.com
MCP_ALLOWED_ORIGINS=mcp.example.com
```

TLS 应在可信反向代理或负载入口终止。应用只信任明确列出的 Host 和 Origin。

## 2. 身份提供方

本服务是 OAuth Resource Server，不负责给 MCP 客户端签发登录 Token。配置外部
OAuth 2.1/OIDC 服务，并确保 access token 是可通过 JWKS 校验的 JWT，至少包含：

- `iss`：与 `MCP_AUTH_ISSUER` 一致
- `aud`：包含 `MCP_AUTH_AUDIENCE`
- `sub`：稳定的最终用户标识
- `exp`：有效期
- `scope` 或 `scp`：包含 `MCP_REQUIRED_SCOPE`
- `client_id` 或 `azp`：建议提供

设置授权端点、Token 端点和 JWKS URL。MCP 客户端会通过
`/.well-known/oauth-protected-resource/mcp` 发现身份提供方。

## 3. Lichess OAuth

在 Lichess 使用部署域名作为公开 client ID，并配置完全一致的回调地址。MVP 的
只读工具不要求特权 scope，因此 `LICHESS_OAUTH_SCOPES` 默认为空。增加私有 Study、
谜题活动等功能时，再按最小权限加入相应 scope。

## 4. PostgreSQL

创建独立数据库用户，授予该 schema 所需的最小权限，然后运行：

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f apps/lichess-mcp/migrations/001_initial.sql
```

迁移包含：

- 原子消费 OAuth state
- 每个内部用户一条当前凭据
- 同一个活跃 Lichess 账户不能绑定两个内部用户
- 仅记录元数据的审计日志

数据库备份包含加密 Token。备份和数据库用户仍应按敏感数据管理。

## 5. 密钥

生成 32 字节随机密钥：

```bash
openssl rand -base64 32
```

通过部署平台 Secret 注入：

```text
TOKEN_ENCRYPTION_KEY=base64:<生成值>
```

不要把密钥放进镜像、Git、日志或 MCP 工具结果。轮换主密钥前需要实现双密钥读取
与后台重加密；直接替换会让现有凭据无法解密。

## 6. 单副本约束

Lichess 要求同一时间只发送一个请求。本 MVP 用进程内队列实现，因此生产部署的
副本数必须是 1。增加副本前，使用 Redis/PostgreSQL advisory lock 或专门队列实现：

- 全实例互斥
- `429` 后全实例至少暂停一分钟
- 有界队列和租户公平性
- worker 崩溃后的 lease 恢复

## 7. 健康检查与发布

- 存活：`GET /healthz`
- 就绪：`GET /readyz`
- MCP：`POST /mcp`
- Lichess callback：`GET /oauth/lichess/callback`

发布前执行：

```bash
pnpm --filter @chess-agent/lichess-mcp check
pnpm --filter @chess-agent/lichess-mcp test
pnpm --filter @chess-agent/lichess-mcp build
pnpm eslint apps/lichess-mcp/src apps/lichess-mcp/tests
```

当前 `/readyz` 只表示进程已装配。正式生产可在后续加入数据库探针，但要避免健康
检查本身对数据库造成高频压力。

