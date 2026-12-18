# 验证综合任务的多模型协作

从安装好依赖的仓库根目录运行。下面的两个脚本都使用临时目录中的三张样例账单和一份币种说明。它们只授权本次临时目录的一次双格式导出，结束时删除临时目录。脚本不读取桌面端保存的连接。

## 单独验证会审

`node --import tsx packages/core/scripts/work-council-live.ts` 会生成一组虚构的巡展运输报价与验收要求，核对成员读过的证据、异议处理、交付与 Word 文件读回。它使用 `ODE_WORK_MODEL`、`ODE_WORK_BASE_URL` 和 `ODE_WORK_API_KEY`。缺少配置会跳过，实际使用时会调用指定的模型服务并可能计费。仅在自己的测试环境设置这些变量。不要把密钥写入仓库或日志。

要离线测试流程，可运行 `pnpm exec vitest run packages/core/test/work-council*.test.ts`。桌面试用见[场地比选](fold-work.zh-CN.md)。

## 先在本机验证协议

```sh
node --import tsx packages/core/scripts/work-replay.ts
pnpm exec vitest run packages/core/test/work-models.test.ts
```

第一条命令在本机回环地址启动四个临时 HTTP 服务，分别校验请求的模型名和认证头。响应为脚本生成的流式工具调用，标识为 `local-http-replay-no-inference`。任务调度、角色分配、子会话、文件读取、表格计算、授权和 Office 导出经过实际代码。模拟服务的用量专门用于对账，不能用来估算推理成本。

| 角色 | 模拟请求数 | 核验点 |
| --- | ---: | --- |
| main | 3 | 首轮安排、补查决定、最终交付 |
| analyst | 4 | 两个成员分别读币种说明并计算账单总额 |
| challenger | 2 | 接收两份上游结果，另外计算最大单笔金额 |
| verifier | 1 | 复核所有成员的结论后再交付 |

预期总额为 404.75 元，最大单笔为 225.25 元。脚本从生成的 Word 和 Excel 内部重新读取数值，并核对文件大小和 SHA-256。自动化用例还覆盖共用一个端点、不同服务使用同名模型、缺失用量、角色认证失败和不安全的连接配置。

## 用随机盘点任务检验模型分工

安装本机 Chromium 和 LibreOffice Impress，按下文配置主模型的三个环境变量。该检查使用单个已配置的服务，模型自行决定任务分工、计算方式、核验与交付。它会发送随机生成的样例和工具返回，可能计费。请在隔离环境中运行。

```sh
node --import tsx packages/core/scripts/work-field-live.ts
```

检查程序创建临时工作区，写入一份限额说明、带折叠条款的本地 HTML 和一份随机的出入库 CSV。它仅为指定的本地页面检查、Excel 和 PPTX 导出自动批准。模型须排除撤销单、按工区合计、指出唯一超限工区及超出数量，完成复核并生成两份报告。程序核对文件摘要并从实际数据表读回每一组工区和数量。它不把用户文件放入测试工作区。

每次最多发出 30 个模型请求。全程默认限时 300 秒，未配置时输出 `skipped`。临时工作区会自动清理。该命令不能验证公网网页是否兼容，也不测试下文的分角色端点路由。

带上 `--canvas` 可把限额改为网页表格，并同时验证 Excel 图表。

```sh
node --import tsx packages/core/scripts/work-field-live.ts --canvas
```

样例要求展开「本期额度」，按工区汇总生效的额度，再与过账净领用对照。上期数据、失效额度和已撤销的退料是干扰项。除原有的数值检查外，脚本还要求 Excel 中的两组汇总各有引用数据的图表。此模式使用上面同样的单个服务、临时目录和请求上限，可能发生费用。

## 用读书节任务验证长任务

在安装好 LibreOffice Calc 和 Poppler 的机器上，按下文设置单个模型连接。在仓库根目录执行以下命令。

```sh
node --import tsx packages/core/scripts/work-endurance-live.ts
```

