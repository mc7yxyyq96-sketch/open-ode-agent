# 企业部署与二次开发 / Enterprise deployment and extension

[中文](#中文) · [English](#english)

---

## 中文

### 1. 默认行为（个人安装）

| 项目 | 默认 |
| --- | --- |
| 遥测、统计、崩溃上报 | 没有。崩溃转储只写在本机（设置里打开后才写），从不上传 |
| 自动更新 | 没有更新源，也不检查更新 |
| 联网 | 只访问你配置的模型地址，以及你主动添加的 MCP 服务器、插件来源 |
| 桌面窗口 | 只能访问本机 127.0.0.1 上的智能体服务，其余请求（远程字体、图片、跟踪像素）一律取消 |
| 本地服务 | 只监听 127.0.0.1，每次启动生成随机 token |
| 本地数据加密 | 默认开启（见第 4 节） |
| 出站白名单、脱敏 | 默认关闭，企业模式下默认开启 |

代码里没有写死的外部服务地址。内置的模型厂商预设（OpenAI、Anthropic、DeepSeek 等）只是填好的默认地址，可以在“连接”里修改，或用 `OPENAI_BASE_URL`、`ANTHROPIC_BASE_URL`、`DEEPSEEK_BASE_URL` 覆盖；也可以完全不用预设，只添加内网的 OpenAI 兼容地址。

### 2. 开启企业内网模式

三种方式，后者优先：

1. 用户文件 `~/.ode/enterprise.json`（或 `$ODE_HOME/enterprise.json`），也可以在桌面端“安全与隐私”页面里修改；
2. 环境变量 `ODE_ENTERPRISE=1`；
3. 管理员下发的机器级策略文件（推荐），其中写了的字段会被锁定，用户无法修改：
   - Linux：`/etc/ode-agent/policy.json`
   - macOS：`/Library/Application Support/OdeAgent/policy.json`
   - Windows：`%ProgramData%\OdeAgent\policy.json`
   - 或用 `ODE_MANAGED_POLICY` 指定路径

项目目录里的文件不能修改这份策略，克隆下来的仓库没法替你打开网络。

示例 `policy.json`：

```json
{
  "enabled": true,
  "egress": {
    "mode": "allowlist",
    "allow": ["llm.corp.example", "*.corp.example", "10.0.0.0/8", "mcp.corp.example:8443"],
    "allowPrivateNetworks": true,
    "allowModelHosts": true
  },
  "redaction": {
    "enabled": true,
    "kinds": ["secret", "email", "phone", "ip", "host", "term"],
    "internalDomains": ["corp.example"],
    "terms": ["客户甲", "Project Falcon"],
    "skipForLocalModels": false
  },
  "storage": { "encrypt": true }
}
```

自定义词典也可以一行一个，写在策略文件旁边的 `redaction-terms.txt` 里。用 `ode policy` 或 `ode policy --json` 查看当前生效的策略和来源文件。

### 3. 出站白名单（代码已实现）

- `egress.mode: "allowlist"` 时，智能体服务进程内的 `fetch` 和底层 socket 连接（http/https、TLS、WebSocket）都会先检查目标地址，重定向的每一跳都会检查。
- 允许的条目：域名、`*.` 通配、IP、CIDR 网段、`host:port`。回环地址始终允许；`allowPrivateNetworks` 为 true 时内网地址（RFC 1918、ULA、链路本地）也允许；`allowModelHosts` 为 true 时自动放行已配置模型的地址。
- 不在白名单里的域名会先解析，只有全部解析结果都是回环或内网地址时才放行，防止用内网域名指向外网。
- 被拦截的请求会在“安全与隐私”页面里显示。
- **进程外的流量不在这一层**：Bash 命令、stdio 类型的 MCP 服务器、git 等子进程由操作系统沙箱控制。企业模式下沙箱默认关网，会把数据发往外部的命令（如带上传参数的 `curl`、`git push`）在执行前要你确认。沙箱在你的系统上不可用时，这一层就靠审批，请结合主机防火墙或出口代理一起使用。

### 4. 本地加密存储（代码已实现）

- 会话内容和标题、检查点、记忆、个人资料、权限审计日志使用 AES-256-GCM 加密，每个值单独随机 IV。
- 数据密钥 32 字节随机生成，来源依次是：环境变量 `ODE_DATA_KEY`；数据目录下的 `data.key`，桌面端用系统钥匙串（macOS Keychain、Windows DPAPI、Linux libsecret）包裹；命令行没有钥匙串时是权限为 0600 的明文密钥文件。明文密钥文件能保护备份、同步盘里的数据副本，但挡不住以同一用户身份运行的其他程序。
- 桌面端的模型 API Key 单独用系统钥匙串加密保存，界面只能设置或清除，不能读回。
- 开启加密前写入的旧数据仍可读，下次修改时会改成加密形式。

### 5. 脱敏（代码已实现，不是加密）

- 企业模式下默认开启。每次请求发给模型之前，在本地把密钥和 token、密码类字段、邮箱、手机号和座机、IPv4/IPv6、内部域名、自定义词典替换成稳定的占位符，如 `<SECRET_1>`、`<EMAIL_2>`、`<HOST_3>`。
- 对照表只保存在本机进程内存里，不写盘，不发出。
- 模型的回答和工具调用参数在显示或执行之前还原成原文，所以工具仍然操作真实的文件和地址。
- **模型仍然能看到除占位符以外的全部内容**，例如代码逻辑和文件结构。脱敏降低泄漏面，不能替代保密协议。想要零数据出网，只能使用本地或内网模型；这时可以把 `skipForLocalModels` 设为 true，省掉脱敏开销。
- 正则匹配会有漏报和误报，建议把客户名、项目代号等写进自定义词典。

### 6. 二次开发扩展点

| 扩展点 | 位置 | 用途 |
| --- | --- | --- |
| 模型提供方 | `packages/core/src/provider`（`presets.ts`、`connections.ts`） | 增加厂商预设或私有协议；任何 OpenAI Chat / Responses、Anthropic Messages 兼容的地址都可以直接在“连接”里添加 |
| MCP | `~/.ode/settings.json` 的 `mcpServers`，或项目里的 `.ode/settings.json` | 接入内部工具和知识库（stdio 或 HTTP） |
| 插件 | `~/.ode/plugins/`，见 `packages/core/src/plugins` | 打包分发技能、命令、钩子和 MCP 配置；git 来源会固定到具体 commit 并校验内容摘要 |
| 技能 | `~/.ode/skills/`、项目 `.ode/skills/` | 团队规范、操作手册 |
| 钩子 | settings 里的 `hooks` | 在工具调用前后执行内部审计或拦截脚本 |
| 权限规则 | settings 里的 `permissions.allow / ask / deny` | 统一的命令和路径策略 |
| 企业策略 | `packages/core/src/enterprise` | 出站白名单、脱敏、加密存储的实现，可以替换 `KeyWrapper` 接入企业 KMS |

示例 MCP 服务器见 `examples/mcp-inventory`。

### 7. 断网安装

见 [offline-install.md](offline-install.md)。

---

### 8. 本机脱敏代理与 /refine（策略开关）

- `{"proxy": {"allowed": false}}`：禁止本机脱敏模型代理（`ode proxy`）。代理默认关闭，只监听 127.0.0.1，需要随机令牌。
- `{"refine": {"autoSuggest": false}}`：锁定关闭「压缩后提醒复盘」。`/refine` 只在用户手动输入时运行，请求先脱敏并受出站允许列表约束。
- 详见 [local-proxy.md](local-proxy.md)。

### 9. /优化 与 /进化（策略开关）

- 两者默认打开，但每次运行都要用户先看预估并确认，结果要用户批准或采用才生效。
- `{"optimize": {"allowed": false}}`、`{"evolve": {"allowed": false}}`：锁定关闭 `ode optimize` / 工具链进化。
- `{"optimize": {"maxUsd": 1}, "evolve": {"maxUsd": 2}}`：每次运行的预算上限（美元），用户只能在上限以内调整。
- 评测对话的模型请求同样经过脱敏和出站允许列表；评测集和结果只加密保存，本地数据加密关闭时拒绝运行。
- 详见 [self-improve.md](self-improve.md)。

## English

### 1. Defaults (personal install)

| Item | Default |
| --- | --- |
| Telemetry, analytics, crash upload | None. Crash dumps are written locally only (when turned on in settings) and never uploaded |
| Automatic updates | No update feed and no update checks |
| Network | Only the model endpoints you configure, plus MCP servers and plugin sources you add yourself |
| Desktop window | May only reach the local agent server on 127.0.0.1; every other request (remote fonts, images, tracking pixels) is cancelled |
| Local server | Listens on 127.0.0.1 only, with a random token per start |
| Encryption at rest | On by default (see section 4) |
| Egress allowlist, masking | Off by default; on by default in enterprise mode |

No external service address is hard-coded. Built-in vendor presets (OpenAI, Anthropic, DeepSeek, …) are only pre-filled defaults: edit them under Connections, override them with `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `DEEPSEEK_BASE_URL`, or skip presets and add an intranet OpenAI-compatible endpoint.

### 2. Turning on enterprise (intranet) mode

Three sources, later wins:

1. the user file `~/.ode/enterprise.json` (or `$ODE_HOME/enterprise.json`), also editable on the desktop's Security & privacy page;
2. the environment variable `ODE_ENTERPRISE=1`;
3. a machine-wide managed policy (recommended). Every field it sets is locked for the user:
   - Linux: `/etc/ode-agent/policy.json`
   - macOS: `/Library/Application Support/OdeAgent/policy.json`
   - Windows: `%ProgramData%\OdeAgent\policy.json`
   - or the path in `ODE_MANAGED_POLICY`

A project folder can never change this policy, so a cloned repository cannot open the network.

See the Chinese section above for an example `policy.json`. A custom dictionary can also be kept one term per line in `redaction-terms.txt` next to the policy file. `ode policy` / `ode policy --json` prints the policy in effect and the files it came from.

### 3. Outbound allowlist (implemented)

- With `egress.mode: "allowlist"`, both `fetch` and raw socket connects (http/https, TLS, WebSocket) in the agent server process check the target first; each redirect hop is checked too.
- Entries: host names, `*.` wildcards, IPs, CIDR ranges, `host:port`. Loopback is always allowed; private ranges (RFC 1918, ULA, link-local) when `allowPrivateNetworks` is true; configured model hosts when `allowModelHosts` is true.
- A host name outside the list is resolved first and allowed only if every address is loopback or private, so an internal-looking name cannot point outside.
- Blocked requests are listed on the Security & privacy page.
- **Traffic outside the process is not covered by this layer.** Bash commands, stdio MCP servers and git run as child processes and are governed by the OS sandbox (network off by default in enterprise mode) and by the outbound-command approval gate (commands that send data out, such as `curl` with an upload or `git push`, ask first). Where the sandbox is unavailable on your OS, only the approval gate remains; combine Open Ode Agent with a host firewall or egress proxy.

### 4. Encryption at rest (implemented)

- Chat content and titles, checkpoints, memory, profile and permission audit lines are sealed with AES-256-GCM, with a random IV per value.
- The 32-byte data key comes from `ODE_DATA_KEY`, else `data.key` in the data folder, wrapped by the OS keychain on the desktop (macOS Keychain, Windows DPAPI, Linux libsecret), or a 0600 plain key file for the CLI. A plain key file protects copies of the data (backups, sync folders) but not against other programs running as the same user.
- Desktop model API keys are stored separately, encrypted by the OS keychain; the UI can set or clear a key but never read it back.
- Data written before encryption was on stays readable and is re-written sealed when it next changes.

### 5. Masking (implemented; this is not encryption)

- On by default in enterprise mode. Before each model request, secrets and tokens, password-like fields, emails, phone numbers, IPv4/IPv6 addresses, internal domains and the custom dictionary are replaced locally with stable placeholders such as `<SECRET_1>`, `<EMAIL_2>`, `<HOST_3>`.
- The mapping is kept only in the process's memory; it is never written to disk or sent.
- Model answers and tool-call arguments are restored before they are shown or executed, so tools act on the real files and addresses.
- **The model still sees everything except the placeholders**, such as code logic and file layout. Masking narrows exposure; it does not replace a data-processing agreement. Zero data egress requires a local or intranet model; then `skipForLocalModels: true` skips the masking work.
- Pattern matching can miss or over-match; put customer names and project code names in the dictionary.

### 6. Extension points

| Extension point | Where | Use |
| --- | --- | --- |
| Model providers | `packages/core/src/provider` (`presets.ts`, `connections.ts`) | add vendor presets or private protocols; any OpenAI Chat / Responses or Anthropic Messages compatible endpoint can be added under Connections without code |
| MCP | `mcpServers` in `~/.ode/settings.json` or a project's `.ode/settings.json` | internal tools and knowledge bases (stdio or HTTP) |
| Plugins | `~/.ode/plugins/`, see `packages/core/src/plugins` | ship skills, commands, hooks and MCP config; git sources are pinned to a commit and checked against a content digest |
| Skills | `~/.ode/skills/`, a project's `.ode/skills/` | team conventions and runbooks |
| Hooks | `hooks` in settings | run internal audit or blocking scripts around tool calls |
| Permission rules | `permissions.allow / ask / deny` in settings | shared command and path policy |
| Enterprise policy | `packages/core/src/enterprise` | allowlist, masking and encryption; replace `KeyWrapper` to use a corporate KMS |

An example MCP server lives in `examples/mcp-inventory`.

### 7. Offline installation

See [offline-install.md](offline-install.md).

### 8. Local masking proxy and /refine (policy switches)

- `{"proxy": {"allowed": false}}` forbids the local masking model proxy (`ode proxy`). It is off by default, listens on 127.0.0.1 only and needs a random token.
- `{"refine": {"autoSuggest": false}}` locks the "hint after compaction" off. `/refine` runs only when the user types it; its request is masked and goes through the outbound allowlist.
- See [local-proxy.md](local-proxy.md).

### 9. /optimize and /evolve (policy switches)

- Both are on by default, but every run needs the user to see the estimate and confirm, and results only take effect after the user approves or adopts them.
- `{"optimize": {"allowed": false}}` / `{"evolve": {"allowed": false}}` lock `ode optimize` / harness evolution off.
- `{"optimize": {"maxUsd": 1}, "evolve": {"maxUsd": 2}}` caps the budget per run (USD); users can only choose budgets below it.
- Model calls of evaluation chats are masked and checked against the outbound allowlist as usual; evaluation sets and results are stored encrypted only, and runs are refused with local data encryption off.
- See [self-improve.md](self-improve.md).
