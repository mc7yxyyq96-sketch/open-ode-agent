# 本机脱敏模型代理与 /refine / Local masking model proxy and /refine

[中文](#中文) · [English](#english)

## 中文

### 1. 本机脱敏模型代理（`ode proxy`）

给本机上的外部工具（例如用 Python 写的 GEPA、OpenEvolve）提供一个 **OpenAI 兼容** 的 HTTP 接口（可选 Anthropic 兼容）。这些工具自己发出的模型请求不经过 Open Ode Agent，既不会脱敏，也不受进程内出站允许列表约束；让它们改连这个代理，就能和 Open Ode Agent 自己的模型调用走同一套保护。

- **默认关闭。** 在「设置 → 安全与隐私 → 本机脱敏模型代理」打开，或在终端运行 `ode proxy on`。
- **只监听 `127.0.0.1`**，不能改成其它地址；来自其它地址的连接、Host 头不是本机的请求（防 DNS 重绑定）一律拒绝。
- **随机本地令牌鉴权。** 每次启动都会生成新的 32 字节随机令牌，请求必须带 `Authorization: Bearer <令牌>` 或 `x-api-key: <令牌>`。令牌只保存在内存里，不写入磁盘。
- **先脱敏再转发。** 每个请求使用独立的占位符表，按企业策略里的内部域名和自定义词典，把密钥、邮箱、电话、IP、内部主机名等替换成 `<SECRET_1>` 这类占位符后，才发往你已配置的 provider。脱敏不是加密。
- **允许列表。** 转发前检查 provider 地址；不在出站允许列表里的会返回 403，请求不会发出。
- **按需还原。** 默认把回答里的占位符还原成原值（只在本机）；关掉「在回答中还原脱敏内容」或用 `ode proxy on --keep-placeholders`，回答就保留占位符。
- **不记录请求内容。** 代理不写日志，错误信息也不会回显请求内容。
- **企业策略可以禁止**：托管策略里写 `{"proxy": {"allowed": false}}`。

接口：

| 路径 | 说明 |
|---|---|
| `GET /v1/models` | 列出可用模型 |
| `POST /v1/chat/completions` | OpenAI Chat Completions，支持 `stream: true`；只支持文本，不支持 tools |
| `POST /v1/messages` | Anthropic Messages（需打开「同时提供 Anthropic Messages 接口」或 `--anthropic`） |

`model` 可以写 `provider/model`（例如 `deepseek/deepseek-chat`），不写则用你的默认模型。

用法：

```bash
ode proxy on            # 保存开关（端口默认 11435，可加 --port 12001）
ode proxy               # 前台运行，打印 OPENAI_BASE_URL 和 OPENAI_API_KEY，Ctrl+C 停止
ode proxy status        # 查看状态
ode proxy off           # 关闭
```

桌面端打开开关后，代理随应用启动，设置页会显示 Base URL 和令牌（可复制）。Python 示例：

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:11435/v1", api_key="<设置页或 ode proxy 显示的令牌>")
r = client.chat.completions.create(model="deepseek/deepseek-chat", messages=[{"role": "user", "content": "hello"}])
```

### 2. /refine 经验复盘

在对话里输入 `/refine [关注点]`，Open Ode Agent 会复盘当前对话，最多提出 3 条可复用的经验（规则、技能、子智能体角色说明、工具使用说明）。

中文界面下命令菜单显示中文命令名：`/refine` 也可以写成 `/复盘`，两种写法效果相同。其他命令和内置技能同样有中文名，例如 `/压缩`、`/新会话`、`/代码审查`。用拼音输入法组字时，菜单也会按拼音过滤（如 `/fupan`、`/fp`）。

- **只在你手动输入时运行。** 「压缩后提醒复盘」默认关闭，打开后也只是提醒，不会自动执行；托管策略可以用 `{"refine": {"autoSuggest": false}}` 锁定关闭。
- **先脱敏。** 对话内容始终在本机脱敏后才发给模型（即使没开企业模式）；模型地址必须通过出站允许列表。
- **建议只进候选队列。** 每条建议算作这次对话的一条证据：需要在 **两次不同的对话** 中成功，并由 **你批准** 才会生效。批准、编辑、停用、删除都能回滚；删除过的经验不会再被提出。
- 含有占位符（引用了被脱敏内容）、疑似密钥或格式不对的建议会被丢弃，不会保存。
- 经验库新增「子智能体角色」和「工具说明」两类；注入系统提示词时按与当前对话的相关度排序（中文按二元组切分）。

## English

### 1. Local masking model proxy (`ode proxy`)

An **OpenAI-compatible** HTTP endpoint (optionally Anthropic-compatible) for external tools on this computer, e.g. GEPA or OpenEvolve written in Python. Their own model calls bypass Open Ode Agent: no masking and no in-process outbound allowlist. Pointing them at this proxy gives them the same protection as the agent's own calls.

- **Off by default.** Turn it on in Settings → Security & privacy → Local masking model proxy, or run `ode proxy on`.
- **Listens on `127.0.0.1` only**; this cannot be changed. Connections from other addresses and requests whose Host header is not loopback (DNS rebinding) are refused.
- **Random local token.** Each start makes a new 32-byte random token; every request needs `Authorization: Bearer <token>` or `x-api-key: <token>`. The token lives in memory only.
- **Masked before forwarding.** Each request gets its own placeholder table. Secrets, e-mail, phone numbers, IPs, internal hosts and your dictionary terms (from the enterprise policy) become placeholders such as `<SECRET_1>` before the request goes to your configured provider. Masking is not encryption.
- **Allowlist.** The provider address is checked first; one outside the outbound allowlist gets 403 and nothing is sent.
- **Restore on demand.** By default placeholders in answers are put back (on this computer only). Switch off "Put masked values back in answers" or use `ode proxy on --keep-placeholders` to keep them.
- **No request logging.** The proxy writes no logs and its errors never echo the request.
- **A managed policy can forbid it**: `{"proxy": {"allowed": false}}`.

Endpoints: `GET /v1/models`; `POST /v1/chat/completions` (with `stream: true`; text only, no tools); `POST /v1/messages` (Anthropic Messages, when switched on or with `--anthropic`). `model` may be `provider/model`; without it your default model is used.

```bash
ode proxy on            # save the switch (default port 11435; --port 12001 to change)
ode proxy               # run in the foreground; prints OPENAI_BASE_URL and OPENAI_API_KEY; Ctrl+C stops it
ode proxy status
ode proxy off
```

In the desktop app the proxy starts with the app once switched on; the settings page shows the base URL and token (copy buttons).

### 2. /refine lesson review

Type `/refine [focus]` in a chat to review it. The model suggests at most 3 reusable lessons (rule, skill, sub-agent role note, tool note).

In the Chinese UI the command menu shows Chinese command names (`/复盘` for `/refine`, `/压缩` for `/compact`, and so on). The English names always keep working.

- **Runs only when you type it.** "Hint after compaction" is off by default and only reminds you; a managed policy can lock it off with `{"refine": {"autoSuggest": false}}`.
- **Masked first.** The chat is always masked on this computer before it is sent, also outside enterprise mode; the model endpoint must pass the outbound allowlist.
- **Candidates only.** Each suggestion counts as evidence from this chat; it is used only after it held in **two different chats** and **you approved it**. Approve, edit, retire and delete can all be undone; a deleted lesson is not suggested again.
- Suggestions that contain a placeholder (a masked value), look like a secret or are malformed are dropped, never stored.
- The experience store gains two kinds, sub-agent role notes and tool notes; lessons are put into the system prompt ranked by relevance to the chat (CJK text split into bigrams).
