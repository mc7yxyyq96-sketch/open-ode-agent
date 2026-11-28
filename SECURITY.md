# 安全策略 / Security Policy

[中文](#中文) · [English](#english)

## 中文

### 报告漏洞

请不要在公开 issue 里报告安全问题。请使用 GitHub 仓库的 **Security → Report a vulnerability**（私密漏洞报告）提交，写明影响的版本、复现步骤和影响范围。我们会尽快确认，并在修复发布后致谢（除非你希望匿名）。

### 支持的版本

只有最新发布的版本会收到安全修复。

### 安全模型

Open Ode Agent 是运行在你电脑上的智能体，它能读写文件、执行命令。主要的保护措施：

- **权限与沙箱**：改文件、执行命令默认要你确认；可用规则统一放行或禁止。命令可以在操作系统沙箱（macOS Seatbelt、Linux bubblewrap）里运行，企业模式下默认关网。
- **本地服务**：只监听 127.0.0.1，每次启动生成随机 token；桌面窗口只能访问这个本地服务。
- **不主动联网**：没有遥测、统计、崩溃上报和自动更新。
- **出站白名单**（企业模式）：服务进程里的 HTTP 和 socket 连接只允许访问白名单、内网和已配置的模型地址。
- **脱敏**（企业模式）：请求发给模型之前，在本地把敏感值替换成占位符，对照表只在内存里。**这不是加密**，模型仍能看到其余内容。
- **本地加密**：会话、记忆、审计日志用 AES-256-GCM 加密；桌面端密钥和 API Key 由系统钥匙串保护。

### 已知限制

- 出站白名单只作用于 Open Ode Agent 自己的进程。Bash、stdio MCP 服务器、git 等子进程靠沙箱和审批控制；沙箱不可用的系统上，请配合主机防火墙或出口代理。
- 命令行在没有系统钥匙串时，数据密钥是权限 0600 的明文文件，挡不住以同一用户运行的其他程序。可以用 `ODE_DATA_KEY` 从密钥管理系统注入。
- 脱敏基于规则和词典，可能漏报。零数据出网只能用本地或内网模型。
- 你安装的 MCP 服务器、插件和钩子以你的权限运行，请只安装可信来源。

## English

### Reporting a vulnerability

Please do not report security issues in public issues. Use the repository's **Security → Report a vulnerability** (private vulnerability reporting) with the affected version, steps to reproduce and impact. We will confirm as soon as we can and credit you once a fix ships (unless you prefer to stay anonymous).

### Supported versions

Only the latest release receives security fixes.

### Security model

Open Ode Agent is an agent on your computer that reads and writes files and runs commands. Main protections:

- **Permissions and sandbox**: file edits and commands ask first by default; rules can allow or deny them. Commands can run in an OS sandbox (macOS Seatbelt, Linux bubblewrap), with network off by default in enterprise mode.
- **Local server**: listens on 127.0.0.1 only with a random token per start; the desktop window can reach nothing else.
- **No unsolicited network traffic**: no telemetry, analytics, crash upload or automatic updates.
- **Outbound allowlist** (enterprise mode): HTTP and socket connections from the server process may only reach allowlisted, intranet and configured model hosts.
- **Masking** (enterprise mode): sensitive values are replaced with placeholders locally before a model request; the mapping stays in memory. **This is not encryption**; the model still sees the rest of the text.
- **Encryption at rest**: chats, memory and audit lines are sealed with AES-256-GCM; on the desktop the data key and API keys are protected by the OS keychain.

### Known limitations

- The allowlist applies to Open Ode Agent's own process. Child processes (Bash, stdio MCP servers, git) are governed by the sandbox and approvals; where the sandbox is unavailable, add a host firewall or egress proxy.
- Without an OS keychain the CLI keeps the data key in a 0600 plain file, which does not stop other programs running as the same user. Inject `ODE_DATA_KEY` from a secret manager instead.
- Masking is rule- and dictionary-based and can miss values. Zero data egress requires a local or intranet model.
- MCP servers, plugins and hooks you install run with your permissions; install only trusted ones.
