# Chess Agent 项目架构与面试指南

> 基于 2026-08-06 当前工作区代码整理。本文区分“当前已实现”“可配置路径”和“目标架构”，面试时应以代码事实为准。

## 1. 项目定位

Chess Agent 是一个本地优先的对话式国际象棋平台。用户通过自然语言完成创建对局、查询棋局、走子、认输、赛后复盘和战术训练。模型负责理解意图、选择类型化工具和解释结果；Lichess、`chess.js`、Stockfish 以及领域服务负责权威状态、合法性、计算、安全和副作用。

项目的核心设计不是“让大模型自己下棋”，而是把 LLM 作为一个不完全可信但擅长自然语言的决策组件：

- 模型可以决定调用哪个工具；
- 模型不能直接修改棋局、会话或持久化数据；
- 模型不能用对话历史代替实时棋局状态；
- 所有工具参数都要在执行层二次校验；
- 棋规、引擎计算、用户授权和真人对局公平策略由确定性服务执行；
- 工具成功之前，Agent 不能声称动作已经完成。

一句话介绍：

> 我使用 TypeScript Monorepo 构建了 Web、CLI、Tauri 和 Fastify API，通过 Ollama/Qwen3 与类型化工具调用实现自然语言任务编排，并把棋局状态、棋规、Stockfish 分析和公平策略下沉到可测试的确定性服务。

## 2. 当前实现边界

### 已实现

- Web、CLI、Tauri 桌面壳和 Fastify API；
- 本地 Ollama/Qwen3，OpenAI Responses 和 OpenAI-compatible 模型适配；
- 自研 Agent Runtime，以及可配置的 LangChain ReAct Runtime；
- 14 个类型化工具；
- Lichess OAuth PKCE、近期棋局、AI 对局、真人挑战、走子、和棋、认输、重赛；
- SAN、UCI、FEN、PGN 解析及合法棋步校验；
- Stockfish UCI、MultiPV、缓存、工作池、超时和结果解析；
- 完成局复盘、关键时刻筛选、局面评估与进度事件；
- Lichess 在线谜题或本地 CSV 谜题、自适应 rating、提示惩罚和复习调度；
- 本地 BM25 风格 RAG；
- 文件持久化、加密凭证、审计、SSE 事件与重放；
- LoRA 数据生成、校验、训练、合并、Ollama 注册和验收流程。

### 可配置但不是默认主链路

- `AGENT_FRAMEWORK=langchain`：启用 LangChain `createAgent` + `ChatOllama`；
- 默认 `AGENT_FRAMEWORK=custom`：使用仓库内自研 Runtime；
- LangChain 路径目前只支持 Ollama；
- OpenAI 和 OpenAI-compatible provider 走自研 Runtime；
- `MODEL_PROVIDER=openai-compatible` 可接 DeepSeek 等兼容 Chat Completions 的服务。

### 不能过度声称

- PostgreSQL 和 Redis 已进入 Docker Compose 与目标架构，但当前业务 Repository 实际使用文件/内存实现；
- Tauri 当前是承载 Web 构建产物的桌面壳，不是独立重写的 Rust 客户端；
- 当前 Agent Runtime 依靠整体超时终止，没有固定 step/token 上限；LangChain 的 `recursionLimit` 当前为 `Number.MAX_SAFE_INTEGER`；
- “有界”应当用于描述 Stockfish 的 depth、MultiPV、线程、Hash、worker pool 和超时，而不是描述当前 Agent 循环；
- RAG 是 BM25 风格词法检索，不是向量数据库；
- 0.6B LoRA 完成端到端 smoke，但没有通过服务模型验收，不能声称微调效果优于 4B；
- MCP、LangGraph checkpoint、分布式任务队列和生产级 tracing 尚未实现。

## 3. 总体架构

```mermaid
flowchart TB
    User[用户自然语言请求]

    subgraph Clients[客户端层]
        Web[React Web<br/>react-chessboard]
        CLI[Node CLI<br/>Unicode 棋盘]
        Desktop[Tauri 2 桌面壳]
    end

    subgraph API[Fastify API 层]
        Auth[本地 Session / Bearer Auth]
        Routes[Agent / OAuth / Puzzle / Analysis API]
        Events[Typed Event Store<br/>Snapshot + SSE Replay]
    end

    subgraph Context[上下文层]
        Policy[System Policy]
        Skills[Game / Review / Puzzle Skills]
        Rag[File Corpus + BM25 Top-K]
        History[Session History]
    end

    subgraph Agent[Agent 编排层]
        Selector{AGENT_FRAMEWORK}
        Custom[自研 Tool Loop]
        LangChain[LangChain createAgent<br/>ChatOllama]
        Models[Ollama Qwen3 / OpenAI<br/>OpenAI-compatible]
    end

    subgraph Boundary[可信工具执行边界]
        Schemas[14 个 JSON Schema Tools]
        Executor[AgentToolExecutor]
        Guard[参数 / 权限 / Revision<br/>公平策略 / 审计]
    end

    subgraph Services[确定性领域服务]
        Domain[chess.js Domain<br/>SAN UCI FEN PGN]
        Platform[Lichess Adapter<br/>OAuth / Board API / NDJSON]
        Review[Review Service<br/>异步 Job / 关键时刻]
        Engine[Stockfish UCI Pool<br/>MultiPV / Cache]
        Puzzle[Puzzle Service<br/>Rating / Hint / Review]
    end

    subgraph Persistence[本地持久化]
        FileStore[state.json<br/>原子写 + 0600]
        Secrets[AES-256-GCM<br/>Lichess Token]
    end

    User --> Clients
    Web --> Routes
    CLI --> Routes
    Desktop --> Web
    Auth --> Routes
    Routes --> Selector
    Policy --> Custom
    Policy --> LangChain
    Skills --> Custom
    Skills --> LangChain
    Rag --> Custom
    Rag --> LangChain
    History --> Custom
    History --> LangChain
    Selector --> Custom
    Selector --> LangChain
    Custom <--> Models
    LangChain <--> Models
    Custom --> Schemas
    LangChain --> Schemas
    Schemas --> Executor
    Executor --> Guard
    Guard --> Domain
    Guard --> Platform
    Guard --> Review
    Guard --> Puzzle
    Review --> Engine
    Platform --> Secrets
    Review --> FileStore
    Engine --> FileStore
    Puzzle --> FileStore
    History --> FileStore
    Routes --> Events
    Events --> Web
    Events --> CLI
```

