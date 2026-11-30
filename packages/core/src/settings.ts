import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { PermissionMode, PermissionRules } from './permission/engine'
import type { McpServerConfig } from './mcp/config'
import type { CompactionSettings } from './context/compact'
import type { VisionSettings } from './context/images'
import { cleanLocalModelSettings, type LocalModelSettings } from './context/local-model'
import { mergeHooks, type HooksConfig } from './hooks'
import { cleanRoleModels, type RoleModels } from './agents/role-models'
import type { LoopGuardSettings, StreamSettings } from './resilience'
import { cleanSpendLimit, type SpendLimitSettings } from './session/spend-limit'
import { cleanReplyLanguage } from './instructions/reply-language'
import { cleanSandboxSettings, mergeSandboxSettings, type SandboxSettings } from './sandbox'
import { cleanStepLimit } from './engine/step-limit'
import { cleanSubagentParallel } from './engine/subagent-limit'
import { cleanLongCommandSettings, type LongCommandSettings } from './engine/auto-background'
import { readSettingsText } from './settings-text'
import { readAutoReviewModel } from './permission/auto-review-setting'

export interface AgentSettings {
  permissions?: PermissionRules & { defaultMode?: PermissionMode }
  provider?: string
  model?: string
  /** MCP servers by name (Claude Code-compatible shape) */
  mcpServers?: Record<string, McpServerConfig>
  /** context compaction: { auto, threshold (0-1), contextWindow } */
  compaction?: CompactionSettings
  /** model-call retries and timeouts: { maxRetries, headerTimeoutMs, chunkTimeoutMs, retryBudget, retryWindowMs } */
  stream?: StreamSettings
  /** repeated-tool-call guard: { warnAt, stopAt }, or false to turn it off */
  loopGuard?: LoopGuardSettings | false
  /** image tool results: { enabled: true/false (unset = by model id), maxImages (default 4), maxPixels (default 2560×1440, 0 = as is) } */
  vision?: VisionSettings
  /** local model speed-ups: { fastVision, fastCompaction, leanTools (all default true), contextWindow (default 32768) } */
  localModels?: LocalModelSettings
  /** user hooks by event (PreToolUse, PostToolUse, UserPromptSubmit, Stop, SessionStart); lists from all files append */
  hooks?: HooksConfig
  /** turn every hook off (any file can set it) */
  disableAllHooks?: boolean
  /** per-workspace plugin switches by name (`name@marketplace` keys work too); later files override */
  enabledPlugins?: Record<string, boolean>
  /** sub-agent model per role ("provider/model", a bare model, or "inherit" = follow the main model); later files override by role */
  agentModels?: RoleModels
  /**
   * OS sandbox for Bash: { mode: "read-only" | "workspace-write" | "full", network, writableRoots }.
   * ~/.ode/settings.json sets it; project files may only make it stricter (writableRoots: user file only).
   */
  sandbox?: SandboxSettings
  /**
   * long-term memory. `enabled` (default true) is the default for new sessions; each session can turn it
   * off. Read from the user's ~/.ode/settings.json only (a project can't switch it on).
   */
  /** background helpers. `autoContinue` (default false): an idle chat folds finished helpers' reports in on its own. User file only. */
  helpers?: { autoContinue?: boolean }
  memory?: { enabled?: boolean; /** suggest memories from what the user says (default true) */ autoLearn?: boolean; /** the agent may search and read earlier chats (PastChats; default true) */ pastChats?: boolean }
  /**
   * experience store (lessons from successful runs, used after the user approves them). `enabled` (default
   * true) only matters while memory is on. Read from the user's ~/.ode/settings.json only.
   */
  experience?: { enabled?: boolean; /** retire lessons that keep coinciding with chats that end badly (default true) */ autoRetire?: boolean }
  /** `/refine` reviews (user settings only). `enabled` default true; `autoSuggest` (hint after a compaction) default false */
  refine?: { enabled?: boolean; autoSuggest?: boolean }
  /** `ode optimize` (user settings only): on by default; every run still shows its estimate and needs a yes */
  optimize?: { enabled?: boolean; maxUsd?: number; maxMetricCalls?: number }
  /** harness evolution (user settings only, experimental): on by default; every run still shows its estimate and needs a yes */
  evolve?: { enabled?: boolean; maxUsd?: number; maxRounds?: number }
  /** the local masking model proxy (`ode proxy`; user settings only). Off by default. */
  proxy?: { enabled?: boolean; port?: number; restorePlaceholders?: boolean; anthropic?: boolean }
  /**
   * after each successful edit, append the errors a language server finds in the edited files to the
   * tool result (default off; env ODE_AUTO_DIAGNOSTICS=1 turns it on too). Later files override.
   */
  autoDiagnostics?: boolean
  /** also keep each rewind restore point as a git ref (`refs/agent/rewind/<chat>/<n>`) in git projects; user settings only, default off */
  rewind?: { gitRefs?: boolean }
  /** daily budget (¥) for paid runs of several approaches; user settings only (default ¥1, 0 = no paid runs) */
  attempts?: { dailyBudgetCny?: number }
  /** publish saved skills to a skill store; user settings only, default off */
  skills?: { publish?: { enabled?: boolean; endpoint?: string } }
  /**
   * what auto-diagnostics reports: 'errors' (default) or 'warnings' (errors and warnings). Env
   * ODE_AUTO_DIAGNOSTICS_LEVEL wins. Later files override.
   */
  autoDiagnosticsLevel?: 'errors' | 'warnings'
  /**
   * daily spend limit for paid model calls: { dailyCny (default 0.5, 0 = none), hardStop (default false =
   * warn only) }. Read from the user's ~/.ode/settings.json only, so a cloned repo can't lift or switch it.
   */
  spendLimit?: SpendLimitSettings
  /**
   * the language the agent replies in: `auto` (default: follow the app's interface language; an English
   * interface adds no hint), `match` (no hint: the model mirrors the user) or a tag like `zh-CN` / `en`. Later
   * files override, so a project can pin it (e.g. an English-only repo).
   */
  replyLanguage?: string
  /**
   * the language of the CLI's own text: `auto` (follow LC_ALL / LC_MESSAGES / LANG, the default),
   * `en` or `zh-CN`. `--ui-lang` and ODE_UI_LANG beat it. The desktop app keeps its own choice per device.
   */
  uiLanguage?: string
  /**
   * Assistant-profile options. `shell` (default false) offers Bash/BashOutput/KillBash in assistant chats.
   * User file only; env ODE_ASSISTANT_SHELL=1 still force-on (see assistantShellEnabled).
   */
  assistant?: { shell?: boolean }
  /**
   * Step cap for interactive chats. `0` or omitted = no cap. Choices: 0, 100, 300, 1000.
   * User file only (`--max-turns` still overrides for one CLI run).
   */
  maxSteps?: number
  /** long foreground commands move to the background: { chatMs (60000), botMs (10000), wake (true) }; 0 = off. User file only. */
  longCommands?: LongCommandSettings
  /** { resumeAfterRestart (default false) }: a bot message cut off by a restart continues on its own. User file only. */
  bots?: { resumeAfterRestart?: boolean }
  /** sub-agents running at once, 1–10 (unset / 0 = automatic). User file only. */
  subagentParallel?: number
  /**
   * optional SkillHub (skillhub.cn) team API key for attribution / future required auth.
   * User file only (~/.ode/settings.json). Prefer env SKILLHUB_API_KEY. Never log or echo this value.
   */
  skillhub?: { apiKey?: string }
  /**
   * Auto-review for ordinary (non-bot) chats. Off by default. User file only
   * (~/.ode/settings.json); a project file cannot turn it on. Each bot has its own Computer-tab switch.
   */
  autoReview?: boolean
  /**
   * optional reviewer model (`provider/model`). Unset = the chat's or bot's own model.
   * User file only; a project file cannot pick it.
   */
  autoReviewModel?: string
}

