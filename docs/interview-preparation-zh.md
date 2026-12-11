# Chess Agent 面试准备材料（LangChain 版）

> 本文依据当前仓库代码整理。项目已经接入 LangChain ReAct Runtime，可通过 `AGENT_FRAMEWORK=langchain` 启用；当前配置默认值仍是 `custom`，LangChain 路径目前只支持 Ollama。面试时应准确说明“已接入并可切换”，不要说成“所有模型路径都由 LangChain 驱动”。

## 一、可以直接提交给 HR 的回答

### 使用 AI 的程度

我在项目中深度使用 AI，但没有把系统正确性完全交给 AI。AI 主要负责自然语言理解、任务规划、工具选择和结果解释；棋局事实、规则、权限、安全策略和状态修改由确定性程序控制。

在产品运行时，我使用 Ollama 部署 Qwen3 本地模型，通过 LangChain 的 `createAgent`、`tool` 和 `ChatOllama` 搭建 ReAct Agent。Agent 能根据用户目标在 14 个类型化工具中选择操作，读取工具返回的 observation，再继续决策或生成最终回答。

在开发过程中，我使用 AI 编程助手辅助代码实现、测试生成、问题定位和文档整理，但架构设计、工具边界、安全规则、代码审查和验收由我负责。所有 AI 生成内容都需要经过 TypeScript 类型检查、单元测试、行为评测和真实环境验证。

开发辅助工具主要是 OpenAI Codex，用于仓库分析、样板代码生成、测试补全、重构建议、编译/测试失败定位以及文档整理。Codex 不直接决定产品需求、安全策略或上线标准，我需要审查每次修改并对最终代码负责。如果实际还使用过 ChatGPT、Claude 或 Cursor，应在提交给 HR 前按真实情况补充；没有使用过的工具不应列入。

### 能否独立搭建 Agent

可以。我能够独立完成 Agent 从需求分析到落地的完整流程，包括：

- 判断哪些需求适合交给 Agent，哪些必须使用确定性程序；
- 使用 LangChain 创建 Agent、模型适配器和结构化工具；
- 设计 System Prompt、Skills、RAG 和上下文组装；
- 实现会话状态、消息转换、工具 observation 和 UI action；
- 设置递归/步骤、token 和超时预算；
- 处理权限、幂等、并发冲突、失败恢复和审计；
- 接入 Ollama/Qwen、OpenAI、Lichess 和 Stockfish；
- 建立单元测试、契约测试、Agent 行为评测和 live harness。

### 基于什么背景

这个 Agent 建立在四类技术背景上：

1. TypeScript/Node.js 全栈工程：Fastify、React、SSE、Tauri、pnpm workspace。
2. LLM 应用工程：LangChain、ReAct、Function Calling、Tool Use、Prompt、Skill、RAG、Context Management 和 Evaluation。
3. 国际象棋领域：FEN、PGN、SAN、UCI、棋步合法性、Stockfish MultiPV 和 centipawn/mate 评分。
4. 平台与安全：Lichess OAuth PKCE、令牌加密、幂等、乐观并发、权限校验、速率限制和公平竞赛策略。

### Agent 解决了什么问题

传统棋类软件需要用户理解菜单、棋谱格式和引擎参数。Chess Agent 允许用户直接说“和电脑开一局执白棋”“走 e4”“复盘最近完成的一局”或“给我一道 1500 分的战术题”。Agent 负责理解目标、选择工具并协调 Lichess、棋规服务、Stockfish 和谜题服务。

项目同时解决了三个 Agent 工程问题：

- **幻觉**：实时棋局和分析必须来自工具，模型不能凭对话历史猜测。
- **误操作**：所有有副作用动作都经过 Schema、权限、行棋方、revision 和幂等校验。
- **越权**：真人进行中对局的分析和提示在工具执行层强制拒绝，Prompt 只作为第二层防护。

### 用什么工具搭建 Agent

Agent 主链路使用：

- LangChain 1.5.3：`createAgent` 创建 ReAct Agent，`tool` 包装领域工具；
- `@langchain/core` 1.2.2：`AIMessage`、`BaseMessage`、`ToolMessage` 消息抽象；
- `@langchain/ollama` 1.3.0：`ChatOllama` 对接本地 Qwen3；
- Ollama + Qwen3:4b：默认本地模型服务；
- 14 个 JSON Schema 类型化工具：棋局控制、复盘和谜题训练；
- 本地 BM25 风格 RAG：检索领域知识并注入 System Prompt；
- 自研 `AgentToolExecutor`：参数校验、授权、公平策略、审计和错误归一化；
- Stockfish、chess.js 和 Lichess：提供权威计算、规则和实时状态。