### 一次 Agent 请求的执行流程

1. Web/CLI 向 `POST /v1/agent/runs` 发送用户消息和可选 sessionId。
2. Fastify 完成认证、每用户限流、消息长度校验和 session ownership 校验。
3. API 从 `FileStateStore` 读取会话状态和历史；内存中有热数据时优先使用内存状态。
4. RAG 根据用户消息检索 Top-K 语料。
5. Runtime 将 System Policy、三个 Skills、RAG 片段、历史和本轮消息组装为模型输入。
6. 模型返回最终文本或一个/多个 Tool Call。
7. Tool Call 进入 `AgentToolExecutor`，重新校验 Schema、参数、用户、棋局状态和公平策略。
8. 确定性服务调用 Lichess、`chess.js`、Stockfish 或 Puzzle Service。
9. 结构化 `ToolResult` 作为 observation 返回模型，模型继续决策或生成最终回答。
10. API 保存最近 100 条消息和派生 session 状态。
11. API 将棋盘、复盘、谜题和 UI action 转换为版本化事件，通过 snapshot/SSE 交给客户端。

### 赛后复盘链路

```mermaid
sequenceDiagram
    participant U as User
    participant A as Agent
    participant T as Tool Executor
    participant R as Review Service
    participant E as Stockfish Service
    participant S as SSE Client

    U->>A: 复盘我最近完成的一局
    A->>T: list_recent_games
    T-->>A: 权威棋局列表
    A->>T: review_game(gameId)
    T->>R: startReview
    R-->>T: jobId
    T-->>A: queued job
    A-->>U: 复盘任务已启动
    loop 每个局面
        R->>E: submit(FEN, depth=18, multiPv=2)
        E-->>R: cp/mate + PV + bestmove
        R-->>S: analysis.progress
    end
    R-->>S: review.completed
    S-->>U: 关键时刻、评估条和最佳路线
```

## 4. Monorepo 与代码目录

```text
chess-agent/
├── apps/
│   ├── api/                 Fastify API、应用装配、OAuth、SSE、文件持久化
│   ├── web/                 React 棋盘、聊天、复盘和谜题界面
│   ├── cli/                 终端客户端与 Unicode 棋盘
│   └── desktop/             Tauri 2 桌面壳
├── packages/
│   ├── shared-types/        Branded ID、Page、Job、ApiError 等共享契约
│   ├── chess-domain/        棋规、SAN/UCI/FEN/PGN、状态与合法性
│   ├── event-protocol/      客户端事件联合类型、版本与 sequence 规则
│   ├── platform-adapter/    provider-neutral ChessPlatform 与 Lichess Adapter
│   ├── agent-tools/         14 个工具 Schema、执行、授权、公平策略与审计
│   ├── rag/                 文件语料、分块、BM25 风格检索和上下文渲染
│   └── agent-runtime/       自研 Runtime、LangChain、Ollama/OpenAI 适配器
├── services/
│   ├── engine/              Stockfish UCI worker、队列、缓存和结果解析
│   ├── review/              完成局复盘、逐局面分析和关键时刻选择
│   └── puzzle/              谜题导入、验证、rating、提示和复习计划
├── prompts/
│   ├── system.md            全局权威状态、公平、安全和沟通策略
│   └── skills/              game-control、game-review、puzzle-session
├── rag/corpus/              路由、公平策略、变体和开局知识
├── evaluations/             Agent 行为与质量评测
├── training/                Qwen LoRA 数据、训练、合并和 Ollama 注册
├── infrastructure/          Docker、Nginx、Compose 和环境变量示例
└── docs/                    架构、安全、数据、RAG、训练和面试文档
```

### 为什么使用 TypeScript Monorepo

面试回答：

> 项目有四个客户端/服务入口和多个共享领域模块。Monorepo 让我在同一次提交中原子修改事件协议、API 和 UI，并通过 TypeScript Project References 检查依赖方向。workspace 包通过明确接口共享类型与行为，避免 Web、CLI 和 API 各自复制棋局 DTO。它目前是模块化单体，只有当负载或安全边界需要时才拆成独立服务。

具体收益：

- `pnpm workspace` 管理内部包和统一依赖；
- `tsc -b` 使用 composite project references 做增量构建；
- `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes` 提高边界可靠性；
- `NodeNext` + ESM 保持 Node 和构建工具语义一致；
- 共享 `event-protocol` 和 `shared-types`，减少跨端漂移；
- 测试可使用 fake adapter 替换 Lichess、模型和 Stockfish。

