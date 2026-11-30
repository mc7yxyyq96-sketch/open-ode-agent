# Changelog

## 0.3.0

### Added
- `ode optimize` / `/optimize` (Chinese UI: `/优化`): GEPA-style optimization of one skill or sub-agent role on your own evaluation tasks. Each task runs as a headless chat in a throwaway git worktree with the sandbox forced to network off, and its check command runs in the same sandbox. The cost estimate is shown before every run and the run needs your confirmation; the best text waits for your approval, gains within the noise floor are marked not recommended, and an applied result can be rolled back.
- Harness evolution / `/evolve` (`/进化`, experimental): small, hypothesis-labelled edits to an `ode-harness` plugin in a separate local git repository (`~/.ode/harness-evolve`, no remote, never pushed), evaluated offline and kept only when no task gets worse, the gain is above the noise floor and it is worth its cost. Generations are adopted by you as a new plugin version, with one-click switch back.
- Evaluation sets (`ode evalset`, Settings → Self-improvement): stored encrypted only; secrets and placeholders are refused.
- Budgets with defaults ($2 and 40 evaluation chats per optimize run, $5 and 3 rounds per evolution run); a run above its budget is refused.
- Enterprise policy: `optimize.allowed`, `evolve.allowed` and `maxUsd` caps. Masking and the outbound allowlist apply to every evaluation chat.
- Desktop: Self-improvement page (evaluation sets, estimate dialog, runs with diff, approve, reject and roll back, evolution status, history, generations, adopt and switch back) in English and Chinese.
- Docs: `docs/self-improve.md` (Chinese and English).

### Fixed
- Sandbox: commands in a git worktree (where `.git` is a file) no longer fail to start under bubblewrap.

### Changed
- Version 0.3.0.

## 0.2.0

### Added
- `/refine [focus]`: review the current chat and suggest up to 3 reusable lessons. The chat is masked on this computer first (always, also outside enterprise mode) and the model endpoint must pass the outbound allowlist. Suggestions only enter the existing candidate queue: they are used after they held in two different chats and the user approved them; every change can be rolled back, deleted lessons are not suggested again.
- Experience store: two new lesson kinds, sub-agent role notes and tool notes; prompt lessons are ranked by relevance to the chat (CJK bigrams).
- Optional hint after a compaction that `/refine` exists (off by default; a managed policy can lock it off with `refine.autoSuggest: false`).
- Local masking model proxy (`ode proxy`, Settings → Security & privacy): an OpenAI-compatible endpoint (optionally Anthropic `/v1/messages`) on 127.0.0.1 only, for local tools such as GEPA or OpenEvolve. Random per-start token, prompts masked before forwarding, outbound allowlist enforced, placeholders restored on demand, request contents never logged. Off by default; a managed policy can forbid it with `proxy.allowed: false`.
- Chinese UI: every `/` command and bundled skill has a Chinese name (`/复盘` = `/refine`, `/压缩` = `/compact`, …) and a Chinese description in the command menu. English names still work, and the menu filters by pinyin while an IME is composing. The English UI is unchanged.
- Docs: `docs/local-proxy.md` (Chinese and English).

### Changed
- Version 0.2.0.

## 0.1.0

- First open-source release of Open Ode Agent.