## 二、项目介绍

### 30 秒版本

Chess Agent 是一个本地优先的国际象棋智能体平台。我使用 LangChain 和 Ollama/Qwen3 搭建 ReAct Agent，让模型负责理解意图、规划和选择工具；Lichess、chess.js、Stockfish 和领域服务负责权威状态、规则与计算。项目有 14 个结构化工具，并在工具执行层实现权限、幂等、revision、公平策略和审计。它支持自然语言下棋、完成局复盘、战术训练，以及 Web、CLI 和桌面端交互。

### 1～2 分钟版本

Chess Agent 的目标是让用户通过自然语言完成下棋、复盘和训练。例如用户说“复盘我最近的一局”，LangChain Agent 会先选择 recent-games 工具，找到已完成棋局，再创建 Stockfish review job，根据工具 observation 组织回答，并通过 SSE 把分析进度和复盘结果推送到客户端。

LangChain 在这里承担模型编排：`createAgent` 构建 ReAct 循环，`ChatOllama` 连接本地 Qwen3，14 个领域工具通过 `tool` 注册，模型在 reasoning、action 和 observation 之间循环。项目同时保留自研 Runtime，通过环境变量切换，便于对比框架方案和控制底层行为。

我没有把安全交给 Prompt。所有 LangChain 工具最终都进入同一个 `AgentToolExecutor`，重新校验输入、用户身份、棋局参与者、当前行棋方和版本。真人对局中，即使模型被提示注入诱导调用分析工具，执行层也会返回 `FORBIDDEN`。

项目还包含本地 RAG、可插拔模型接口、异步 Stockfish worker、会话持久化、typed event protocol、行为评测和 LoRA 实验管线。当前共有 24 个测试文件、93 项测试；实测 88 项通过，5 项依赖真实 Ollama/Stockfish 的集成测试按环境跳过，TypeScript 检查通过。

### 简历描述

**Chess Agent｜TypeScript / LangChain / Ollama / Qwen3 / React / Fastify / Stockfish / Lichess**

- 基于 LangChain `createAgent`、`ChatOllama` 和 14 个结构化工具搭建 ReAct Agent，实现自然语言棋局控制、异步复盘与自适应谜题训练。
- 设计模型与确定性服务分层：LLM 负责意图理解和工具路由，Lichess、chess.js 与 Stockfish 负责实时状态、规则和计算，降低幻觉与错误执行风险。
- 实现统一 Tool Executor，在 LangChain 以下完成参数校验、权限控制、幂等、乐观并发、公平竞赛策略、审计与标准化错误恢复。
- 集成本地 BM25 风格 RAG、System Policy、工作流 Skills、SSE typed events 和会话持久化；支持 LangChain Runtime 与自研 Runtime 可配置切换。
- 建立单元、契约、行为及可选真实模型/引擎测试；当前 93 项测试中 88 项通过，5 项外部依赖测试按环境跳过。

## 三、LangChain Agent 的真实执行流程

1. API 接收用户消息并校验 bearer token、session ownership 和 rate limit。
2. 服务端加载最多 100 条会话历史以及当前 active game/puzzle 状态。
3. 本地 `KeywordRagRetriever` 根据问题检索 Top-K 语料。
4. Runtime 将 System Policy、3 个 Skills 和 RAG 片段组装成 `systemPrompt`。
5. `createLangChainTools` 把 14 个 `TOOL_DESCRIPTORS` 转换成 LangChain tools。
6. `createAgent` 使用 `ChatOllama`、tools 和 systemPrompt 创建 ReAct Agent。
7. `agent.invoke` 接收历史和本轮用户消息，模型输出回答或 Tool Call。
8. Tool Call 进入 `AgentToolExecutor`，完成输入、权限、状态和公平策略校验。
9. Lichess、Review、Puzzle 或 Stockfish 相关服务执行，并返回统一 `ToolResult`。
10. 结果序列化成 ToolMessage/observation，LangChain 再次交给模型决策。
11. Runtime 汇总 usage、trace、最终回答和推断出的 UI action。
12. API 保存历史，发布 board/review/puzzle/agent typed events，并通过 SSE 推送。

### LangChain 具体使用点