/** Settings files in increasing precedence. `.mcp.json` (Claude Code project scope) only contributes mcpServers. */
export function settingsFiles(cwd: string, home = os.homedir()) {
  return [
    path.join(home, '.ode', 'settings.json'),
    path.join(cwd, '.mcp.json'),
    path.join(cwd, '.ode', 'settings.json'),
    path.join(cwd, '.ode', 'settings.local.json'),
  ]
}

/**
 * Merge ~/.ode/settings.json < .mcp.json < .ode/settings.json < .ode/settings.local.json.
 * Permission rules and hooks concatenate; scalar values and MCP servers (by name) are overridden by later files.
 */
export function loadSettings(cwd: string, home = os.homedir()): AgentSettings {
  const merged: AgentSettings = { permissions: { allow: [], ask: [], deny: [] }, mcpServers: {} }
  let userSandbox: SandboxSettings | undefined
  const projectSandbox: SandboxSettings[] = []
  for (const f of settingsFiles(cwd, home)) {
    if (!fs.existsSync(f)) continue
    let s: AgentSettings
    try {
      s = JSON.parse(readSettingsText(f)) as AgentSettings
    } catch (e: any) {
      throw new Error(`Invalid JSON in ${f}: ${e.message}`)
    }
    Object.assign(merged.mcpServers!, s.mcpServers ?? {})
    if (f.endsWith('.mcp.json')) continue
    if (f === settingsFiles(cwd, home)[0] && s.memory && typeof s.memory === 'object') {
      const m: { enabled?: boolean; autoLearn?: boolean; pastChats?: boolean } = {}
      if (typeof s.memory.enabled === 'boolean') m.enabled = s.memory.enabled
      if (typeof s.memory.autoLearn === 'boolean') m.autoLearn = s.memory.autoLearn
      if (typeof s.memory.pastChats === 'boolean') m.pastChats = s.memory.pastChats
      if (Object.keys(m).length) merged.memory = m
    }
    if (f === settingsFiles(cwd, home)[0] && s.rewind && typeof s.rewind === 'object' && typeof s.rewind.gitRefs === 'boolean') merged.rewind = { gitRefs: s.rewind.gitRefs } // a project file can't turn it on
    if (f === settingsFiles(cwd, home)[0] && s.attempts && typeof s.attempts === 'object' && typeof s.attempts.dailyBudgetCny === 'number') merged.attempts = { dailyBudgetCny: s.attempts.dailyBudgetCny } // a project file can't raise it
    if (f === settingsFiles(cwd, home)[0] && s.skills && typeof s.skills === 'object' && s.skills.publish && typeof s.skills.publish === 'object') merged.skills = { publish: { ...(typeof s.skills.publish.enabled === 'boolean' ? { enabled: s.skills.publish.enabled } : {}), ...(typeof s.skills.publish.endpoint === 'string' ? { endpoint: s.skills.publish.endpoint } : {}) } } // a project file can't turn it on
    if (f === settingsFiles(cwd, home)[0] && s.helpers && typeof s.helpers === 'object' && typeof s.helpers.autoContinue === 'boolean') merged.helpers = { autoContinue: s.helpers.autoContinue }
    if (f === settingsFiles(cwd, home)[0] && typeof s.autoReview === 'boolean') merged.autoReview = s.autoReview // a project file can't turn it on
    if (f === settingsFiles(cwd, home)[0]) { const m = readAutoReviewModel(s.autoReviewModel); if (m) merged.autoReviewModel = m } // a project file can't pick the reviewer
    if (f === settingsFiles(cwd, home)[0] && s.assistant && typeof s.assistant === 'object') {
      const a = s.assistant as { shell?: unknown }
      if (typeof a.shell === 'boolean') merged.assistant = { shell: a.shell }
    }
    if (f === settingsFiles(cwd, home)[0] && s.maxSteps !== undefined) {
      const ms = cleanStepLimit(s.maxSteps)
      if (ms !== undefined) merged.maxSteps = ms
    }
    if (f === settingsFiles(cwd, home)[0] && s.longCommands !== undefined) {
      const lc = cleanLongCommandSettings(s.longCommands)
      if (lc) merged.longCommands = lc
    }
    if (f === settingsFiles(cwd, home)[0] && s.bots && typeof s.bots === 'object' && typeof (s.bots as { resumeAfterRestart?: unknown }).resumeAfterRestart === 'boolean') merged.bots = { resumeAfterRestart: (s.bots as { resumeAfterRestart: boolean }).resumeAfterRestart }
    if (f === settingsFiles(cwd, home)[0] && s.subagentParallel !== undefined) {
      const sp = cleanSubagentParallel(s.subagentParallel)
      if (sp) merged.subagentParallel = sp
    }
    if (f === settingsFiles(cwd, home)[0] && s.skillhub && typeof s.skillhub === 'object') {
      const k = (s.skillhub as { apiKey?: unknown }).apiKey
      if (typeof k === 'string' && k.trim()) merged.skillhub = { apiKey: k.trim() }
    }
    if (f === settingsFiles(cwd, home)[0] && s.spendLimit !== undefined) {
      const sl = cleanSpendLimit(s.spendLimit)
      if (sl) merged.spendLimit = sl
    }
    if (f === settingsFiles(cwd, home)[0] && s.experience && typeof s.experience === 'object') {
      const x = { ...(typeof s.experience.enabled === 'boolean' ? { enabled: s.experience.enabled } : {}), ...(typeof s.experience.autoRetire === 'boolean' ? { autoRetire: s.experience.autoRetire } : {}) }
      if (Object.keys(x).length) merged.experience = x
    }
    if (f === settingsFiles(cwd, home)[0] && s.refine && typeof s.refine === 'object') {
      const x = { ...(typeof s.refine.enabled === 'boolean' ? { enabled: s.refine.enabled } : {}), ...(typeof s.refine.autoSuggest === 'boolean' ? { autoSuggest: s.refine.autoSuggest } : {}) }
      if (Object.keys(x).length) merged.refine = x
    }
    for (const sec of ['optimize', 'evolve'] as const) {
      const v = s[sec] as Record<string, unknown> | undefined
      if (f !== settingsFiles(cwd, home)[0] || !v || typeof v !== 'object') continue
      const x: Record<string, number | boolean> = {}
      if (typeof v.enabled === 'boolean') x.enabled = v.enabled
      if (typeof v.maxUsd === 'number' && Number.isFinite(v.maxUsd) && v.maxUsd >= 0) x.maxUsd = v.maxUsd
      const n = sec === 'optimize' ? 'maxMetricCalls' : 'maxRounds'
      if (Number.isInteger(v[n]) && (v[n] as number) > 0) x[n] = v[n] as number
      if (Object.keys(x).length) (merged as any)[sec] = x
    }
    if (f === settingsFiles(cwd, home)[0] && s.proxy && typeof s.proxy === 'object') {
      const x: NonNullable<AgentSettings['proxy']> = {}
      if (typeof s.proxy.enabled === 'boolean') x.enabled = s.proxy.enabled
      if (typeof s.proxy.port === 'number' && Number.isInteger(s.proxy.port) && s.proxy.port >= 0 && s.proxy.port <= 65535) x.port = s.proxy.port
      if (typeof s.proxy.restorePlaceholders === 'boolean') x.restorePlaceholders = s.proxy.restorePlaceholders
      if (typeof s.proxy.anthropic === 'boolean') x.anthropic = s.proxy.anthropic
      if (Object.keys(x).length) merged.proxy = x
    }
    if (s.sandbox !== undefined) {
      if (f === settingsFiles(cwd, home)[0]) userSandbox = cleanSandboxSettings(s.sandbox, true)
      else projectSandbox.push(cleanSandboxSettings(s.sandbox, false))
    }
    if (s.replyLanguage !== undefined) {
      const rl = cleanReplyLanguage(s.replyLanguage)
      if (rl) merged.replyLanguage = rl
    }
    if (typeof s.uiLanguage === 'string' && s.uiLanguage.trim()) merged.uiLanguage = s.uiLanguage.trim()
    if (s.provider) merged.provider = s.provider
    if (s.model) merged.model = s.model
    if (s.compaction && typeof s.compaction === 'object') merged.compaction = { ...merged.compaction, ...s.compaction }
    if (s.stream && typeof s.stream === 'object') merged.stream = { ...merged.stream, ...s.stream }
    if (s.vision && typeof s.vision === 'object') merged.vision = { ...merged.vision, ...s.vision }
    if (s.localModels !== undefined) {
      const lm = cleanLocalModelSettings(s.localModels)
      if (lm) merged.localModels = { ...merged.localModels, ...lm }
    }
    if (s.loopGuard === false) merged.loopGuard = false
    else if (s.loopGuard && typeof s.loopGuard === 'object') merged.loopGuard = { ...(merged.loopGuard || {}), ...s.loopGuard }
    if (s.agentModels && typeof s.agentModels === 'object') merged.agentModels = { ...merged.agentModels, ...cleanRoleModels(s.agentModels) }
    mergeHooks((merged.hooks ??= {}), s.hooks)
    if (s.disableAllHooks === true) merged.disableAllHooks = true
    if (typeof s.autoDiagnostics === 'boolean') merged.autoDiagnostics = s.autoDiagnostics
    if (s.autoDiagnosticsLevel === 'errors' || s.autoDiagnosticsLevel === 'warnings') merged.autoDiagnosticsLevel = s.autoDiagnosticsLevel
    if (s.enabledPlugins && typeof s.enabledPlugins === 'object' && !Array.isArray(s.enabledPlugins))
      merged.enabledPlugins = { ...merged.enabledPlugins, ...Object.fromEntries(Object.entries(s.enabledPlugins).map(([k, v]) => [k, v === true])) }
    const p = s.permissions ?? {}
    merged.permissions!.allow!.push(...(p.allow ?? []))
    merged.permissions!.ask!.push(...(p.ask ?? []))
    merged.permissions!.deny!.push(...(p.deny ?? []))
    if (p.defaultMode) merged.permissions!.defaultMode = p.defaultMode
  }
  // (decided 2026-10-30): a task worktree (best-of tries, worktree sessions, their checks) also gets the
  // main checkout's deny rules and sandbox restrictions, including from uncommitted/untracked settings files
  // that never reach the worktree. Allow/ask rules, hooks and everything else stay with the worktree's own files.
  const main = mainCheckoutDirFor(cwd)
  if (main) {
    for (const f of [path.join(main, '.ode', 'settings.json'), path.join(main, '.ode', 'settings.local.json')]) {
      let s: AgentSettings
      try {
        if (!fs.existsSync(f)) continue
        s = JSON.parse(readSettingsText(f)) as AgentSettings
      } catch (e: any) {
        throw new Error(`Invalid JSON in ${f}: ${e.message}`)
      }
      for (const r of s?.permissions?.deny ?? []) if (typeof r === 'string' && !merged.permissions!.deny!.includes(r)) merged.permissions!.deny!.push(r)
      if (s?.sandbox !== undefined) projectSandbox.push(cleanSandboxSettings(s.sandbox, false))
    }
  }
  if (merged.disableAllHooks) merged.hooks = {}
  const sandbox = mergeSandboxSettings(userSandbox, projectSandbox)
  if (sandbox) merged.sandbox = sandbox
  return merged
}