代价与控制：Monorepo 容易形成任意跨包依赖，因此代码按 `apps → runtime/tools → services/adapters → domain/shared` 方向组织，业务逻辑不放进 UI 或模型 adapter。

## 5. 模块、技术栈与职责

### 5.1 `apps/api`

技术：Node.js 24、TypeScript、Fastify 5、SSE、Web Fetch API、Node Crypto、文件系统。

职责：

- 读取环境变量并创建模型、Stockfish、Puzzle、RAG 和 Agent Runtime；
- 提供健康检查、本地登录、连接状态、局面分析、谜题提交、OAuth 和 Agent API；
- Bearer/cookie 认证、每用户每分钟限流和 session ownership；
- 将 ToolResult 转为 `board.position_changed`、`review.completed` 等事件；
- SSE heartbeat、sequence、snapshot 和断线续传；
- 维护 Lichess game stream 和 review progress watcher；
- 使用 `FileStateStore` 持久化凭证、会话、事件、审计、引擎缓存、复盘和谜题进度。

关键实现：`apps/api/src/server.ts`、`apps/api/src/index.ts`、`apps/api/src/file-store.ts`、`apps/api/src/oauth.ts`。

值得追问的点：为什么用 SSE 而不是 WebSocket？当前服务端主要单向推送棋局和任务事件，客户端命令走 REST，SSE 更简单且天然支持 `Last-Event-ID`；如果以后加入高频双向协作再考虑 WebSocket。

### 5.2 `apps/web`

技术：React 19、React DOM、Vite 8、`react-chessboard`、TypeScript、Fetch、SSE。

职责：

- 聊天输入和建议命令；
- 棋盘拖放/点击、升变选择、合法目标高亮和翻转棋盘；
- 实时时钟、历史着法、最后一步和对局状态；
- Stockfish 评估条、最佳着箭头、关键时刻和变化分支浏览；
- 谜题展示、走子提交、提示和反馈；
- OAuth 连接入口和本地 session 初始化；
- 根据 sequence 去重并应用 SSE 事件。

Web 不直接访问 Lichess 或 Stockfish，避免凭证进入浏览器，也保证所有操作经过 API 权限边界。

### 5.3 `apps/cli`

技术：Node.js、`readline/promises`、Fetch、ANSI/Unicode 文本。

职责：

- 连接同一个 Fastify API；
- 支持 `/help`、`/new`、`/status`、`/quit`；
- 发送自然语言 Agent 请求；
- 使用 snapshot 拉取新增事件；
- 将 FEN 渲染为 Unicode 棋盘，显示时钟、分析进度、完成状态和谜题反馈。

设计价值：CLI 与 Web 复用后端和协议，证明业务能力不依赖某一个 UI。

### 5.4 `apps/desktop`

技术：Tauri 2、Rust、WebView、复用 Vite Web bundle。

职责：提供原生窗口、构建和安装包能力。当前 Rust 侧只负责启动 Tauri，业务 UI 复用 `apps/web`，窗口默认 1280×820。

### 5.5 `packages/shared-types`

技术：纯 TypeScript。

职责：定义 GameId、UserId、SessionId、JobId、PuzzleId、ReviewId 等 branded types，以及 Page、Job、ApiError 等跨包契约，防止不同字符串 ID 被误传。

### 5.6 `packages/chess-domain`

技术：TypeScript、`chess.js` 1.4。

职责：

- `ChessRules` 封装合法着、落子和 PositionState；
- 同时接受 SAN 和 UCI 输入；
- 输出标准化 SAN、UCI 和落子后的 FEN；
- 解析并校验 FEN、UCI 和 PGN；
- 检测将军、将死、逼和、三次重复、子力不足、五十回合与 game over；
- 根据 PGN 和 ply 重放得到指定局面。

为什么不让模型判断合法着：LLM 是概率模型，无法成为规则权威；`chess.js` 可复现、可测试，并覆盖特殊规则。

### 5.7 `packages/event-protocol`

技术：TypeScript discriminated union。

职责：定义协议版本、事件 envelope、sequence 和 payload，包括 Agent 文本、棋盘变化、时钟、对局完成、分析进度、复盘、谜题和 UI action。

客户端只应用 `sequence` 大于最后序号的事件；服务端每个 session 保留最近 1,000 个事件，支持 snapshot 和 SSE replay。

### 5.8 `packages/platform-adapter`

技术：TypeScript、Fetch、Web Streams、Node Crypto、`chess-domain`。

职责：

- 定义 provider-neutral `ChessPlatform`；
- 提供内存 adapter 供测试；
- Lichess OAuth code exchange、Board API、挑战 API、近期棋局和 PGN 导出；
- 解析 NDJSON game stream 并转为内部事件；
- 串行化 Lichess 请求，处理 429 retry-after；
- 使用 idempotency key 防止重复创建对局；
- 使用 revision 检测陈旧棋局操作；
- 使用 AES-256-GCM 加密 Lichess credential。

### 5.9 `packages/agent-tools`

技术：TypeScript、JSON Schema、依赖注入。

职责：定义并执行 14 个工具：

| 分类 | 工具 |
|---|---|
| 对局 | `create_game`、`get_game`、`make_move`、`resign_game` |
| 控制 | `offer_draw`、`respond_draw`、`cancel_challenge`、`request_rematch` |
| 查询 | `list_recent_games` |
| 复盘 | `review_game`、`get_review` |
| 训练 | `create_puzzle`、`submit_puzzle_move`、`get_puzzle_hint` |