| LangChain 能力 | 项目中的实现 |
|---|---|
| Agent 创建 | `createAgent({ model, tools, systemPrompt })` |
| 模型接入 | `ChatOllama`，配置 model、baseUrl、temperature、numCtx、keepAlive |
| 工具注册 | `tool(handler, { name, description, schema })` |
| ReAct 循环 | `agent.invoke()` 自动完成模型—工具—observation 循环 |
| 消息模型 | `AIMessage`、`ToolMessage` 和 `BaseMessage` |
| Tool Call ID | 优先使用 LangChain config 中的 `toolCall.id`，缺失时生成 UUID |
| 循环限制 | 不设置 step limit；运行仅受整体超时、模型取消信号和工具安全策略约束 |
| 取消 | `AbortController` signal 传入 `agent.invoke` |
| Token 统计 | 汇总 `AIMessage.usage_metadata` |
| 可观测性 | Tool hooks 写 `tool.started/completed`，Runtime 写 run trace |

### 为什么保留自研 Runtime

- 可以对比框架编排与手写 tool loop 的行为、成本和可观测性；
- OpenAI Responses 路径目前仍由自研 Runtime 支持；
- 核心安全逻辑不绑定 LangChain，两个 Runtime 共用同一 Tool Executor；
- 如果未来更换 LangGraph 或其他框架，领域工具和服务不需要重写。

## 四、技术栈详细说明

### Agent 与 AI

| 技术 | 版本/形态 | 作用 |
|---|---|---|
| LangChain | 1.5.3 | ReAct Agent 创建、工具编排和循环执行 |
| @langchain/core | 1.2.2 | AI/Tool/Base 消息抽象 |
| @langchain/ollama | 1.3.0 | LangChain 到 Ollama 的模型适配 |
| Ollama | 本地服务 | 本地模型托管、离线推理、模型注册 |
| Qwen3 | qwen3:4b | 意图理解、工具选择、解释生成 |
| OpenAI SDK | 6.45.0 | 自研 Runtime 的可选 OpenAI Responses 后端 |
| OpenAI Codex | 开发辅助 | 代码分析、实现建议、测试补全、调试和文档整理 |
| RAG | 本地 BM25 风格 | 从 Markdown/TXT/JSONL 语料检索领域上下文 |
| Prompt Skills | 3 个 Markdown workflow | game control、game review、puzzle session 流程 |
| LoRA/PEFT | 实验管线 | 微调工具路由、棋类解释和拒答行为 |
| Transformers/PyTorch | Python 训练侧 | 数据 tokenization、训练、合并和导出 |

说明：`zod` 已作为 agent-runtime 依赖安装，但当前 LangChain tool wrapper 直接复用项目的 JSON Schema，不能把 Zod 描述成主链路的实际校验实现。

### 后端与领域服务

| 技术 | 作用 |
|---|---|
| Node.js 24 + TypeScript strict | 服务端运行时、类型安全和 ESM 模块 |
| Fastify 5 | REST API、鉴权、限流和 SSE endpoint |
| pnpm workspace | 管理 16 个 workspace 项目和内部依赖 |
| chess.js 1.4 | SAN/UCI/FEN 处理和合法棋步验证 |
| Stockfish + UCI | MultiPV、centipawn/mate 分析和最佳路线 |
| Lichess API | OAuth、历史棋局、挑战、下棋和实时 NDJSON stream |
| AES-256-GCM | 加密保存 Lichess access token |
| Optimistic Revision | 防止旧状态上的移动、认输和和棋操作 |
| Idempotency Key | 防止模型重试造成重复创建或重复副作用 |

### 客户端与通信

| 技术 | 作用 |
|---|---|
| React 19 | Chat、棋盘、复盘和谜题 UI |
| Vite 8 | Web 构建和开发服务 |
| SSE | 推送 Agent 消息、棋盘变化、分析进度和 UI action |
| Typed Event Protocol | 带 version、sequence、sessionId 的事件契约和重放 |
| CLI | 终端自然语言交互和 Unicode 棋盘 |
| Tauri 2 | 桌面应用外壳 |

### 测试与工程化

| 技术 | 作用 |
|---|---|
| Vitest 3 | 单元、契约、行为和集成测试 |
| Fake Model/Platform | 确定性验证 Agent 路由与失败恢复 |
| Agent Behavior Eval | 验证歧义、错误 observation、公平策略和工具行为 |
| Live Harness | 可选验证真实 Ollama、Stockfish、RAG 和 API |
| ESLint + tsc | 代码规范和严格类型检查 |
| Docker Compose + Nginx | 本地部署组合与反向代理 |

### 数据与状态

- 权威状态：棋局、FEN、时钟、结果由 Lichess/领域服务拥有。
- Session 状态：active game、active puzzle 和 mode 由服务端维护。
- Conversation：保留 user/assistant/tool 消息，当前每个 session 截取最近 100 条。
- Review/Puzzle：服务层持有异步 job、结果和训练进度。
- 本地纵向切片：文件与内存实现；PostgreSQL/Redis 是生产演进目标，尚不能宣称已落地。

