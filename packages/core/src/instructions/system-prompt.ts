import { shellPromptLine } from '../sandbox/shell'
import { replyLanguagePrompt, type ReplyLanguage } from './reply-language'
import { PLAN_PROMPT, PLAN_TOOL } from '../plan/document'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import matter from 'gray-matter'
import type { PermissionMode } from '../permission/engine'
import type { AgentTool } from '../tools/types'
import { memoryPrompt, profilePrompt, RECALL_TOOL, REMEMBER_TOOL, type MemoryItem } from '../memory'
import { experiencePrompt, PROPOSE_EXPERIENCE_TOOL, type ExperienceItem, type ExperienceRetiredWhy } from '../experience'
import { builtinSkillsDir, builtinSkillsEnabled, syncBuiltinSkills } from '../skills/builtin-sync'
import { describeSandbox, type SandboxPolicy, type SandboxSupport } from '../sandbox'

export interface SkillInfo {
  name: string
  description: string
  /** absolute path of SKILL.md */
  path: string
  /** the skills directory it was found in */
  root?: string
  /** BL-080: the plugin that provides it (its name is then `plugin:skill`) */
  plugin?: string
}

/** List skills (`<dir>/<skill>/SKILL.md` with name/description frontmatter). */
export function loadSkills(dirs: string[]): SkillInfo[] {
  const out: SkillInfo[] = []
  const seen = new Set<string>()
  for (const dir of dirs) {
    let realDir: string
    let entries: fs.Dirent[]
    try {
      realDir = fs.realpathSync(dir)
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() && !e.isSymbolicLink()) continue
      const skillDir = path.join(dir, e.name)
      const file = path.join(skillDir, 'SKILL.md')
      if (!fs.existsSync(file)) continue
      try {
        const realSkillDir = fs.realpathSync(skillDir)
        const realFile = fs.realpathSync(file)
        if (!realSkillDir.startsWith(realDir + path.sep) || !realFile.startsWith(realDir + path.sep)) continue
        const { data } = matter(fs.readFileSync(realFile, 'utf8'))
        const name = String(data.name ?? e.name)
        if (seen.has(name)) continue
        seen.add(name)
        let description = String(data.description ?? '').replace(/\s+/g, ' ').trim()
        if (description.length > 240) description = description.slice(0, 237) + '...'
        out.push({ name, description, path: file, root: dir })
      } catch {
        /* skip malformed skill */
      }
    }
  }
  return out
}

/** AGENTS.md (or CLAUDE.md fallback) from the user's home config and the workspace. */
export function loadInstructions(cwd: string, home = os.homedir()): { path: string; content: string }[] {
  const candidates = [path.join(home, '.ode', 'AGENTS.md'), path.join(cwd, 'AGENTS.md')]
  if (!fs.existsSync(path.join(cwd, 'AGENTS.md'))) candidates.push(path.join(cwd, 'CLAUDE.md'))
  return candidates.filter((p) => fs.existsSync(p)).map((p) => ({ path: p, content: fs.readFileSync(p, 'utf8').trim() }))
}

export interface SystemPromptOptions {
  cwd: string
  mode: PermissionMode
  tools: AgentTool[]
  /** BL-282: the code-navigation tools are hidden (local model): a one-line guideline instead of the long one */
  leanTools?: boolean
  /** BL-309b: code-nav tools are behind LoadCodeTools (guidelines tell the model to unlock them) */
  deferCodeTools?: boolean
  skillDirs?: string[]
  /** already-discovered skills (skips scanning skillDirs) */
  skills?: SkillInfo[]
  home?: string
  now?: Date
  worktree?: { branch: string; root: string; base: string }
  /** BL-091: Bash runs in an OS sandbox */
  sandbox?: { policy: SandboxPolicy; support?: SandboxSupport }
  /** BL-082: long-term memories for this cwd and whether the Remember tool is offered (unset = memory off) */
  memory?: { items: MemoryItem[]; tool: boolean; recall?: boolean; /** BL-352b: the user's profile document */ profile?: string }
  /** BL-083: approved experience rules for this cwd and whether ProposeExperience is offered (unset = off) */
  experience?: { rules: ExperienceItem[]; tool: boolean; /** BL-196: retired rules (with why) the agent must not follow */ retired?: Array<ExperienceItem & { why: ExperienceRetiredWhy }> }
  /** BL-112: reply in this language (from the replyLanguage setting or the client's interface language) */
  replyLanguage?: ReplyLanguage
}


/**
 * SA-05 (ideas from dsh-superagent's scope and delivery rules; our own words): how to decide when work is done and how
 * to report it. Fixed text in the stable head (BL-305), so it costs one cache write, not one per turn.
 */
export const DELIVERY_PROMPT = `Finishing and reporting:
- There is no fixed step budget. Let the impact decide when to stop: a small local fix needs a quick check, a change that many files, users or outside systems depend on needs a wider one. Stop when the result is checked or you are blocked, not earlier and not later.
- Report honestly: say what you did and what you checked, and what you did not. Never claim a test passed, a file changed or a message went out unless a tool result showed it.
- Keep finished work apart from drafts: call anything unverified, partial or only proposed a draft, and say what is left to do.`