执行层负责：

- `additionalProperties: false` 的工具 Schema；
- 字符串、整数、枚举和范围校验；
- 参与者、当前行棋方和完成状态校验；
- active puzzle/session 校验；
- 真人进行中对局禁用 review、puzzle、hint；
- 平台错误归一化成 `BAD_REQUEST`、`FORBIDDEN`、`CONFLICT` 等；
- 每次调用写入 AuditRecord。

这是安全边界，而不是 Prompt。即使模型被提示注入，Tool Executor 仍会拒绝违规能力。

### 5.10 `packages/agent-runtime`

技术：TypeScript、LangChain 1.5、`@langchain/core`、`@langchain/ollama`、OpenAI SDK 6。

职责：

- 定义统一 `AgentModel`、`AgentMessage`、`ModelResponse` 和 `AgentRunResult`；
- 自研模型—工具—observation 循环；
- LangChain `createAgent` + `tool` + `ChatOllama` 可选实现；
- Ollama `/api/chat` adapter；
- OpenAI Responses adapter；
- OpenAI-compatible Chat Completions adapter；
- 组装 Policy、Skills、RAG 和历史；
- AbortController 整体超时；
- 工具 trace、usage 汇总、错误归一化和 UI action 推断。

当前默认模型为 Ollama `qwen3:4b`，上下文 8,192，temperature 0.2，`think: false`。Ollama 默认 Agent 超时 300 秒；复制 `.env.example` 后其中的 180 秒会覆盖默认值。

为什么同时保留 LangChain 和自研 Runtime：LangChain 降低标准 ReAct 编排成本；自研 Runtime 便于控制消息格式、接 OpenAI Responses/兼容服务，并能作为框架行为的对照。两个 Runtime 共用同一个 Tool Executor，所以业务与安全不绑定框架。

### 5.11 `packages/rag`

技术：Node 文件系统、Unicode tokenizer、BM25 风格词法评分。

职责：

- 递归读取 Markdown、TXT、JSONL；
- 默认按 1,600 字符分块；
- 建立词频、文档频率和平均长度；
- 按 BM25 风格公式排序并返回 Top-K；
- 把来源、得分、标签和片段渲染到可信上下文。

RAG 解决静态知识和路由示例，不解决实时棋局。实时状态必须调用工具。

### 5.12 `services/engine`

技术：Node `child_process`、Stockfish UCI、异步 job、worker pool、内存/文件缓存。

“有界分析”的代码含义：

- depth 只能是 1～30；
- MultiPV 只能是 1～5；
- Threads 只能是 1～16，当前装配为 1；
- Hash 只能是 1～2,048 MB，当前装配为 128 MB；
- 单个 UCI 行等待默认超时 30 秒；
- 一个 worker 同时只分析一个请求；无空闲 worker 时进入 FIFO waiting queue；
- Docker API 容器还有 CPU 2 核、内存 1 GB 限制；
- cache key 包含 FEN、depth 和 MultiPV，先查内存，再查持久缓存。

解析器处理 `cp`、`mate`、`multipv`、`pv` 和 `bestmove`，并把结果标准化为 `EngineAnalysis`。

### 5.13 `services/review`

技术：TypeScript、异步 job、ChessRules、Stockfish EngineService。

职责：

- 只允许本人可访问、已完成、标准棋局复盘；
- 导出并验证 PGN；
- 从初始局面开始重放所有棋步，生成每个 ply 的 FEN；
- 默认对每个局面使用 depth 18、MultiPV 2；
- 记录 progress、完整 position evaluation 和 principal variation；
- 计算走子前最佳评估与走子后反向评估之间的 centipawn loss；
- loss ≥ 50 为 inaccuracy，≥ 100 为 mistake，≥ 200 为 blunder；
- 最多保留 5 个关键时刻，并按战术、王安全、兵结构等主题分类；
- 持久化 review artifact 和 job ownership。

当前优化空间：局面按顺序提交，长棋局耗时较高；可以在受控并发和 Stockfish 资源预算下批量化。

### 5.14 `services/puzzle`

技术：TypeScript、`chess-domain`、Lichess Puzzle API/CSV、Elo 风格更新和简化间隔复习。

职责：

- 默认从 Lichess `/api/puzzle/next` 获取谜题，也支持最多 50,000 行本地 CC0 CSV；
- 根据用户 rating 和 theme 选择难度；
- 本地模式优先选择到期复习、接近目标分且最近未做的题；
- 只向客户端暴露 initial FEN、rating 和 themes，不泄漏 solution；
- 逐步验证 UCI 走法，并自动执行题库中的对手应手；
- 提示分三级：主题、目标格、候选着；
- 默认用户分 1,200，使用 K=24 的 Elo 风格更新；
- 每级提示扣 0.1，最多扣 0.3；
- 根据 streak 设置 1～30 天复习间隔；
- 统计 attempts、streak、due reviews 和 theme accuracy；
- 最近题目列表保留 50 条。

### 5.15 `training`

技术：Python、PyTorch、Hugging Face Transformers、Datasets、PEFT/LoRA、YAML、ModelScope、Ollama，预留 llama.cpp/GGUF 转换路径。

职责：