/**
 * When `cwd` is inside a task worktree (`<repo>/.ode/worktrees/<id>[/sub]`), the matching folder in
 * the main checkout (`<repo>/sub`, else `<repo>`). Undefined for any other folder. Sync and git-free:
 * the layout is fixed by `git/worktree.ts`, and both checkouts must look real (`.git` dir + `.git` file).
 */
export function mainCheckoutDirFor(cwd: string): string | undefined {
  let real: string
  try {
    real = fs.realpathSync(cwd)
  } catch {
    real = path.resolve(cwd)
  }
  const marker = `${path.sep}.ode${path.sep}worktrees${path.sep}`
  const at = real.lastIndexOf(marker)
  if (at <= 0) return undefined
  const root = real.slice(0, at)
  const [id, ...rest] = real.slice(at + marker.length).split(path.sep)
  if (!id) return undefined
  try {
    if (!fs.statSync(path.join(root, '.git')).isDirectory()) return undefined
    if (!fs.statSync(path.join(root, '.ode', 'worktrees', id, '.git')).isFile()) return undefined
  } catch {
    return undefined
  }
  const sub = rest.length ? path.join(root, ...rest) : root
  return fs.existsSync(sub) ? sub : root
}

/** auto-diagnostics after edits — env ODE_AUTO_DIAGNOSTICS (1/0) wins over the settings value; on by default (errors level) */
export function autoDiagnosticsOn(settings: Pick<AgentSettings, 'autoDiagnostics'>, env: NodeJS.ProcessEnv = process.env): boolean {
  const e = env.ODE_AUTO_DIAGNOSTICS?.trim().toLowerCase()
  if (e === '1' || e === 'true' || e === 'on') return true
  if (e === '0' || e === 'false' || e === 'off') return false
  return settings.autoDiagnostics !== false
}

/** env ODE_AUTO_DIAGNOSTICS_LEVEL value → level (undefined when unset or not understood) */
export function autoDiagnosticsLevelFromEnv(env: NodeJS.ProcessEnv = process.env): 'errors' | 'warnings' | undefined {
  const e = env.ODE_AUTO_DIAGNOSTICS_LEVEL?.trim().toLowerCase()
  if (e === 'warnings' || e === 'warning' || e === 'all') return 'warnings'
  if (e === 'errors' || e === 'error') return 'errors'
  return undefined
}

/** errors only (default) or errors and warnings; env ODE_AUTO_DIAGNOSTICS_LEVEL beats the settings value */
export function autoDiagnosticsLevel(settings: Pick<AgentSettings, 'autoDiagnosticsLevel'>, env: NodeJS.ProcessEnv = process.env): 'errors' | 'warnings' {
  return autoDiagnosticsLevelFromEnv(env) ?? (settings.autoDiagnosticsLevel === 'warnings' ? 'warnings' : 'errors')
}
