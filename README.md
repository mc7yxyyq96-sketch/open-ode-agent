# Ode Agent

**隐私安全优先的开源桌面 AI 编程智能体。** Ode Agent 默认只在你的电脑上运行：没有遥测和统计，没有崩溃上报，不会自动更新，也不会在后台偷偷联网；会话、记忆、审计日志和 API Key 都存在本机，并且默认加密存储。企业可以开启内网模式：出站地址走白名单，只放行配置好的模型和内网地址，其余外网一律拦截；发给云端模型之前，还会在本地把密钥、邮箱、手机号、IP、内部域名和自定义词典替换成占位符（脱敏）。想做到零数据出网，请使用本地或内网模型。

**A privacy-first, open-source desktop AI coding agent.** Ode Agent runs on your computer: no telemetry or analytics, no crash upload, no automatic updates and no background network calls. Chats, memory, audit logs and API keys stay on the machine and are encrypted at rest by default. Enterprise (intranet) mode adds an outbound allowlist that only lets traffic reach the configured model endpoints and intranet addresses, and masks secrets, emails, phone numbers, IPs, internal domains and a custom dictionary with placeholders before anything is sent to a cloud model. Masking is not encryption: for zero data egress, use a local or intranet model.

Ode Agent 基于 Hi Agent 0.3.8 精简而来，只保留编程智能体的核心。
Ode Agent is a slimmed-down open-source edition derived from Hi Agent 0.3.8, keeping only the coding-agent core.

## 功能 / Features

- 对话与智能体主流程：计划、子智能体、上下文压缩 / chat and agent loop: plans, sub-agents, compaction
- 读写文件、终端与工具，git diff 与回退 / file edits, terminal and tools, git diff and rewind
- 权限规则与操作系统沙箱 / permission rules and an OS sandbox
- 自带 Key（OpenAI、Anthropic、DeepSeek、Gemini、Qwen、Kimi、GLM、OpenRouter 等）或本地模型（Ollama、vLLM、LM Studio 等任意 OpenAI 兼容地址）/ bring your own key, or any local / OpenAI-compatible endpoint
- MCP 服务器、插件、技能、钩子 / MCP servers, plugins, skills, hooks
- 本地会话存储与搜索 / local session storage and search
- 安全：内网模式、出站白名单、脱敏、本地加密存储、审计 / security: intranet mode, egress allowlist, masking, encryption at rest, audit log

## 快速开始 / Quick start

需要 Node.js 24+ 和 pnpm 10。/ Requires Node.js 24+ and pnpm 10.

```bash
pnpm install
pnpm typecheck && pnpm lint && pnpm test
pnpm desktop        # 构建并启动桌面端 / build and start the desktop app
pnpm ode help       # 命令行 / CLI
```

断网环境安装见 [docs/offline-install.md](docs/offline-install.md)。
Offline installation: see [docs/offline-install.md](docs/offline-install.md).

## 文档 / Docs

- [docs/enterprise.md](docs/enterprise.md)：企业内网模式、脱敏、加密存储、二次开发扩展点 / intranet mode, masking, encryption, extension points
- [docs/offline-install.md](docs/offline-install.md)：断网环境从源码安装 / installing from source without internet
- [SECURITY.md](SECURITY.md)：安全模型与漏洞报告 / security model and vulnerability reports

## 仓库结构 / Layout

| 目录 / Path | 内容 / Contents |
| --- | --- |
| `packages/core` | 智能体核心：模型、工具、权限、沙箱、会话、MCP、企业安全 / agent core |
| `packages/server` | 本地 HTTP 服务（只监听 127.0.0.1，带随机 token）/ local server (loopback only, random token) |
| `packages/client` | 服务端的 TypeScript 客户端 / TypeScript client |
| `apps/desktop` | Electron 桌面端 / Electron desktop app |
| `apps/cli` | 命令行 `ode` / CLI |

## 许可证 / License

MIT，见 [LICENSE](LICENSE)。/ MIT, see [LICENSE](LICENSE).