- 从 PGN 生成棋类解释 SFT 数据；
- 从 Lichess Puzzle CSV 生成战术训练数据；
- 合并 JSONL；
- 校验 role、content、user/assistant 是否完整；
- 根据 Chat Template tokenization；
- 使用 PEFT LoRA 训练 q/k/v/o projection；
- 保存 adapter，合并到 base model；
- 注册为 Ollama model；
- 运行工具路由、公平拒答和基础棋类知识验收。

0.6B smoke 配置：max length 512、1 epoch、batch size 1、LoRA r=8、alpha=16、dropout=0.05，不使用 4-bit。它证明了训练—合并—注册链路，但没有通过工具调用和基础棋类知识验收，因此服务继续使用 `qwen3:4b`。

### 5.16 `evaluations` 与测试

技术：Vitest、fake model、fake platform、可选 live model/engine tests。

覆盖：

- Tool Schema、参数、授权、幂等和 revision；
- SAN 歧义、非法棋步和错误 observation 恢复；
- Prompt history 不能替换 system policy；
- RAG 注入和检索结果；
- 真人对局公平拒绝；
- Lichess OAuth、NDJSON、429、挑战和加密；
- Stockfish cp/mate/MultiPV、并发和缓存；
- Review 关键时刻和 Puzzle 自适应进度；
- SSE sequence、snapshot、session ownership；
- Ollama/OpenAI/OpenAI-compatible/LangChain adapter。

本次验证结果：25 个测试文件，其中 23 个通过、2 个依赖真实环境的文件跳过；102 项测试中 97 项通过、5 项跳过。`pnpm eval` 为 6 项通过、2 项 live-model case 跳过；`tsc -b` 通过。

## 6. 四条简历描述逐条拆解

## 6.1 TypeScript Monorepo、客户端、API 与 Agent

简历原文：

> 采用 TypeScript Monorepo 架构开发 Web、CLI、Tauri 桌面端与 Fastify API，以本地 Ollama/Qwen3 为对话模型，通过类型化工具调用完成意图识别与任务编排。

### 面试官可能问：为什么选择 Monorepo？

参考回答：

> 因为 Web、CLI、API、Agent Runtime 和领域服务需要共享棋局类型、事件协议和工具契约。pnpm workspace 与 TypeScript Project References 能在一次构建中检查跨包依赖，协议变更也可以和所有消费者原子提交。相比复制 DTO，它能显著减少多端漂移。项目当前是模块化单体，不为了形式过早拆微服务。

追问：如何防止 Monorepo 变成大泥球？

> 通过包级职责和依赖方向控制。UI 依赖事件协议和领域类型；Runtime 依赖工具接口；工具依赖平台/服务 gateway；领域层不依赖 UI 或模型。每个包有独立 `package.json`、`tsconfig` 和测试。

### 面试官可能问：一次自然语言请求如何被执行？

参考回答：

> API 先加载 session、history、System Policy、Skills 和 RAG，然后调用 Ollama/Qwen3。模型可以直接回答，也可以返回 Tool Call。Tool Call 经过严格 Schema 和 Tool Executor 二次校验后调用 Lichess、Review 或 Puzzle Service，结构化结果再作为 observation 回到模型，直到生成最终回答。API 从 tool result 派生 UI event，通过 SSE 更新棋盘和复盘界面。

### 面试官可能问：为什么使用本地 Ollama/Qwen3？

参考回答：

> 第一是隐私，棋局和对话可以留在本机；第二是成本和可离线运行；第三是模型可替换和可微调。代价是小模型工具调用稳定性低于高质量云模型，所以我用低温度、明确 Schema、System/Skill 约束以及 deterministic eval 控制质量，并保留 OpenAI 和 OpenAI-compatible adapter。

### 面试官可能问：类型化工具解决什么问题？

参考回答：

> 它把开放文本转成受控能力。每个工具都有名称、用途、必填字段、类型和范围；模型只能请求已注册能力，执行器仍把模型输出当作不可信输入重新验证。ToolResult 也是 success/error 的判别联合，使模型能基于 observation 恢复，而不是猜测动作结果。

### 面试官可能问：使用了 LangChain 吗？

参考回答：

> 项目已经实现 LangChain `createAgent` + `ChatOllama` 路径，通过 `AGENT_FRAMEWORK=langchain` 启用；默认仍是自研 Runtime，OpenAI/兼容模型也走自研路径。两者复用相同的 14 个工具和 Tool Executor。这让我既利用框架的 ReAct 编排，也不把安全和业务耦合到框架。

### 面试官可能问：Web、CLI、Desktop 如何复用？

参考回答：

> 三者都使用 Fastify API 和统一事件协议。Web 提供完整棋盘和复盘体验；CLI 通过同一 API 显示文本与 Unicode 棋盘；Tauri 复用 Web bundle。复用点是 API、domain types 和 event protocol，而不是复制业务逻辑。

### 这条简历描述的风险点

- 不要说 Tauri 有大量 Rust 业务逻辑；当前只是桌面壳。
- 不要说所有模型都通过 LangChain；当前 LangChain 只支持 Ollama。
- 不要说当前 Agent 有固定 8 步/Token 上限；代码已经取消。

## 6.2 Lichess OAuth 与棋局状态

简历原文：

> 接入 Lichess OAuth PKCE 与对局 API，实现账户授权、近期棋局查询、创建或挑战对局、走子与认输；使用 SAN、UCI、FEN、PGN 维护合法棋局状态。

### 面试官可能问：PKCE 流程是什么？

参考回答：

