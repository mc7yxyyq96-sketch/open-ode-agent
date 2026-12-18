<div align="center">

**English** | [简体中文](README.zh-CN.md) | [Русский](README.ru.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [العربية](README.ar.md)

<img src="docs/assets/logo.png" alt="Open Ode Agent logo" width="96" height="96">

# Open Ode Agent

**A privacy-first, local-first, open-source desktop AI coding agent, built for teams that need to keep their code in-house.**

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-desktop-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Privacy-first](https://img.shields.io/badge/Privacy-first-5eead4)](SECURITY.md)
[![Telemetry: none](https://img.shields.io/badge/Telemetry-none-lightgrey)](docs/enterprise.md)

<img src="docs/assets/banner.png" alt="Open Ode Agent: an open-source desktop AI coding agent that keeps your code on your computer" width="100%">

</div>

Open Ode Agent runs on your computer and nowhere else. It has **no telemetry or analytics, no crash upload, no automatic updates and no background network calls**. Your chats, memory, audit log and API keys are stored locally, and chats, memory and audit lines are **encrypted at rest by default**. It connects to the model endpoints, MCP servers and plugin sources you configure. General tasks can also read specific public HTTPS pages with your approval on each request. Opting into web research enables individually approved DuckDuckGo queries, search results and related same-site pages. Enterprise teams can switch on **intranet mode**: an outbound allowlist that refuses every destination you have not listed, and **masking** that swaps secrets, emails, phone numbers, IPs, internal domains and your own customer terms for placeholders before a request leaves the machine. Masking is not encryption, and a cloud model still reads everything that is not masked. For zero data egress, use a local or intranet model.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/assets/screenshot-chat-en.png" alt="Chat with a diff and an approval step"></td>
    <td width="50%"><img src="docs/assets/screenshot-security-en.png" alt="Security & privacy: intranet mode and outbound allowlist"></td>
  </tr>
  <tr>
    <td align="center"><sub>Every edit is shown as a diff and waits for your approval.</sub></td>
    <td align="center"><sub>Intranet mode and the outbound allowlist, switched on in the app.</sub></td>
  </tr>
</table>

<details>
<summary>Masking and local encryption settings</summary>

<img src="docs/assets/screenshot-masking-en.png" alt="Security & privacy: masking and encrypted local data" width="720">

</details>

## Highlights

- **Agent loop in a desktop app.** Chat, plans, sub-agents and context compaction, with file reads and edits, a terminal and tools.
- **You stay in control.** Edits and commands ask first; permission rules (`allow` / `ask` / `deny`) set the policy. Commands can run in an OS sandbox (macOS Seatbelt, Linux bubblewrap). Every change shows as a git diff and can be rewound.
- **Bring your own model.** Use your own key (OpenAI, Anthropic, Gemini, DeepSeek, Qwen, Kimi, GLM, MiniMax, OpenRouter), a local model (Ollama, LM Studio, vLLM or any OpenAI-compatible address), or an intranet gateway. Presets are only pre-filled addresses you can edit.
- **[Independent Fold previews and visual checks](docs/fold-visual.zh-CN.md).** Inspect running worktrees and committed revisions beside a candidate. Gate a merge on browser checks at desktop and phone sizes in addition to project tests.
- **[Paired Node services and multimodal review](docs/fold-runtime.zh-CN.md).** Give each Fold its own approved frontend and backend. Optionally send desktop and phone screenshots to a vision model and let the author revise and retest. Try the [dependency-free example](examples/fold-runtime).
- **[Vite, Next.js and FastAPI discovery](docs/fold-frameworks.zh-CN.md).** Select an app or a frontend and API pair. Review the source snapshot, then let each Fold build, run and check its own copy using installed dependencies. Try the [sheet metal quote example](examples/fold-frameworks).
- **[Live preview](docs/fold-live.zh-CN.md).** Run a local HTML project beside the conversation, select an element for a change request, compare revisions and replay clicks to check a visible result. Requires Chrome or Chromium.
- **Project baselines.** Pin a reviewed local aggregate to a project. When another general task names that file and uses the same metric, Fold compares groups and rechecks changes from the source. Inspect the differences or approve an Excel report and a PNG chart rendered by local Inkscape. [Try two weekly reports](docs/fold-work.zh-CN.md#跨对话核对两周返工记录).
- **General tasks.** Select a Fold to inspect its tool calls, calculations and handoffs while the team works. Follow-up checks can use fresh evidence across rounds. With approval, inspect a named section in isolated Chromium, aggregate a visible HTML table and export linked Excel charts. Word, PDF and editable PowerPoint are also supported. PDF and slides require LibreOffice. Review overlapping project lessons before replacing them and choose when they expire. [Try the delivery example](docs/fold-work.zh-CN.md).
- **Sustained execution.** Opt in for one general task. The team changes size between rounds and can run up to 16 assignments including verification. After a crash, eligible local work can resume once on startup within 24 hours of the original start. This can incur additional model charges. Separately approve printing the generated Excel workbook and its charts to PDF with LibreOffice Calc. [Try the production planning example](examples/fold-work/sheet-metal).
- **Work library** searches completed results in the same project, verifies exported files by SHA-256 and lets you reuse a specific result. Monitor, pause, resume or stop active turns across chats while the app is running. Interrupted work may offer a checkpoint after restart.
- **MCP, plugins, skills and hooks** for connecting internal tools and enforcing team conventions.
- **Local sessions.** Sessions are stored and searchable on your machine. Desktop API keys are kept in the OS keychain and cannot be read back from the UI.
- **A headless CLI**, `ode`, for scripts and for checking the active policy.

## Intranet mode and masking

Intranet mode is **off by default** for a personal install. When you turn it on (in the app, with `ODE_ENTERPRISE=1`, or through an administrator's managed policy file that users cannot override), these protections apply:

| Protection | What it does | Default |
| --- | --- | --- |
| Outbound allowlist | `fetch` and socket connections (http/https, TLS, WebSocket) of the agent server process are checked against host names, `*.` wildcards, IPs, CIDR ranges and `host:port` entries, including every redirect hop. Everything else is refused. | On when intranet mode is on |
| Masking | Before a request goes to a model, secrets, passwords, emails, phone numbers, IPs, internal domains and your custom dictionary are replaced with stable placeholders such as `<SECRET_1>`. Answers and tool-call arguments are restored before they are shown or run. The mapping stays in process memory only. | On when intranet mode is on |
| Encrypted local data | Chat content, memory, profile and audit lines are sealed with AES-256-GCM. The key is wrapped by the OS keychain on the desktop. | **On by default**, with or without intranet mode |
| Sandbox network | Commands run with the network off by default. Commands that send data out, such as `git push`, ask first. | On in intranet mode, where a sandbox is available |

Be clear about the limits:

- Masking replaces text with placeholders. **It is not encryption.** The model still sees everything else, such as your code logic and file layout, and pattern matching can miss things. Put customer names and project code names in the custom dictionary.
- The allowlist covers the agent's own process. Child processes (Bash, stdio MCP servers, git) are governed by the sandbox and the approval gate. Where no sandbox is available, add a host firewall or an egress proxy.
- Without an OS keychain (for example the CLI on a bare server), the data key is a `0600` file in the data folder. That protects copies and backups, not against another program running as the same user. Inject the key with `ODE_DATA_KEY` if you have a key-management system.
- The only way to send **zero** data off the network is a local or intranet model.

Details, policy file examples and the full list of defaults: [docs/enterprise.md](docs/enterprise.md).

## Quick start

There are no prebuilt installers yet, so you build from source. You need Node.js 24+ and pnpm 10.

```bash
git clone https://github.com/mc7yxyyq96-sketch/open-ode-agent.git
cd open-ode-agent
pnpm install
pnpm typecheck && pnpm lint && pnpm test   # optional: run the checks
pnpm desktop                               # build and start the desktop app
pnpm ode help                              # the command line
```

Then open **Connections** and add a model: paste a key, or point it at a local or intranet address. To build an installer yourself, use `pnpm dist:linux`, `pnpm dist:win` or `pnpm dist:mac` on the matching OS. Open Ode Agent has been developed and tested on Linux so far; macOS and Windows builds are less tested.

**No internet on the target machine?** See [docs/offline-install.md](docs/offline-install.md) for installing from source with an internal npm mirror or a pre-filled pnpm store.

## Extend it

Open Ode Agent is meant to be adapted to your own stack.

| Extension point | Where | Use |
| --- | --- | --- |
| Model providers | `packages/core/src/provider` | Add vendor presets or private protocols. Any OpenAI Chat / Responses or Anthropic Messages compatible endpoint can also be added under Connections without code. |
| MCP | `mcpServers` in `~/.ode/settings.json` or a project's `.ode/settings.json` | Connect internal tools and knowledge bases over stdio or HTTP. An example server is in `examples/mcp-inventory`. |
| Plugins | `~/.ode/plugins/`, `packages/core/src/plugins` | Ship skills, commands, hooks and MCP config together. Git sources are pinned to a commit and checked against a content digest. |
| Skills and hooks | `~/.ode/skills/`, `hooks` in settings | Team conventions, runbooks, and audit or blocking scripts around tool calls. |
| Enterprise policy | `packages/core/src/enterprise` | The allowlist, masking and encryption code. Replace `KeyWrapper` to use a corporate KMS. |

Repository layout: `packages/core` (agent core), `packages/server` (local HTTP server on 127.0.0.1 with a random token), `packages/client` (TypeScript client), `apps/desktop` (Electron app), `apps/cli` (the `ode` command).

## Documentation

- [docs/enterprise.md](docs/enterprise.md): intranet mode, masking, encrypted storage and extension points (Chinese and English)
- [docs/offline-install.md](docs/offline-install.md): installing from source without internet
- [docs/local-proxy.md](docs/local-proxy.md): the local masking model proxy and `/refine` (Chinese and English)
- [docs/self-improve.md](docs/self-improve.md): `/optimize` and harness evolution `/evolve` on your own evaluation tasks (Chinese and English)
- [SECURITY.md](SECURITY.md): security model, known limits and how to report a vulnerability

## Where it comes from

Open Ode Agent is a slimmed-down open-source edition derived from **Hi Agent 0.3.8**. It keeps the coding-agent core (chat and agent loop, file edits, terminal and tools, permissions and sandbox, bring-your-own-key and local models, MCP, sessions and git diff) and drops the rest. The security features above are new in this edition.

## License

[MIT](LICENSE) © Open Ode Agent contributors
