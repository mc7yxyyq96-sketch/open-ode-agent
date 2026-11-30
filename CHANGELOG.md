# Changelog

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