## 五、14 个 Agent 工具

### 棋局控制

- `create_game`
- `get_game`
- `make_move`
- `resign_game`
- `offer_draw`
- `respond_draw`
- `cancel_challenge`
- `request_rematch`
- `list_recent_games`

### 复盘

- `review_game`
- `get_review`

### 谜题训练

- `create_puzzle`
- `submit_puzzle_move`
- `get_puzzle_hint`

每个工具都有 name、description、JSON Schema，并在 LangChain handler 之后再经过执行层二次校验。这样不会把模型提供商的结构化输出能力误当成安全边界。

## 六、重点面试题

### 为什么使用 LangChain？

LangChain 提供标准的 Agent、模型、消息和工具抽象，减少手写 ReAct 循环及供应商适配代码。我将 LangChain 限制在编排层，权限和业务规则仍由项目自己的 Tool Executor 控制，从而兼顾开发效率和可控性。

### LangChain 是否等于 Agent 的全部？

不是。LangChain 解决的是模型调用和工具循环。一个可用 Agent 还需要权威状态、工具设计、权限、幂等、超时、上下文、评测、可观测性和业务服务。框架不能替代这些工程工作。

### 如何降低幻觉？

实时事实必须通过工具读取；棋步由 chess.js 验证；分析由 Stockfish 计算；工具成功前不能声称完成。RAG 只补静态知识，不能成为棋局事实来源。

### 如何防 Prompt Injection？

System Prompt 声明公平策略，但真正的强制校验位于 `AgentToolExecutor`。真人对局进行中，review、puzzle 和 hint 工具会在模型以下返回 `FORBIDDEN`。

### 如何限制 Agent 失控？

LangChain 使用 recursion limit 和 AbortSignal；Runtime 设置 8 步目标、24,000 token 总预算以及超时；review 使用异步 job，避免模型持续轮询。需要诚实说明：当前 LangChain 路径是在 invoke 完成后汇总 token，因此 token 超额是事后检查，未来应接 callback 在运行中提前终止。

### 为什么不是 Multi-Agent？

三个业务域共享会话和权限边界，用单 Agent + Skills + Tools 已足够。拆成多个 Agent 会增加上下文同步、成本和不确定性。只有出现可独立并行、不同权限或不同模型专长的任务时才值得拆分。

### 为什么不用向量数据库？

当前语料小而且术语明确，本地 BM25 风格检索更稳定、离线、容易回归。Retriever 已抽象成接口，召回评测证明有必要后再替换为 embedding 或 hybrid search。

## 七、当前边界与后续计划

- LangChain 已接入但默认配置仍是 `custom`；面试演示需要设置 `AGENT_FRAMEWORK=langchain`。
- LangChain 当前仅支持 Ollama，OpenAI 仍走自研 Runtime。
- 当前使用 `createAgent`，没有使用 LangGraph 的显式 StateGraph、checkpoint 或 durable execution。
- Token 预算在 LangChain invoke 后检查，尚不是严格的运行中 token 截断。
- trace 接口存在，但 API 当前使用 `MemoryTraceSink`，生产级 tracing/dashboard 尚待接入。
- RAG 是 BM25 风格词法检索，不是 embedding/vector RAG。
- 本地状态仍包含内存和文件实现，PostgreSQL/Redis 是目标架构。
- LoRA smoke 管线已跑通，但小模型没有通过 Agent 验收，未用于默认服务。
- MCP 尚未接入。

后续优先级：

1. 将 LangChain 设为经过完整 live eval 后的默认 Runtime；
2. 使用 LangChain callbacks 接入持久 tracing、实时 token 和 latency 指标；
3. 增加 LangChain + Ollama 的稳定 live regression dataset；
4. 为长复盘任务增加持久队列和进程重启恢复；
5. 根据 RAG 召回评测决定是否升级 hybrid retrieval；
6. 工具 Schema 稳定并出现第二消费者后再增加 MCP adapter。

## 八、5 分钟演示顺序

1. 展示环境变量 `AGENT_FRAMEWORK=langchain` 与 `MODEL_PROVIDER=ollama`。
2. 输入“帮我开一局执白的电脑棋”，展示 LangChain 选择 `create_game`。
3. 输入“走 e4”，解释 Tool Call、revision 和 chess.js 校验。
4. 输入“复盘最近完成的一局”，解释多个工具与异步 Stockfish job。
5. 在真人进行中对局请求最佳着法，展示执行层 `FORBIDDEN`。
6. 展示 `langchain.ts`、`agent-tools` 和 behavior eval，分别对应编排、安全边界和可验证性。
