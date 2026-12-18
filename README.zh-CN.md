<div align="center">

[English](README.md) | **简体中文** | [Русский](README.ru.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [العربية](README.ar.md)

<img src="docs/assets/logo.png" alt="Open Ode Agent 标志" width="96" height="96">

# Open Ode Agent

**隐私优先、本地优先的开源桌面 AI 编程智能体，为需要把代码留在内部的团队而做。**

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-desktop-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Privacy-first](https://img.shields.io/badge/Privacy-first-5eead4)](SECURITY.md)
[![Telemetry: none](https://img.shields.io/badge/Telemetry-none-lightgrey)](docs/enterprise.md)

<img src="docs/assets/banner.png" alt="Open Ode Agent：开源桌面 AI 编程智能体，代码只留在你的电脑" width="100%">

</div>

Open Ode Agent 只在你的电脑上运行。它**没有遥测和统计，没有崩溃上报，不会自动更新，也不会在后台偷偷联网**。会话、记忆、审计日志和 API Key 都存在本机，其中会话、记忆和审计记录**默认加密存储**。除你配置的模型地址、MCP 服务器和插件来源外，「综合任务」也能在逐次批准后读取指定的公开 HTTPS 页面。显式开启「自主检索」后，还可向 DuckDuckGo 提交经你确认的关键词，读取命中页面和相关的同站链接。企业团队可以开启**内网模式**：出站白名单会拦截所有没写进名单的地址；**脱敏**会在请求离开本机之前，把密钥、邮箱、手机号、IP、内部域名和你自定义的客户名等词替换成占位符。脱敏不是加密，没被替换的内容云端模型仍然看得到。想做到零数据出网，请使用本地或内网模型。

## 界面截图

<table>
  <tr>
    <td width="50%"><img src="docs/assets/screenshot-chat-zh.png" alt="对话、diff 与审批"></td>
    <td width="50%"><img src="docs/assets/screenshot-security-zh.png" alt="安全与隐私：内网模式和出站白名单"></td>
  </tr>
  <tr>
    <td align="center"><sub>每处修改都以 diff 展示，等你批准后才会写入。</sub></td>
    <td align="center"><sub>在应用里开启内网模式和出站白名单。</sub></td>
  </tr>
</table>

<details>
<summary>脱敏与本地加密设置</summary>

<img src="docs/assets/screenshot-masking-zh.png" alt="安全与隐私：脱敏和本地数据加密" width="720">

</details>

## 功能亮点

- **桌面端里的完整智能体流程。** 对话、计划、子智能体和上下文压缩，能读写文件、使用终端和各种工具。
- **[折页独立预览与自动视觉验收](docs/fold-visual.zh-CN.md)。** 开发折页分别运行页面并核对布局。合并前并排查看工作区、各位作者和候选版本，重放指定点击，核对桌面与手机显示结果。
- **[启动前后端与模型看图](docs/fold-runtime.zh-CN.md)。** 每个折页可按授权启动自己的 Node 服务，将桌面和手机截图发给选定模型，按发现的问题修改代码并复测。[试用项目](examples/fold-runtime) 无需安装依赖。
- **[自动识别 Vite、Next.js 与 FastAPI](docs/fold-frameworks.zh-CN.md)。** 在画布选择单个项目或前后端组合，确认文件后自动构建、启动并验收。可用[钣金报价示例](examples/fold-frameworks)对照两套前端的同一笔报价。
- **[实时画布](docs/fold-live.zh-CN.md)。** 在对话旁运行本地页面，点选控件提出修改。折页合并代码后，对照前后画面，重放点击并核对结果。需要 Chrome 或 Chromium。
- **速查、标准和会审。** 在「并行协作 → 综合任务」中选择本条消息的执行方式。速查适合只读本地资料。会审允许另一个成员质疑方案、要求重查原件和退回初稿，验收后再申请写入。可在成员详情查找依据，在对话内翻看成果。[试用场地比选](docs/fold-work.zh-CN.md) · [对标进度与已知差距](docs/yan-council.zh-CN.md)
- **综合任务。** 点开小折页，实时查看它调用了什么工具、算了哪些数据、把结果交给了谁。主智能体可根据新证据多轮补查。授权后，隔离的 Chromium 可按标题展开网页并核算表格，Excel 可包含随单元格更新的图表。也可导出 Word、PDF 和可编辑的 PowerPoint，后两种需要 LibreOffice。项目经验支持冲突对照和有效期。[试跑配电箱采购示例](docs/fold-work.zh-CN.md)。
- **项目基线。** 选定一份已经核验的分组结果后，在同一项目的新对话里汇总同一张表。小折页会显示增减、新增和缺席项。发现变化时自动回到原表复算，复核后可分别批准 Excel 和 Inkscape 对比图。[试跑两周返工核算](docs/fold-work.zh-CN.md#跨对话核对两周返工记录)。
- **持续执行。** 为一条综合任务单独开启。主智能体可以随核查需要增减人数，安排最多 16 项任务。在应用异常退出后，满足条件的本地只读任务可在下一次启动时自动恢复一次。恢复会再次调用配置的模型，可能产生费用。工作簿经单独确认后可用 LibreOffice Calc 生成带图表的 PDF。[试跑 120 台机箱排产](docs/fold-work.zh-CN.md#用持续执行核对机箱排产)。
- **成果工作台。** 在同一项目中搜索旧成果、核对文件指纹，选中一份继续工作。切换会话后可查看和控制正在执行的任务。应用退出会停止执行，部分中断任务可从检查点继续。
- **自主开发。** 主模型根据实际成果调整下一轮分工，后续成员可以接收多名作者的代码。遇到测试失败，可由不同作者接力返工。[查看入口、操作示例与限制](docs/fold-development.zh-CN.md)。
- **并行编程。** 每名智能体在独立工作树中执行任务。可以单独停止、重试和处理授权，再对照各次执行的差异。[查看重试与恢复说明](docs/split-retries.zh-CN.md)。
- **协作验收。** 选一个任务单独验收，或把多个分支组合起来测试。出现冲突或测试失败时，可让相关作者复核、由主智能体指定一人返工。验收通过后，由你确认合并。[查看操作说明和限制](docs/split-verification.zh-CN.md)。
- **主动权在你手里。** 改文件、执行命令前先征求你同意；用 `allow` / `ask` / `deny` 权限规则统一策略。命令可以在操作系统沙箱（macOS Seatbelt、Linux bubblewrap）里运行。每处改动都以 git diff 呈现，可以回退。
- **自带模型。** 用自己的 Key（OpenAI、Anthropic、Gemini、DeepSeek、通义千问、Kimi、智谱 GLM、MiniMax、OpenRouter），或本地模型（Ollama、LM Studio、vLLM 等任何 OpenAI 兼容地址），也可以接公司内网的模型网关。预设只是预先填好的地址，都能改。
- **MCP、插件、技能和钩子**，用来接入内部工具，落实团队规范。
- **会话保存在本地**，可以搜索。桌面端的 API Key 存放在系统钥匙串里，界面里只能设置或清除，读不回来。
- **命令行 `ode`**，可用于脚本，也能查看当前生效的策略。

## 内网模式与脱敏

个人安装时，内网模式**默认关闭**。通过应用设置、环境变量 `ODE_ENTERPRISE=1`，或管理员下发的、用户无法改动的机器级策略文件开启后，下面这些保护生效：

| 保护 | 作用 | 默认 |
| --- | --- | --- |
| 出站白名单 | 智能体服务进程的 `fetch` 和 socket 连接（http/https、TLS、WebSocket）会按域名、`*.` 通配、IP、CIDR 网段和 `host:port` 逐条检查，重定向的每一跳也检查，名单之外一律拒绝。 | 开启内网模式后默认开启 |
| 脱敏 | 请求发给模型前，把密钥、密码、邮箱、手机号、IP、内部域名和自定义词典替换成稳定的占位符，例如 `<SECRET_1>`。模型的回答和工具调用参数在显示或执行前还原成原文。对照表只保存在进程内存里。 | 开启内网模式后默认开启 |
| 本地数据加密 | 会话内容、记忆、个人资料和审计记录使用 AES-256-GCM 加密；桌面端的密钥由系统钥匙串保护。 | **默认开启**，与内网模式无关 |
| 沙箱网络 | 命令默认在断网的沙箱里运行；`git push` 这类会把数据发出去的命令，执行前要先确认。 | 内网模式下开启（需要系统支持沙箱） |

请务必了解这些边界：

- 脱敏只是把文字换成占位符，**不是加密**。代码逻辑、文件结构等其余内容模型仍然看得见，规则匹配也可能漏报。建议把客户名和项目代号写进自定义词典。
- 白名单只管智能体自己的进程。Bash、stdio 类 MCP 服务器、git 等子进程由沙箱和审批把关；系统上没有沙箱时，请配合主机防火墙或出口代理。
- 没有系统钥匙串时（例如服务器上的命令行），数据密钥是数据目录里权限为 `0600` 的文件，它能保护拷贝和备份，但挡不住以同一用户身份运行的其他程序。如果有密钥管理系统，可以用 `ODE_DATA_KEY` 注入密钥。
- 想做到**零**数据出网，只能使用本地或内网模型。

详细说明、策略文件示例和全部默认值见 [docs/enterprise.md](docs/enterprise.md)。

## 快速开始

目前还没有现成的安装包，需要从源码构建。需要 Node.js 24+ 和 pnpm 10。

```bash
git clone https://github.com/mc7yxyyq96-sketch/open-ode-agent.git
cd open-ode-agent
pnpm install
pnpm typecheck && pnpm lint && pnpm test   # 可选：跑一遍检查
pnpm desktop                               # 构建并启动桌面端
pnpm ode help                              # 命令行
```

启动后打开「连接」添加模型：粘贴 Key，或填本地、内网的地址。想自己打安装包，请在对应的系统上运行 `pnpm dist:linux`、`pnpm dist:win` 或 `pnpm dist:mac`。目前主要在 Linux 上开发和测试，macOS 和 Windows 的验证相对较少。

**目标机器不能上网？** 参见 [docs/offline-install.md](docs/offline-install.md)：可以用内网 npm 镜像，或在联网机器上预先准备好 pnpm store 再拷过去。

## 二次开发扩展点

Open Ode Agent 就是为了让你按自己的技术栈改造而设计的。

| 扩展点 | 位置 | 用途 |
| --- | --- | --- |
| 模型提供方 | `packages/core/src/provider` | 增加厂商预设或私有协议。任何兼容 OpenAI Chat / Responses 或 Anthropic Messages 的地址，也可以不写代码，直接在「连接」里添加。 |
| MCP | `~/.ode/settings.json` 或项目内 `.ode/settings.json` 的 `mcpServers` | 通过 stdio 或 HTTP 接入内部工具和知识库，示例服务器见 `examples/mcp-inventory`。 |
| 插件 | `~/.ode/plugins/`、`packages/core/src/plugins` | 把技能、命令、钩子和 MCP 配置打包在一起分发。git 来源会固定到具体 commit，并校验内容摘要。 |
| 技能与钩子 | `~/.ode/skills/`、settings 里的 `hooks` | 团队规范、操作手册，以及工具调用前后的审计或拦截脚本。 |
| 企业策略 | `packages/core/src/enterprise` | 出站白名单、脱敏和加密存储的实现；替换 `KeyWrapper` 即可接入企业 KMS。 |

仓库结构：`packages/core`（智能体核心）、`packages/server`（只监听 127.0.0.1、带随机 token 的本地 HTTP 服务）、`packages/client`（TypeScript 客户端）、`apps/desktop`（Electron 桌面端）、`apps/cli`（`ode` 命令）。

## 文档

- [docs/enterprise.md](docs/enterprise.md)：内网模式、脱敏、加密存储和扩展点（中英文）
- [docs/offline-install.md](docs/offline-install.md)：断网环境从源码安装
- [docs/local-proxy.md](docs/local-proxy.md)：本机脱敏模型代理与 `/复盘`（中英文）
- [docs/self-improve.md](docs/self-improve.md)：用你自己的评测任务做 `/优化` 和工具链 `/进化`（中英文）
- [SECURITY.md](SECURITY.md)：安全模型、已知限制和漏洞报告方式

## 项目来源

Open Ode Agent 是基于 **Hi Agent 0.3.8** 精简而来的开源版本。它保留了编程智能体的核心（对话和智能体主流程、改文件、终端和工具、权限和沙箱、自带 Key 与本地模型、MCP、会话和 git diff），去掉了其余部分。上面介绍的安全功能是这个版本新增的。

## 许可证

[MIT](LICENSE) © Open Ode Agent contributors
