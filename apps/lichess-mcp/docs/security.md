# 安全模型

## 信任边界

存在两个互相独立的 OAuth 关系：

1. MCP Client 向外部身份提供方获取访问本服务的 access token。
2. 本服务代表该内部用户向 Lichess 完成 PKCE 授权。

MCP access token 不能当作 Lichess Token 使用，Lichess Token 也不能授权 MCP 请求。

## 租户隔离

内部 `userId` 是 `SHA-256(issuer || NUL || subject)` 的截断、URL-safe 表示。工具参数
没有 `userId` 字段。每次处理工具调用时，只从 MCP SDK 已验证的 `AuthInfo` 创建
请求上下文，再用其中的内部 ID 查询凭据。

数据库同时限制一个内部用户只能有一条当前凭据、一个活跃 Lichess ID 只能绑定一个
内部用户。测试覆盖两个 MCP Token 同时请求时的隔离行为。

## OAuth state 与 PKCE

- state 使用 256 位随机数，数据库只保存 SHA-256 哈希。
- code verifier 使用独立的 256 位随机数并加密保存。
- state 默认 10 分钟过期。
- callback 使用条件更新原子消费 state，重放会失败。
- post-connect redirect 只能是本服务内以 `/` 开头的路径。

## Token 加密

Lichess access token 使用 AES-256-GCM；随机 96 位 IV，内部用户 ID 作为 AAD。数据库
从不接收明文 Token。明文只在请求发送前短暂存在内存，并且不会进入工具结果、审计
记录或应用日志。

MVP 使用单一主密钥。更高等级部署应使用云 KMS/HSM envelope encryption，并记录
key version 以支持在线轮换。

## 出站请求

- 目标只能是配置的 Lichess 与 Opening Explorer origin。
- 用户输入只能进入经过编码的 path segment 或受控 query。
- 请求有超时、取消和最大响应体限制。
- 全部 Lichess 请求串行执行。
- `429` 触发至少一分钟暂停，之后最多自动重试一次。
- 上游错误只返回长度受限、结构化的安全信息。

## 审计

审计日志记录内部用户、请求 ID、动作、可选资源 ID、结果和时间，不记录 Token、PGN
或 API 响应。当前策略是 fail-closed：审计写入失败会让被审计操作失败。

## 尚未覆盖

- 水平扩容时的分布式限流
- KMS 密钥轮换
- 自动 Token 撤销与账户断开工具
- 数据保留和用户删除工作流
- WAF、DDoS、集中指标和告警
- 写工具的二次确认、幂等键和细粒度 Lichess scope