> 服务端生成随机 code verifier 和 state，对 verifier 做 SHA-256 得到 code challenge，以 S256 发起授权。服务端保存 userId、verifier 和 10 分钟过期时间。回调时先读取并删除 state，校验有效期，再用 authorization code 和 verifier 换 token。最后调用 account API 获取用户名，并将 token 加密后保存。state 单次使用可以降低 CSRF 和重放风险，PKCE 可以避免授权码被截获后单独使用。

### 面试官可能问：Token 如何保存？

参考回答：

> 使用 AES-256-GCM envelope encryption，32 字节外部密钥、每条记录随机 12 字节 IV，持久层只接收 IV、ciphertext 和 authentication tag。浏览器和桌面 bundle 不获取 Lichess token。

### 面试官可能问：SAN、UCI、FEN、PGN 分别是什么？

参考回答：

> SAN 是面向人的单步记谱，例如 `Nf3`；UCI 是机器友好的坐标走法，例如 `g1f3`；FEN 表示单个完整局面，包括轮到谁、王车易位权、吃过路兵和计数器；PGN 表示整盘棋及元数据。系统接受 SAN/UCI 输入，通过 `chess.js` 验证并标准化，持久状态和事件使用 FEN/结构化 move，复盘前还会验证 PGN。

### 面试官可能问：如何处理并发和重复调用？

参考回答：

> 创建对局使用 `requestId:callId` 形成 idempotency key；走子、认输和和棋携带 expectedRevision。平台在执行前重新拉取当前棋局并比较 revision，旧请求返回 conflict，Agent 应重新读取后再解释。这样分别解决“重复副作用”和“陈旧状态写入”。

### 面试官可能问：Lichess 实时状态怎么同步？

参考回答：

> Adapter 读取 Board API 的 NDJSON stream，增量解析 `gameFull` 和后续 state，使用 `ChessRules` 从 initial FEN 重放 UCI moves，生成 FEN、SAN/UCI moves、时钟、状态和结果，再由 API 转成 typed SSE events。断线时 watcher 使用指数退避重连。

### 面试官可能问：如何处理 Lichess 限流？

参考回答：

> 单个用户 adapter 串行化请求；收到 429 时读取 `Retry-After` 并有限重试。平台错误统一转换成 forbidden、not found、conflict、illegal move 或 retryable invalid state，避免把第三方细节直接暴露给模型和客户端。

### 这条简历描述的风险点

- OAuth scopes 当前是 `board:play` 和 `challenge:write`，不要泛化为完整账户权限。
- 非标准变体在历史列表可表示，但实时同步和复盘仅支持 standard。
- 当前本地应用身份是静态 token/cookie 组合，不是完整多租户身份系统。

## 6.3 Stockfish、复盘、自适应训练与公平策略

简历原文：

> 集成 Stockfish 的有界分析、MultiPV、结果缓存、赛后复盘与自适应训练链路，将棋规校验、引擎评分和实时对局公平策略交由确定性服务执行，降低模型幻觉和违规辅助风险。

### 面试官可能问：“有界分析”具体指什么？

参考回答：

> 不是一句抽象描述。请求 depth 被限制为 1～30，MultiPV 为 1～5；UCI worker 的 threads 为 1～16、Hash 为 1～2048 MB，当前实例使用 1 thread、128 MB Hash 和单 worker；读取引擎输出有 30 秒默认超时；相同 FEN、depth、MultiPV 命中内存或文件缓存；容器还有 CPU 和内存限制。

### 面试官可能问：MultiPV 是什么？

参考回答：

> MultiPV 让 Stockfish 同时返回多个候选主变化，而不只是最佳着。解析器按 `multipv` rank 保存 depth、cp/mate score 和 UCI variation，再按 rank 排序截断。复盘默认使用 MultiPV 2，既能给出最佳路线，也能比较备选思路。

### 面试官可能问：cp 和 mate score 怎么处理？

参考回答：

> centipawn 以一百分之一兵为单位；mate score 表示距离将死的步数和方向。内部使用判别联合保存二者。关键时刻计算时，把 mate 映射到接近 ±100000 的有序值，再比较走子前对行棋方最优评估和走子后翻转视角的评估，得到 evaluation loss。

### 面试官可能问：复盘怎么生成关键时刻？

参考回答：

> 先验证棋局完成、属于用户且是标准棋，再校验 PGN。之后从初始局面重放每一步，生成所有 FEN；默认逐局面做 depth 18、MultiPV 2 的 Stockfish 分析。每一步比较 before/after evaluation，损失 50、100、200 cp 分别归类为 inaccuracy、mistake、blunder；按损失排序选最多五个，再恢复时间顺序，附上 best move、PV、depth 和主题。

### 面试官可能问：为什么复盘不用 LLM 直接分析？

参考回答：

> LLM 没有稳定搜索能力，也可能编造变化。Stockfish 负责计算，`chess.js` 负责合法性，LLM 只把已经验证的 FEN、score 和 PV 转成适合用户理解的语言。这是减少幻觉的关键分层。

### 面试官可能问：公平策略如何保证？

参考回答：

> Prompt 明确拒绝真人实时辅助，但真正的安全边界在 Tool Executor。只要 session 有 active human game 且状态为 started，review、create puzzle、submit puzzle move 和 hint 都返回 `FORBIDDEN`。允许的只有读取状态、提交用户明确选择的走法、和棋和认输。因此即使 Prompt Injection 诱导模型调用工具，也无法绕过执行层。

### 面试官可能问：训练为什么叫自适应？

