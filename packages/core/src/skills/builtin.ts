/**
 * BL-382a/b: skills that ship with Ode Agent (original text, MIT with the rest of the repo). They are written to
 * `~/.ode/skills-builtin/<name>/SKILL.md` by `syncBuiltinSkills` (see library.ts) so the normal loader, the Skill
 * tool and Read all work on real files. Keep descriptions short: every one costs prompt tokens in every chat.
 */

export interface BuiltinSkill {
  name: string
  description: string
  body: string
  /** bump when the text changes, so a stale copy is rewritten */
  version: number
}

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  {
    name: 'code-review',
    description: 'Review a diff, branch or pull request: find bugs, risks and missing tests, then report by severity.',
    version: 1,
    body: `# Code review

1. Get the change: \`git diff <base>...HEAD\` (or the files the user names). Read the changed files in full, not just the hunks.
2. For every change ask: does it do what the description says? What input breaks it (empty, huge, null, concurrent, wrong type)? What did it stop doing?
3. Check the neighbours: callers of changed functions (CodeImpact / Grep), tests that cover them, config or docs that mention them.
4. Run the project's own checks (typecheck, tests, lint) when they exist and are quick; report their result, don't guess.
5. Report, most serious first. Each finding: file:line, what is wrong, why it matters, a concrete fix. Mark what you verified by running vs. what you only read.
6. Separate "must fix" from "nice to have". Do not rewrite style the project doesn't enforce. If nothing is wrong, say so and name what you checked.
`,
  },
  {
    name: 'debug-methodically',
    description: 'Find the cause of a bug before changing code: reproduce, narrow down, fix the cause, prove the fix.',
    version: 1,
    body: `# Debug methodically

1. **Reproduce.** Get one command or input that fails every time. If you cannot, say what you tried and ask for the missing detail.
2. **Read the evidence.** Full error, stack trace, logs. Note the first thing that goes wrong, not the last.
3. **Narrow.** Bisect: by commit (\`git bisect\`), by input, by code path (a print or a breakpoint at the midpoint). Change one thing at a time.
4. **State a cause** as a sentence that predicts something you can check ("X is null because Y runs before Z"). Check the prediction before editing.
5. **Fix the cause**, not the symptom. Keep the change small.
6. **Prove it.** Add a test that fails before the fix and passes after; run the original reproduction and the neighbouring tests.
7. Report: cause, fix, how you verified, anything similar you noticed but did not change.
`,
  },
  {
    name: 'create-skill',
    description: 'Write a new SKILL.md (name, description, steps) so a repeatable task becomes a reusable skill.',
    version: 1,
    body: `# Create a skill

A skill is a folder with a \`SKILL.md\`. The agent sees only name + description until a task matches, then loads the body.

1. Pick a short lowercase name with dashes (\`weekly-report\`). One skill = one job.
2. Write the **description** as "what it does + when to use it" in one or two sentences (max ~240 characters). This line decides whether the skill is ever used.
3. Write the body as numbered steps the agent can follow without asking: inputs to collect, commands or tools to use, the format of the result, how to check it.
4. Put long references or templates next to it as separate files and mention them by relative path; the agent reads them only when needed.
5. Save it: for yourself \`~/.ode/skills/<name>/SKILL.md\`, for one project \`<project>/.ode/skills/<name>/SKILL.md\` (or use Extensions → Skills → New skill).
6. Frontmatter:
\`\`\`
---
name: weekly-report
description: Build the weekly status report from the git log and the issue list. Use when asked for a weekly update.
---
\`\`\`
7. Try it once on a real task and tighten the steps that the agent got wrong. Never put passwords or API keys in a skill.
`,
  },
  {
    name: 'ui-critique',
    description: 'Review a UI (screenshot, URL or description): clarity, hierarchy, accessibility and concrete fixes.',
    version: 1,
    body: `# UI critique

1. Get the target: screenshot, URL (browser tools) or a written description of the screen and the user goal.
2. State the primary job of the screen in one line before commenting.
3. Review in this order:
   - **Goal fit** — can a new user complete the job without guessing?
   - **Hierarchy** — is the next action obvious? Is secondary noise competing?
   - **Copy** — labels, empty states, errors: concrete and in the product's language?
   - **Accessibility** — contrast, focus order, hit targets, alt text, keyboard path.
   - **Consistency** — spacing, type scale, components vs. the rest of the product.
4. Report: must-fix (blocks the goal), should-fix, nice-to-have. Each item: where, what's wrong, a specific fix.
5. Do not redesign the whole product. Prefer the smallest change that clears the issue. If you only saw a description, say what a screenshot would still need to confirm.
`,
  },
  {
    name: 'write-agents-md',
    description: "Write or update an AGENTS.md (or ASSISTANT.md) with the project's real commands, layout and do/don't rules.",
    version: 1,
    body: `# Write AGENTS.md

1. Inspect the repo: README, package manifests, Makefile, CI, existing AGENTS.md / CONTRIBUTING / .cursor rules. Prefer evidence over guesses.
2. Draft sections the agent actually needs:
   - **Overview** — one paragraph what this repo is.
   - **Setup** — install and how to run.
   - **Commands** — test / lint / typecheck / build / dev that really exist (copy from scripts; drop placeholders).
   - **Layout** — where source, tests, config and generated files live.
   - **Conventions** — naming, error handling, logging, PR expectations that the code already follows.
   - **Do / Don't** — short rules that prevent common mistakes in *this* repo.
3. Keep it under ~200 lines. Link to deeper docs instead of pasting them. No secrets, tokens or machine-local paths.
4. If an AGENTS.md already exists, propose a diff (what to add / remove / rewrite) and wait for approval before overwriting.
5. For assistant-only guidance use ASSISTANT.md instead; do not dump coding toolchain notes there.
`,
  },
  {
    name: 'git-commit',
    description: 'Draft a clear commit message from the staged or unstaged diff; split unrelated changes when needed.',
    version: 1,
    body: `# Git commit

1. Inspect \`git status\` and \`git diff --staged\`; if nothing is staged, look at \`git diff\` and say what would be committed.
2. Group the change into one intent. If the diff mixes unrelated intents, stop and propose a split (which files in which commit) instead of one muddy message.
3. Write a subject ≤ 72 characters in the repo's language/style (look at \`git log -8 --oneline\`). Imperative mood: "Add …", "Fix …", "Remove …".
4. Add a body only when the why is not obvious: motivation, side effects, follow-ups. No essay; no secret tokens.
5. Show the final message in a fenced block ready to paste. Do not run \`git commit\` unless the user asked you to commit.
`,
  },
  {
    name: 'write-tests',
    description: 'Add or extend tests for a change: find coverage gaps, write failing cases first, then make them pass.',
    version: 1,
    body: `# Write tests

1. Identify what changed (diff, named files or a behaviour the user described). Read the code under test and any existing tests next to it.
2. List the behaviours that matter: happy path, empty/null/edge inputs, error paths, and one regression for the bug if fixing one.
3. Match the project's test style (framework, file names, helpers). Prefer extending an existing file over a new one when it fits.
4. Write the smallest failing test first when fixing a bug; for new behaviour write the assertion that proves it.
5. Run the relevant test command; fix the code or the test until green. Do not weaken an assertion to make it pass.
6. Report: files touched, what is now covered, and any gaps you deliberately left (e.g. slow integration tests).
`,
  },
  {
    name: 'refactor-safely',
    description: 'Refactor without changing behaviour: keep tests green, take small steps, leave a short note of what moved.',
    version: 1,
    body: `# Refactor safely

1. Confirm the goal (clarity, duplication, structure) and the boundary: which files may change, which must not.
2. Ensure there is a safety net: run the existing tests for the area first. If coverage is thin, add a characterisation test before moving code.
3. Change one thing at a time (rename, extract function, move file). Prefer the project's own MoveFile / RenameSymbol tools when available.
4. Re-run tests after each step. If anything fails, undo that step before continuing.
5. Do not mix behaviour changes into a refactor. If you find a bug, note it and fix it in a separate change.
6. Summarise: what moved, what stayed the same, and the commands you ran to prove it.
`,
  },
  {
    name: 'fix-ci',
    description: 'Diagnose a CI or local check failure: reproduce, find the first real error, fix the cause, re-run the check.',
    version: 1,
    body: `# Fix CI

1. Get the failing job log or the local command that fails. Quote the first error that is not noise (not a later cascade).
2. Reproduce locally with the same command when possible. Note environment differences (Node version, OS, secrets) if you cannot.
3. Trace to the cause: missing dependency, flaky timing, wrong path, type error, snapshot drift. State the cause in one sentence before editing.
4. Fix the cause with the smallest change. Avoid skipping tests or weakening CI unless the user asks.
5. Re-run the same check. If only CI can run it, say what you verified locally and what still needs a push.
6. Report: root cause, fix, verification, and any flake you noticed but did not fully solve.
`,
  },
  {
    name: 'api-change',
    description: 'Design or apply a small API change: contract, callers, tests, and a short migration note.',
    version: 1,
    body: `# API change

1. State the contract change in one line (new field, renamed endpoint, stricter validation, removed option).
2. Find callers and dependents (Grep / CodeImpact / CodeCalls). List breaking vs additive effects.
3. Prefer additive changes (optional fields, new endpoints) when callers cannot update together. Version or feature-flag only when needed.
4. Update types, handlers, docs comments and tests in the same change. Keep error messages concrete.
5. Add or adjust tests for the new contract and one regression for the old behaviour you still support.
6. Deliver: summary of the contract, files touched, and a short migration note for callers.
`,
  },
  {
    name: 'release-notes',
    description: 'Draft release notes from commits or a changelog: user-facing highlights, breaking changes, and upgrade steps.',
    version: 1,
    body: `# Release notes

1. Gather the range (\`git log <prev>..HEAD\`, PR list, or a draft changelog). Ignore chore-only noise unless it affects users.
2. Group into: **Highlights**, **Fixes**, **Breaking changes**, **Upgrade steps**, **Internal** (optional, short).
3. Write for the user of the product, not the author of the commit. One line per item; link issues/PRs when known.
4. Call out breaking changes and required actions explicitly. Do not hide them under Highlights.
5. Match the project's tone and language (look at past releases). No secrets, no internal hostnames.
6. Offer Markdown ready to paste into GitHub Releases or a CHANGELOG.
`,
  },
  {
    name: 'brainstorm',
    description: 'Generate varied ideas for a goal, then cluster and pick a shortlist with next steps.',
    version: 1,
    body: `# Brainstorm

1. Restate the goal and any hard constraints (time, budget, must-include / must-avoid).
2. Produce 8–15 ideas across different angles before judging. Label each in a few words; wild ideas welcome early.
3. Cluster into 3–5 themes. Drop only what violates a hard constraint.
4. Shortlist 3 with a one-line why each could work and a risk. Recommend a default to try first.
5. End with a tiny experiment (≤ 1 hour) to test the top idea. Do not pretend certainty you do not have.
`,
  },
  {
    name: 'checklist',
    description: 'Turn a goal or process into a clear checklist: ordered steps, owners optional, done-when criteria.',
    version: 1,
    body: `# Checklist

1. Clarify the outcome ("done when…") in one line.
2. Break into concrete steps a person can tick. Start each with a verb. One action per line.
3. Order by dependency. Mark optional steps \`(optional)\` and parallel ones when useful.
4. Add owners or due dates only when the user provided them — never invent names.
5. Deliver as a Markdown checklist (\`- [ ] …\`). Offer a shorter "minimum path" version when the full list is long.
`,
  },
  {
    name: 'git-conflict',
    description: 'Resolve a git merge or rebase conflict: find files, choose sides, test, then continue.',
    version: 1,
    body: `# Git conflict

1. Run \`git status\` and list every unmerged path. Do not commit or \`--abort\` unless the user asks.
2. Open each conflicted file. Read both sides and nearby context (callers, tests). Prefer the intent of the change over blindly keeping HEAD or theirs.
3. Remove conflict markers (\`<<<<<<<\`, \`=======\`, \`>>>>>>>\`) only after the merged content is correct. Keep imports and formatting consistent with the file.
4. \`git add\` the resolved files. For a merge: ready for commit; for a rebase: \`git rebase --continue\` (or tell the user the exact next command).
5. Run the project's quick checks (typecheck / unit tests) for the touched area. Report: files resolved, what you kept from each side, and anything still risky.
6. Never invent a resolution for binary files — ask. Never force-push.
`,
  },
  {
    name: 'pr-checklist',
    description: 'Walk a pull-request checklist before merge: scope, tests, docs, risk and reviewer notes.',
    version: 1,
    body: `# PR checklist

1. Get the change: branch diff vs base, PR description, linked issues. Restate the user-facing outcome in one line.
2. Tick through:
   - **Scope** — one intent? Unrelated files should split out.
   - **Tests** — new behaviour covered? Failure modes?
   - **Docs / API** — README, changelog, types updated when the contract changed?
   - **Risk** — migrations, feature flags, roll-back plan?
   - **Secrets** — no keys, tokens or machine paths in the diff.
3. Run available checks (lint, typecheck, tests). Note what you could not run.
4. Deliver a short checklist with ✅/⚠️/❌ and a merge recommendation (ready / needs changes). Do not approve in the forge unless asked.
`,
  },
  {
    name: 'api-design',
    description: 'Sketch a small API design: resources, errors, compatibility and a short example.',
    version: 1,
    body: `# API design

1. State the job in one sentence and the clients (web, CLI, another service).
2. Propose resources and operations (REST paths or RPC methods). Prefer nouns for resources; keep actions in HTTP methods or clear verb RPCs.
3. Define: request/response shapes (types), auth, idempotency, pagination, and error codes with human messages.
4. Compatibility: additive fields first; document breaking changes and a migration note.
5. Give one happy-path example and one error example. Keep it short; link to existing project conventions when they exist.
6. Do not invent production URLs or secrets. Offer OpenAPI/JSON Schema only if the user wants it.
`,
  },
  {
    name: 'regex-cookbook',
    description: 'Craft or explain a regex with plain examples, capture groups and a safe test plan.',
    version: 1,
    body: `# Regex cookbook

1. Restate what must match and what must not. Note the flavour (JS, Python, ripgrep, POSIX).
2. Start from literal pieces, then add classes, anchors and groups. Prefer readable over clever; comment non-obvious parts.
3. Show 3–5 ✅ examples and 2–3 ❌ near-misses. Name each capture group.
4. Warn about ReDoS risks (nested quantifiers on user input) and suggest a safer alternative when needed.
5. Deliver: the final pattern, a one-line explanation, and a tiny test snippet in the project's language. Do not claim it matches every unicode edge case unless tested.
`,
  },
  {
    name: 'css-layout-debug',
    description: 'Debug a CSS layout issue: reproduce, isolate overflow/flex/grid/stacking, then fix with a minimal change.',
    version: 1,
    body: `# CSS layout debug

1. Reproduce: which viewport, which element, what looks wrong (overflow, gap, overlap, collapsed height).
2. Inspect computed styles for the element and its containing block (width, flex/grid, position, overflow, z-index).
3. Isolate: temporarily outline or simplify parents to find who sets the bad constraint. Check specificity and media queries.
4. Fix with the smallest change (one property or one wrapper). Prefer existing design tokens/spacing over magic numbers.
5. Verify at the reported breakpoints and one narrower/wider size. Summarise cause → fix → what you checked.
`,
  },
]