检查程序写入随机生成的三个场馆报名、库存、在途、调拨规则、印价、配送费和预算。模型需根据中间结果选出缺少手册的场馆，逐步选择正确的价目与预算，独立复核后生成 Excel，再用本机 Calc 打印 PDF。程序核对实际使用的来源、分组汇总和 PDF 中的图表值。只有符合本次隔离样例的工作簿和打印请求会被验证程序自动批准。

这个命令会把合成样例发送给配置的服务，可能产生费用。最多 60 次模型请求，总时限 480 秒。没有设置时返回 `skipped`。测试通过代表本次样例满足跨轮查证和文件读回要求。日常使用时，证据充分的任务可以提早结束。

## 用两次售票汇总验证跨会话比对

可选脚本需要本机 Inkscape 和下方主模型的三项环境变量。它会把随机生成的虚构数据交给所配置的模型，可能产生费用。最多发起 35 个请求，默认总时限 8 分钟。

```sh
node --import tsx packages/core/scripts/work-insight-live.ts
```

脚本用隔离临时目录和加密会话库完成两次真实的综合任务。第一轮按舞台统计票数，测试代码模拟用户同意，将核验后的结果设为基线。然后关闭数据库，替换账本，重开数据库并在同一项目创建新会话。第二轮包含新增和缺席舞台，还包括增加、减少、持平各一组。测试程序自行核算，检查复算任务的原表指纹、复核依赖、摘要和文件回执，只同意在测试目录生成一次指定名称的 PNG。结束前移除基线并检查重开后无法取用。

缺少配置时返回 `skipped`，未发起模型调用。正式运行取决于所配模型的工具调用和回答质量。若出现 `failed`，可按结果中的 `stage` 分辨配置、分析、核验与文件输出等问题。

## 再验证实际模型

真实调用会把样例数据和请求发往指定服务，可能产生费用。服务应支持 OpenAI Chat Completions、流式工具调用和 `stream_options.include_usage`。每个地址应是 HTTPS 基地址，包含服务实际要求的路径前缀，例如 `/v1`。只有回环地址允许 HTTP。脚本追加 `/chat/completions` 并拒绝重定向。

从环境或密钥管理器向运行进程注入以下变量。不要把密钥写进仓库、日志或共享脚本。

| 角色 | 模型名 | 端点 | 密钥 |
| --- | --- | --- | --- |
| 主模型 | ODE_WORK_MODEL | ODE_WORK_BASE_URL | ODE_WORK_API_KEY |
| 首轮调查 | ODE_WORK_ANALYST_MODEL | ODE_WORK_ANALYST_BASE_URL | ODE_WORK_ANALYST_API_KEY |
| 补查 | ODE_WORK_CHALLENGER_MODEL | ODE_WORK_CHALLENGER_BASE_URL | ODE_WORK_CHALLENGER_API_KEY |
| 复核 | ODE_WORK_VERIFIER_MODEL | ODE_WORK_VERIFIER_BASE_URL | ODE_WORK_VERIFIER_API_KEY |

主模型需要三项设置。子角色留空时沿用主模型。使用同一服务的其他模型，只设置该角色的模型名即可。为某个角色选择独立端点或密钥时，应同时提供该角色的三项设置，防止把主模型密钥发往另一地址。

```sh
node --import tsx packages/core/scripts/work-live.ts
```

仅配置主模型时，按原来的单模型流程检查总额和两种文件。设置任一独立角色后，任务增加最大单笔金额的补查，要求补查成员接收两份首轮结果，并校验四个角色的模型路由。全程最多 24 次模型请求，任务超时为 240 秒。

- 未配置主模型时，显示 `SKIP`，表示真实调用未发生。
- 成功时，`endpoints` 和 `modelNames` 分别为所配置的不同基地址和模型名称数。路由验证覆盖客户端请求，无法证明上游供应商内部使用了哪些权重。
- `usage` 按角色列出请求、用量事件和令牌。若 `missingUsage` 大于零，说明部分请求没有可用的令牌计数，总量可能不完整。
- 失败时，只打印阶段、请求数与最近一次 HTTP 状态。检查角色配置、流式工具调用支持、模型是否完成补查，以及响应是否包含准确的金额和未税说明。
