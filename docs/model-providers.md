# Model providers

The API supports three model provider modes:

- `ollama` — local Ollama chat API.
- `openai` — OpenAI Responses API.
- `openai-compatible` — third-party providers that expose an OpenAI-compatible
  Chat Completions API.

For most non-OpenAI cloud models, use `openai-compatible`.

## OpenAI-compatible providers

Set these values in `infrastructure/.env`:

```bash
MODEL_PROVIDER=openai-compatible
AGENT_FRAMEWORK=custom
MODEL_API_KEY=replace-with-provider-api-key
MODEL_BASE_URL=https://provider.example.com/v1
MODEL_NAME=provider-model-name
```

Examples:

```bash
# DeepSeek
MODEL_PROVIDER=openai-compatible
AGENT_FRAMEWORK=custom
MODEL_API_KEY=replace-with-deepseek-key
MODEL_BASE_URL=https://api.deepseek.com
MODEL_NAME=deepseek-chat
```

```bash
# Alibaba Cloud DashScope / Qwen OpenAI-compatible endpoint
MODEL_PROVIDER=openai-compatible
AGENT_FRAMEWORK=custom
MODEL_API_KEY=replace-with-dashscope-key
MODEL_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
MODEL_NAME=qwen-plus
```

```bash
# Moonshot / Kimi
MODEL_PROVIDER=openai-compatible
AGENT_FRAMEWORK=custom
MODEL_API_KEY=replace-with-moonshot-key
MODEL_BASE_URL=https://api.moonshot.cn/v1
MODEL_NAME=moonshot-v1-8k
```

```bash
# Agnes AI
MODEL_PROVIDER=openai-compatible
AGENT_FRAMEWORK=custom
MODEL_API_KEY=replace-with-agnes-key
MODEL_BASE_URL=https://api.agnes-ai.cn/v1
MODEL_NAME=agnes-2.5-flash
```

Then rebuild and start the API:

```bash
pnpm build
pnpm --filter @chess-agent/api start:local
```

`AGENT_FRAMEWORK=langchain` currently remains the local Ollama path. Use the
default `custom` framework for OpenAI-compatible cloud providers.