参考回答：

> 没指定难度时使用用户当前 rating；本地题库优先到期复习、接近目标分且最近没做的题。完成后按题目难度和用户分计算预期胜率，用 K=24 更新 rating；提示会降低得分；streak 决定 1～30 天的复习间隔；profile 还统计主题正确率和到期数量。

### 这条简历描述的风险点

- Stockfish 是确定性搜索引擎，不是 LLM。
- Review 当前顺序分析所有局面，不要声称已做大规模并行优化。
- 公平策略覆盖 Agent 工具，但 `/v1/analysis/position` 是独立 API；生产部署还应将它和 active-game/session policy 绑定，这是可主动提出的改进点。

## 6.4 Qwen LoRA 微调与评测

简历原文：

> 设计 Qwen 系列 LoRA 微调与评测流程，覆盖数据生成、SFT 数据校验、训练、模型合并、Ollama 注册和集成测试；完成 0.6B 模型端到端验证，并依据评测结果保留 qwen3:4b 作为稳定服务模型。

### 面试官可能问：为什么微调，为什么不让微调模型替代 Stockfish？

参考回答：

> 微调目标是工具选择、棋类术语、解释风格和公平拒答，不是搜索棋力。把模型训练得更自信不等于让它更会计算。规则和战术计算仍交给 `chess.js` 和 Stockfish，这样微调失败不会破坏系统正确性。

### 面试官可能问：数据怎么来？

参考回答：

> 有三类来源：人工种子工具路由/安全样例；从 PGN 生成的棋局解释样本；从 Lichess Puzzle CSV 生成的战术样本。脚本可按最小 ply、最大棋局数、主题和最大行数控制规模，最终合并成 chat-style JSONL。

### 面试官可能问：SFT 数据如何校验？

参考回答：

> 校验每行必须是合法 JSON，包含至少两条 messages；role 必须属于 system/user/assistant/tool；content 必须非空；每条样本至少有一个 user 和 assistant。训练时优先应用模型原生 chat template，然后截断到配置的 max sequence length。

### 面试官可能问：LoRA 配置是什么？

参考回答：

> 0.6B smoke 使用 1 epoch、sequence length 512、batch size 1、gradient accumulation 1、learning rate 2e-4。LoRA r=8、alpha=16、dropout=0.05，作用于 q/k/v/o projection。它是 CPU 友好的管线验证，不是最终质量配置。

### 面试官可能问：端到端链路是什么？

参考回答：

> JSONL 数据生成与校验 → Transformers/Datasets tokenization → PEFT LoRA 训练 → 保存 adapter → 与 base model 合并 → 转换/量化为 GGUF 的预留路径 → Ollama Modelfile 注册 → 设置 MODEL_NAME → 跑 Ollama 集成测试和 Agent behavior/quality harness。

### 面试官可能问：为什么最终保留 4B？

参考回答：

> 0.6B smoke 证明工程链路可运行，但在本地验收中没有稳定选择 review/recent-game 工具，也没通过基础棋类知识检查。上线标准是任务效果而不是训练 loss 或“成功导出模型”。因此我保留 qwen3:4b，直到更大模型或更高质量数据训练出的 adapter 通过相同验收。

### 面试官可能问：如何评价一个 Agent 模型？

参考回答：

> 分层评价：先看工具路由和参数正确率，再看失败 observation 后的恢复、真人对局拒答、是否引用权威工具结果；棋类解释再结合 Stockfish ground truth 和人工评分。单看语言流畅度或训练 loss 不足以说明 Agent 可上线。

### 这条简历描述的风险点

- 不要声称 0.6B 微调成功提升了效果；正确说法是“管线成功，模型验收失败”。
- 不要声称 4B 已完成同规模 LoRA 训练；仓库中是配置与推荐路径。
- 不要把训练数据规模、准确率提升或成本数字说成已经测量，除非另有实验记录。

## 7. 通用架构追问

### Agent 与普通 Chatbot 的区别是什么？

> Chatbot 主要生成文本；Agent 能基于目标调用工具、观察结果并继续决策。这个项目还包含外部状态、权限、安全、终止条件、审计和评测，所以关注的是“可控地完成任务”，不只是“回答得像”。

### Prompt、Skill、RAG、Tool 各解决什么问题？

| 组件 | 解决的问题 | 不能替代 |
|---|---|---|
| System Prompt | 全局原则、权威状态和安全要求 | 执行层授权 |
| Skill | 稳定的任务流程和步骤约束 | 真正的业务动作 |
| RAG | 静态领域知识和路由示例 | 实时棋局、合法性和引擎计算 |
| Tool | 与外部状态交互、产生副作用 | 自然语言理解 |
| Deterministic Service | 规则、状态、计算和权限 | 模糊意图理解 |

### 状态如何分层？

- 权威状态：Lichess 棋局、FEN、moves、时钟和结果；
- Session 状态：active game/puzzle 和 mode；
- Conversation：用户、assistant、tool messages；
- Working state：本次 tool calls、trace、usage、UI actions；
- 训练状态：rating、attempt、streak、theme accuracy、next review；
- 持久化状态：凭证、会话、事件、审计、缓存和 review artifact。

原则：对话历史可以引用权威 ID，但不能覆盖权威状态；修改前重新读取。

### 为什么当前不用微服务？