export interface BuiltSystemPrompt {
  text: string
  instructions: { path: string; content: string }[]
  skills: SkillInfo[]
}

/**
 * BL-305: tools in a fixed name order so the tools payload and the env `tools:` line
 * are byte-stable across registry insertion quirks (provider prefix caches need that).
 */
export function stableTools<T extends { name: string }>(tools: readonly T[]): T[] {
  return [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** Skill folders in precedence order (first name wins): project, then user; `.claude/skills` for Claude Code compatibility; built-in last. */
export function defaultSkillDirs(cwd: string, home = os.homedir(), o: { builtin?: boolean } = {}) {
  const dirs = [
    path.join(cwd, '.ode', 'skills'),
    path.join(cwd, '.claude', 'skills'),
    path.join(home, '.ode', 'skills'),
    path.join(home, '.claude', 'skills'),
  ]
  // BL-382a: Ode Agent's own skills come last, so a project / user / Claude skill of the same name always wins
  if (o.builtin ?? builtinSkillsEnabled()) {
    syncBuiltinSkills(home)
    dirs.push(builtinSkillsDir(home))
  }
  return dirs
}

/** the code-navigation guideline; BL-282 lean / BL-309b deferred shorten this until tools are offered */
function codeToolsLine(tools: AgentTool[], lean?: boolean, deferred?: boolean): string {
  const has = (n: string) => tools.some((t) => t.name === n)
  if (lean) {
    const extra = [has('MoveFile') ? 'MoveFile moves or renames a file or folder and fixes the imports that point at it (prefer it over `mv`)' : '', has('Diagnostics') ? 'Diagnostics after code edits shows type/compile errors before you run tests' : ''].filter(Boolean)
    return `- Find code with Grep and Glob, then Read the lines you need.${extra.length ? ' ' + extra.join('; ') + '.' : ''}`
  }
  if (deferred && has('LoadCodeTools'))
    return `- Find code with Grep, Glob and Read first. When you need a codebase map, declarations, callers, or language-server navigation (RepoMap, CodeOutline, CodeSymbol, CodeImpact, CodeCalls, FindReferences, GoToDefinition, TypeInfo, Symbols, RenameSymbol, Diagnostics), call LoadCodeTools once — those tools then stay available for the rest of this chat. MoveFile moves or renames a file or folder and fixes imports (prefer it over \`mv\`).`
  return `- In an unfamiliar codebase, or before a change that spans files, call RepoMap first (with \`focus\` on the files or symbols you care about), then Read the lines it points to. Use CodeOutline to see a big file's declarations, CodeSymbol to jump to a definition with its source, CodeImpact before changing a file or exported symbol to find its dependents and the tests to run, and CodeCalls to see who calls a function (call-site lines, plus where it is passed as a callback and which subclasses override it) or what it calls. FindReferences (language server) gives exact usages, GoToDefinition resolves what a name at a position really refers to (through imports, re-exports and libraries), TypeInfo shows its inferred type and docs, Symbols lists a file's symbol tree or searches symbols by name across the project as the language server parses them, RenameSymbol renames across files safely, MoveFile moves or renames a file or folder and fixes the imports that point at it (prefer it over \`mv\`), and Diagnostics after code edits shows type/compile errors before you run tests.`
}

export function buildSystemPrompt(o: SystemPromptOptions): BuiltSystemPrompt {
  const instructions = loadInstructions(o.cwd, o.home)
  const skills = o.skills ?? loadSkills(o.skillDirs ?? defaultSkillDirs(o.cwd, o.home))
  const parts: string[] = []
  parts.push(
    `You are a coding agent running in the user's terminal. You help with software engineering tasks by reading code, editing files and running commands with the tools provided.`,
    `Guidelines:
- Read files before editing them. Prefer Edit (exact string replace) over rewriting whole files.
- Keep changes minimal and focused; follow the existing code style.
- After making changes, run the project's tests or build to verify them when possible.
- Be concise. Reference code as path:line.
- Use Read, Glob and Grep to inspect files, not cat/ls/find/grep via Bash. Use Bash for running tests, builds and git.
${codeToolsLine(o.tools, o.leanTools, o.deferCodeTools)}
- Bash already runs in the cwd below: do not prefix commands with \`cd <cwd> &&\`. Use paths relative to the cwd.
- Some tool calls need user approval; if one is denied, do not retry it unchanged, adjust your approach or ask.`,
  )
  if (!o.leanTools) parts.push(DELIVERY_PROMPT) // SA-05
  if (o.tools.some((t) => t.name === 'BashOutput'))
    parts.push(
      `Start dev servers, watchers and other long-running commands with Bash run_in_background, then keep working; check them with BashOutput and stop them with KillBash when they are no longer needed.`,
    )
  if (o.sandbox && o.sandbox.policy.mode !== 'full' && o.tools.some((t) => t.name === 'Bash')) {
    const p = o.sandbox.policy
    parts.push(
      o.sandbox.support && !o.sandbox.support.available
        ? `Bash is set to run in an OS sandbox, but the sandbox is unavailable on this machine (${o.sandbox.support.reason}), so Bash commands fail. Tell the user how to fix it: ${o.sandbox.support.fix ?? 'switch the sandbox off'}.`
        : `Bash commands run in an OS sandbox: ${
            p.mode === 'read-only' ? 'the filesystem is read-only (only a private, temporary /tmp is writable)' : 'only the cwd' + (p.writableRoots.length ? ` and ${p.writableRoots.join(', ')}` : '') + ' and a private /tmp are writable; .ode/, .git/hooks and .git/config are read-only'
          }; network access is ${p.network ? 'allowed' : 'off'}. File tools (Write, Edit) are not affected. When a command fails only because of the sandbox (read-only file system, no network), run it again with outside_sandbox set to a short reason; the user must approve that. Do not use outside_sandbox to skip errors that have other causes.`,
    )
  }
  if (o.mode === 'plan' && o.tools.some((t) => t.name === PLAN_TOOL)) parts.push(PLAN_PROMPT)
  if (o.tools.some((t) => t.name === 'AskUserQuestion'))
    parts.push(
      `When a requirement is ambiguous and a wrong guess would waste work, ask with the AskUserQuestion tool (concrete options, recommended first) instead of guessing; otherwise keep going on your own.`,
    )
  if (o.replyLanguage) parts.push(replyLanguagePrompt(o.replyLanguage))
  // BL-305: stable head first (intro already pushed), then instructions + skills, then env without
  // the clock; date / memory / experience go last so a day rollover or a new memory still leaves
  // the long fixed prefix intact for provider prompt caches (DeepSeek automatic prefix cache).
  for (const ins of instructions) parts.push(`<instructions source="${ins.path}">\n${ins.content}\n</instructions>`)
  if (skills.length && o.tools.some((t) => t.name === 'Skill')) {
    // Progressive disclosure: only names + descriptions here; the Skill tool loads a body on demand.
    parts.push(
      `<skills>\nSkills hold expert instructions for specialised tasks. When the user's task matches a skill below, call the Skill tool with its name BEFORE doing the task, then follow the instructions it returns. Do not load skills that are not relevant.\n` +
        skills.map((s) => `- ${s.name}: ${s.description}`).join('\n') +
        `\n</skills>`,
    )
  } else if (skills.length) {
    parts.push(
      `<skills>\nSkills are folders with a SKILL.md holding instructions for a specialised task. When a task matches a skill, Read its SKILL.md first and follow it.\n` +
        skills.map((s) => `- ${s.name}: ${s.description} (${s.path})`).join('\n') +
        `\n</skills>`,
    )
  }
  const toolNames = stableTools(o.tools).map((t) => t.name).join(', ')
  parts.push(
    `<env>
cwd: ${o.cwd}
platform: ${process.platform}${((l) => (l ? `\n${l}` : ''))(shellPromptLine())}
permission mode: ${o.mode}${o.sandbox && o.sandbox.policy.mode !== 'full' ? `\nsandbox: ${describeSandbox(o.sandbox.policy)}` : ''}${o.mode === 'plan' ? ' (read-only: investigate and present a plan; do not modify files)' : o.mode === 'fullAccess' ? ' (full access / Codex-style: do not wait for approval — edit, run commands, and leave the sandbox freely; only user deny rules block you)' : ''}
tools: ${toolNames}${o.worktree ? `\nworktree: branch ${o.worktree.branch} (from ${o.worktree.base}); the user's main checkout is ${o.worktree.root}` : ''}
</env>`,
  )
  if (o.worktree)
    parts.push(
      `You are working in a separate git worktree on branch ${o.worktree.branch}, so your edits do not touch the user's main checkout. Stay inside the cwd. Commit finished work on this branch when the user asks; do not merge, push, or switch branches yourself — the user merges it back from the app.`,
    )
  // Volatile tail (BL-305): anything that changes across days or turns.
  parts.push(`date: ${(o.now ?? new Date()).toISOString().slice(0, 10)}`)
  if (o.memory?.profile) {
    const block = profilePrompt(o.memory.profile)
    if (block) parts.push(block)
  }
  if (o.memory) {
    const block = memoryPrompt(o.memory.items, { tool: o.memory.tool && o.tools.some((t) => t.name === REMEMBER_TOOL), recall: o.tools.some((t) => t.name === RECALL_TOOL) })
    if (block) parts.push(block)
  }
  if (o.experience) {
    const block = experiencePrompt(o.experience.rules, { tool: o.experience.tool && o.tools.some((t) => t.name === PROPOSE_EXPERIENCE_TOOL), ...(o.experience.retired?.length ? { retired: o.experience.retired } : {}) })
    if (block) parts.push(block)
  }
  return { text: parts.join('\n\n'), instructions, skills }
}
