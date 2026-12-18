# 自我改进：/优化 与 /进化 / Self-improvement: /optimize and /evolve

[中文](#中文) · [English](#english)

## 中文

Open Ode Agent 0.3.0 新增两个功能，用 **你自己的评测任务** 改进代理：

- **`ode optimize`（`/优化`）**：GEPA 式优化，一次改进一个技能（`skill:<名称>`）或子智能体角色（`role:<名称>`）的说明文件。
- **工具链进化（`/进化`，实验性）**：RRSI / Harness² 式的离线进化，在一个独立的本地 git 仓库里小步修改技能和角色，逐步保留确实有用的修改。

两者 **默认打开**，但都不会自己运行：每次运行都要你先看费用预估、再点“开始”（命令行要回答 y 或加 `--yes`）；结果只有在你 **批准**（优化）或 **采用**（进化）之后才生效，并且都能一键撤销。

### 评测集

评测集是一组来自你自己工作的任务，每个任务有一段提示词，以及可选的检查命令。只有对话正常结束且检查命令退出码为 0 才得 1 分。未配置检查命令的任务会标记为未验证，得 0 分。对话异常结束时跳过检查，得 0 分。

```bash
ode evalset import tasks.json --name my-tasks   # [{"prompt": "...", "check": "pnpm test"}, ...]
ode evalset            # 列出
ode evalset show my-tasks
ode evalset rm my-tasks
```

桌面端：命令面板 →「自我改进…」→「评测集」，每行一个任务，可写成 `提示词 :: 检查命令`，也可以粘贴 JSON。

- 评测集 **只加密保存**（`~/.ode/evalsets/`，文件权限 0600）。本地数据加密关闭时会拒绝保存。
- 含有密钥、脱敏占位符或疑似泄露内容的任务会被拒绝。

### 每个任务怎么跑

- 在项目的 **临时 git 工作树** 里运行（基于 `HEAD`，所以未提交的修改不参与评测），结束后删除；你的项目目录不会被改动。
- 候选文件只写进临时工作树的 `.ode/`；工作树的设置强制沙箱为 `workspace-write` 且 **断网**；检查命令也在同一个断网沙箱里运行。需要可用的沙箱（Linux 上是 bubblewrap），否则拒绝运行。
- 对话以无人值守方式运行：审批一律拒绝，提问跳过，记忆和经验库关闭，结束后对话被删除，不会出现在侧边栏。
- 模型请求走 Open Ode Agent 自己的模型层，企业模式下的 **脱敏** 和 **出站允许列表** 照常生效。

### ode optimize（/优化）

```bash
ode optimize --target skill:code-review --evalset my-tasks --estimate   # 只看预估
ode optimize --target skill:code-review --evalset my-tasks              # 预估 → 确认 → 运行
ode optimize list | show <id> | approve <id> [--force] | reject <id> | rollback <id> | stop <id>
```

- 先在所有任务上给当前文本打分，然后每一步让模型阅读失败任务的反馈并写出新版本，在小批任务上试，赢了再跑全部任务，保留 Pareto 前沿。
- **噪声下限** = max(5%, 1/任务数)。提升不超过噪声下限的结果标为“不建议采用”，要用“仍然应用”（`--force`）才能写入。
- 批准后写入用户层（内置技能会在 `~/.ode/skills/` 生成一份你的副本），原文本保留，可以 **回滚**；如果之后你手动改过这个文件，回滚会拒绝，以免覆盖你的修改。
- 运行记录加密保存在 `~/.ode/optimize/runs/`。

### 工具链进化（/进化，实验性）

```bash
ode evolve run --evalset my-tasks [--rounds 2] [--budget 5] [--estimate]
ode evolve            # 状态
ode evolve history    # 每次尝试：假设、ΔS、ΔC、结论
ode evolve diff <commit>
ode evolve adopt [commit] | revert | reset <commit> | stop
```

- 工作目录是 `~/.ode/harness-evolve/`：一个独立的本地 git 仓库（分支 `evolve/main`），内容是一个名为 `ode-harness` 的插件（技能和角色）。它 **没有远程**，有远程时拒绝运行，永远不会推送；不会改动安装目录，也不会改动正在运行的程序。
- 每个候选在单独的 worktree 里起草，**每次修改都很小**（最多 80 行、12000 字符，只能改 `skills/*/SKILL.md` 和 `agents/*.md`），而且必须写明 **假设**（记在提交信息和加密的历史里）。
- 接受规则：没有任务变差；得分提升 ΔS 超过噪声下限 max(5%, 2 × 标准误)；并且值得它的开销（ΔS ≥ 0.1 × 开销增幅 ΔC）。疑似“钻测试空子”（照抄任务、引用检查命令、写入占位符或密钥）的修改直接拒绝。
- **不会自动生效。** 进化出的版本要你点“采用”（或 `ode evolve adopt`），它会作为 `ode-harness` 插件的一个新版本安装；“切换回去”（`ode evolve revert`）恢复到之前的版本或卸载插件。

### 费用与预算

| 设置 | 默认 | 说明 |
|---|---|---|
| 优化：每次运行预算 | $2 | 达到即停止 |
| 优化：每次运行评测对话数 | 40 | 主要开销 |
| 进化：每次运行预算 | $5 | 达到即停止 |
| 进化：每次运行轮数 | 3 | 每轮 2 个候选，每个候选跑 2 遍 |

预估超出预算时拒绝运行。模型价格未知时只由调用次数上限限制。命令行用 `--budget`、`--max-calls`、`--rounds` 覆盖单次运行。

### 关闭与企业策略

- 个人：设置页里的开关，或 `~/.ode/settings.json` 里的 `{"optimize": {"enabled": false}}`、`{"evolve": {"enabled": false}}`。
- 企业：托管策略里写 `{"optimize": {"allowed": false}}`、`{"evolve": {"allowed": false}}` 锁定关闭；`maxUsd` 设定预算上限，例如 `{"optimize": {"maxUsd": 1}}`。详见 [enterprise.md](enterprise.md)。

## English

Open Ode Agent 0.3.0 adds two ways to improve the agent on **your own evaluation tasks**:

- **`ode optimize` (`/optimize`)**: GEPA-style optimization of one skill (`skill:<name>`) or sub-agent role (`role:<name>`) file at a time.
- **Harness evolution (`/evolve`, experimental)**: RRSI / Harness²-style offline evolution of skills and roles in a separate local git repository, keeping only edits that help.

Both are **on by default**, and neither runs by itself: every run shows a cost estimate first and needs you to click Start (on the command line answer y, or pass `--yes`). Results only take effect after you **approve** them (optimize) or **adopt** them (evolve), and both can be undone with one click.

### Evaluation sets

An evaluation set is a list of tasks from your own work: a prompt and an optional check command. A task earns one point only when the chat ends normally and the check exits with code 0. Tasks without a check are unverified and earn zero points. Abnormal chat termination skips the check and earns zero points.

```bash
ode evalset import tasks.json --name my-tasks   # [{"prompt": "...", "check": "pnpm test"}, ...]
ode evalset
ode evalset show my-tasks
ode evalset rm my-tasks
```

Desktop: command palette → "Self-improvement…" → "Evaluation sets": one task per line, optionally `prompt :: check command`, or paste JSON.

- Sets are **stored encrypted only** (`~/.ode/evalsets/`, mode 0600); with local data encryption off, saving is refused.
- Tasks containing secrets, masking placeholders or leaked-looking values are refused.

### How each task runs

- In a **throwaway git worktree** of the project (from `HEAD`, so uncommitted changes are not part of the evaluation), removed afterwards. Your project folder is not changed.
- Candidate files are written only to the worktree's `.ode/`. The worktree's settings force the sandbox to `workspace-write` with the **network off**, and the check command runs in the same sandbox. A working sandbox (bubblewrap on Linux) is required.
- The chat is headless: approvals are refused, questions skipped, memory and lessons are off, and the chat is deleted afterwards.
- Model calls go through Open Ode Agent's own model layer, so enterprise **masking** and the **outbound allowlist** apply.

### ode optimize (/optimize)

```bash
ode optimize --target skill:code-review --evalset my-tasks --estimate
ode optimize --target skill:code-review --evalset my-tasks
ode optimize list | show <id> | approve <id> [--force] | reject <id> | rollback <id> | stop <id>
```

- The current text is scored on every task. Each step asks the model to read the feedback of failed tasks and write a new version, tries it on a minibatch, and runs the winners on all tasks (a Pareto front is kept).
- **Noise floor** = max(5%, 1/number of tasks). A gain within the noise floor is "not recommended" and needs "Apply anyway" (`--force`).
- Approving writes to your user layer (a bundled skill gets a user copy in `~/.ode/skills/`); the old text is kept for **roll back**. If you edited the file afterwards, roll back refuses so your edit is not lost.
- Run records are stored encrypted in `~/.ode/optimize/runs/`.

### Harness evolution (/evolve, experimental)

```bash
ode evolve run --evalset my-tasks [--rounds 2] [--budget 5] [--estimate]
ode evolve
ode evolve history
ode evolve diff <commit>
ode evolve adopt [commit] | revert | reset <commit> | stop
```

- It works in `~/.ode/harness-evolve/`, a separate local git repository (branch `evolve/main`) holding a plugin called `ode-harness`. It has **no remote** (a remote makes it refuse to run) and is never pushed. The install folder and the running program are never touched.
- Each candidate is drafted in its own worktree. **Edits are small** (at most 80 lines and 12,000 characters, only `skills/*/SKILL.md` and `agents/*.md`) and must state a **hypothesis** (kept in the commit message and the encrypted history).
- Acceptance: no task gets worse; the score gain ΔS is above the noise floor max(5%, 2 × standard error); and it is worth its cost (ΔS ≥ 0.1 × the relative cost increase ΔC). Edits that look like gaming the tests (copying tasks, quoting check commands, placeholders or secrets) are rejected.
- **Nothing takes effect automatically.** Click "Adopt" (or `ode evolve adopt`) to install a generation as a new version of the `ode-harness` plugin; "Switch back" (`ode evolve revert`) restores the previous version or removes the plugin.

### Cost and budgets

| Setting | Default | Notes |
|---|---|---|
| Optimize: budget per run | $2 | stops when reached |
| Optimize: evaluation chats per run | 40 | the main cost |
| Evolve: budget per run | $5 | stops when reached |
| Evolve: rounds per run | 3 | 2 candidates per round, each run twice |

A run whose estimate is above the budget is refused. When a model's price is unknown, only the call caps limit the run. `--budget`, `--max-calls` and `--rounds` override one run on the command line.

### Switching off and enterprise policy

- Personal: the switches on the page, or `{"optimize": {"enabled": false}}` / `{"evolve": {"enabled": false}}` in `~/.ode/settings.json`.
- Enterprise: `{"optimize": {"allowed": false}}` / `{"evolve": {"allowed": false}}` in the managed policy locks them off; `maxUsd` caps the budget, e.g. `{"optimize": {"maxUsd": 1}}`. See [enterprise.md](enterprise.md).