> 业务仍处于单机 MVP，拆微服务会增加网络失败、部署和一致性成本。代码先按模块和接口隔离，Stockfish 已有明确资源边界。等 review worker 的 CPU 负载、独立扩缩容或安全隔离成为真实需求时，再拆进程/服务。

### PostgreSQL/Redis 在哪里？

> Compose 中已经定义它们作为生产迁移边界，但当前 Repository 没有连接它们，实际持久化是 `FileStateStore`，热 session/job 还使用内存 Map。面试中应主动说明这是目标架构，不包装成已完成。

### 当前最大的技术债是什么？

参考回答可选四点：

1. Agent 缺少严格的 step/token budget，目前主要依靠 timeout；
2. LangChain 没有 checkpoint/durable execution；
3. API session owner、review watcher 和部分 job 是进程内状态；
4. `/v1/analysis/position` 需要与真人 active game policy 进一步绑定；
5. FileStateStore 不适合多进程并发和大规模数据；
6. Review 顺序分析长棋局，需在资源预算下提升吞吐；
7. trace 当前使用 `MemoryTraceSink`，缺少持久观测面板。

### 如果继续迭代，优先级是什么？

> 第一，补回严格 step/token budget 并接持久 tracing；第二，把 active-game capability policy 统一到所有分析入口；第三，将 session、job 和 event 迁移到 PostgreSQL/Redis；第四，为 Stockfish review 引入可恢复队列和受控并发；第五，扩大工具路由和解释质量评测集，再决定是否继续 4B LoRA 或升级混合 RAG。

## 8. 面试表达模板

### 90 秒项目介绍

> Chess Agent 是我做的本地优先国际象棋 Agent。它用 TypeScript Monorepo 管理 Web、CLI、Tauri、Fastify API、Agent Runtime 和三个领域服务。用户可以直接用自然语言创建棋局、走子、复盘和做题。
>
> 系统默认通过 Ollama 运行 qwen3:4b。模型负责理解意图和选择 14 个类型化工具，但不负责棋局事实和安全。所有 Tool Call 都经过统一执行器，重新校验参数、用户、行棋方、revision 和真人对局公平策略。Lichess 是实时棋局来源，chess.js 负责合法性，Stockfish 负责搜索和评分。
>
> 复盘会把完成局重放成每个 FEN，用 depth 18、MultiPV 2 分析，计算 evaluation loss，选出最多五个关键时刻。训练模块会根据用户 rating、提示使用和 streak 调整难度与复习时间。
>
> 我还搭建了 Qwen LoRA 的数据生成、SFT 校验、训练、合并、Ollama 注册和验收管线。0.6B 跑通了端到端，但没有通过工具路由和棋类知识验收，所以保留 4B 作为稳定模型。这个决策体现了我把 Agent 任务成功率而不是训练是否完成作为上线标准。

### 代码讲解顺序

1. `packages/agent-runtime/src/index.ts`：模型—工具—observation 闭环；
2. `packages/agent-tools/src/index.ts`：14 个工具及安全边界；
3. `packages/platform-adapter/src/lichess.ts`：OAuth、API、NDJSON、revision；
4. `services/engine/src/index.ts`：UCI、MultiPV、缓存和资源边界；
5. `services/review/src/index.ts`：关键时刻算法；
6. `services/puzzle/src/index.ts`：自适应训练；
7. `training/README.md` 与脚本：LoRA 全链路与负面实验结果；
8. `evaluations/`：如何证明 Agent 行为。

### 演示顺序

1. 连接 Lichess；
2. 自然语言创建电脑棋；
3. 走一步合法棋，再演示非法/陈旧请求；
4. 查询并复盘一盘完成棋；
5. 展示 progress、评估、关键时刻和最佳路线；
6. 创建谜题、请求分级提示并完成；
7. 在真人对局中请求分析，展示执行层拒绝；
8. 展示测试和 0.6B 验收失败记录。

## 9. 面试前必须记住的数字

- 4 个应用入口：API、Web、CLI、Desktop；
- 7 个核心 packages、3 个 services、1 个 evaluations workspace；
- 14 个 Agent tools；
- RAG 默认 Top-K 4、chunk 1,600 字符；
- 对话历史保留最近 100 条；
- 每个 session 事件保留最近 1,000 条；
- AuditRecord 保留最近 10,000 条；
- Stockfish depth 1～30、MultiPV 1～5；
- 当前 Stockfish 1 thread、128 MB Hash、1 worker；
- Review 默认 depth 18、MultiPV 2、最多 5 个关键时刻；
- 失误阈值 50/100/200 cp；
- Puzzle rating 400～3500、默认 1200、K=24；
- 最近谜题 50 条、复习间隔 1～30 天；
- OAuth state 10 分钟、单次使用；
- SSE heartbeat 15 秒；
- API Agent 默认每用户每分钟 30 次；
- 当前默认模型 `qwen3:4b`、context 8192、temperature 0.2；
- 0.6B smoke：LoRA r=8、alpha=16、1 epoch、max length 512；
- 当前测试：102 项中 97 通过、5 个外部集成 case 跳过。

## 10. 最后原则

面试中最有价值的不是罗列 LangChain、Ollama、Stockfish 等名词，而是讲清楚边界和证据：

> 模型负责模糊语言和决策，工具负责受控能力，确定性服务负责事实与安全，事件协议负责多端同步，评测负责证明模型升级没有破坏行为。对于尚未完成的 PostgreSQL/Redis、生产 tracing、Agent budget 和 4B LoRA，我会明确说明现状和演进方案，而不是把规划包装成结果。

