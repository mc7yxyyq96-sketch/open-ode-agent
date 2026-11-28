import { redactDeep } from '../secrets/redact'
import { spawn } from 'node:child_process'
import { commandSpawnOptions, killCommandTree, shellCommand } from '../sandbox/shell'
import fs from 'node:fs'
import path from 'node:path'

/**
 * User hooks: shell commands the agent runs at fixed points of a turn (Claude Code-compatible shape).
 *
 *   { "hooks": { "PreToolUse": [ { "matcher": "Bash", "hooks": [ { "type": "command", "command": "./check.sh", "timeout": 30 } ] } ] } }
 *
 * The command gets one JSON object on stdin and runs in the workspace folder. Exit 0 = ok (stdout may be JSON
 * with a decision, or plain text that becomes context for UserPromptSubmit / SessionStart), exit 2 = block
 * (stderr is the reason the model sees), anything else = a non-blocking error shown to the user.
 */
export const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop', 'SessionStart'] as const
export type HookEvent = (typeof HOOK_EVENTS)[number]

export interface HookCommand {
  type?: 'command'
  command: string
  /** seconds (default 60) */
  timeout?: number
  /** BL-080c: the plugin that ships this hook (set by the plugin loader, not read from settings) */
  plugin?: string
  /** BL-080c: extra env for this command (plugins: CLAUDE_PLUGIN_ROOT / ODE_PLUGIN_ROOT) */
  env?: Record<string, string>
}
export interface HookMatcher {
  /** regex over the tool name (PreToolUse/PostToolUse) or the source (SessionStart: startup|resume); empty or "*" = all */
  matcher?: string
  hooks: HookCommand[]
}
export type HooksConfig = Partial<Record<HookEvent, HookMatcher[]>>

export type HookOutcomeKind = 'ok' | 'blocked' | 'error' | 'timeout'

/** one hook run, as reported to clients (`hook.result`) and written to the hook log */
export interface HookRun {
  event: HookEvent
  command: string
  matcher?: string
  toolName?: string
  toolCallId?: string
  /** BL-080c: set for hooks a plugin ships */
  plugin?: string
  outcome: HookOutcomeKind
  exitCode: number | null
  durationMs: number
  /** reason (blocked), error text (error/timeout) or a short note (ok with context / decision) */
  message?: string
}

/** what all hooks of one event decided together */
export interface HookDecision {
  runs: HookRun[]
  /** a hook blocked (exit 2, `decision: "block"`, `permissionDecision: "deny"`) */
  blocked: boolean
  /** reasons from every blocking hook, joined */
  reason?: string
  /** PreToolUse `permissionDecision`: deny > ask > allow */
  permission?: 'allow' | 'deny' | 'ask'
  /** text to add to the model's context (plain stdout of UserPromptSubmit/SessionStart, or `additionalContext`) */
  context?: string
  /** `continue: false`: end the turn */
  stop?: string
}

export const DEFAULT_HOOK_TIMEOUT_S = 60
const MAX_STREAM = 64 * 1024
const MAX_MESSAGE = 1000

/** Merge hook lists from several settings files (later files append; invalid entries dropped). */
export function mergeHooks(into: HooksConfig, add: unknown): HooksConfig {
  if (!add || typeof add !== 'object') return into
  for (const ev of HOOK_EVENTS) {
    const list = (add as any)[ev]
    if (!Array.isArray(list)) continue
    for (const m of list) {
      if (!m || typeof m !== 'object' || !Array.isArray(m.hooks)) continue
      const hooks = m.hooks.filter((h: any) => h && typeof h.command === 'string' && h.command.trim() && (h.type ?? 'command') === 'command')
      if (!hooks.length) continue
      ;(into[ev] ??= []).push({ ...(typeof m.matcher === 'string' ? { matcher: m.matcher } : {}), hooks })
    }
  }
  return into
}

export function hookCount(cfg: HooksConfig | undefined): number {
  return HOOK_EVENTS.reduce((n, ev) => n + (cfg?.[ev] ?? []).reduce((k, m) => k + m.hooks.length, 0), 0)
}

/** Does `matcher` select `subject`? Empty, missing or "*" matches everything; otherwise an anchored regex (bad regex = exact match). */
export function matches(matcher: string | undefined, subject: string | undefined): boolean {
  const m = matcher?.trim()
  if (!m || m === '*') return true
  if (subject === undefined) return false
  try {
    return new RegExp(`^(?:${m})$`).test(subject)
  } catch {
    return m === subject
  }
}

const STRIPPED_HOOK_ENV = new Set([
  'ODE_AGENT_TOKEN',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GITLAB_TOKEN',
  'DATABASE_URL',
  'REDIS_URL',
])
const STRIPPED_HOOK_ENV_RE = /(?:^(?:AWS_|SLACK_)|(?:_API_KEY|_AUTH_TOKEN|_SECRET|_SECRET_KEY|_PRIVATE_KEY|_ACCESS_TOKEN|_PASSWORD)$)/i

/** Env for hook commands: the agent's env without host/provider/cloud secrets, plus the project dir. */
export function hookEnv(cwd: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) {
    if (!STRIPPED_HOOK_ENV.has(k.toUpperCase()) && !STRIPPED_HOOK_ENV_RE.test(k)) env[k] = v
  }
  env.ODE_PROJECT_DIR = cwd
  env.CLAUDE_PROJECT_DIR = cwd
  return env
}

export interface ExecResult {
  exitCode: number | null
  stdout: string
  stderr: string
  durationMs: number
  timedOut: boolean
  aborted: boolean
  spawnError?: string
}

/** Run one command with `input` on stdin; kills the whole process group on timeout or abort. */
export function execHook(command: string, input: string, o: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal }): Promise<ExecResult> {
  const start = Date.now()
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false
    let done = false
    // BL-209: /bin/sh doesn't exist on Windows: use the command shell there (Git Bash, else PowerShell), no console window
    const win = process.platform === 'win32'
    const argv = win ? shellCommand(command) : { file: '/bin/sh', args: ['-c', command] }
    const child = spawn(argv.file, argv.args, { cwd: o.cwd, env: o.env ?? hookEnv(o.cwd), ...commandSpawnOptions(), stdio: ['pipe', 'pipe', 'pipe'] })
    const kill = (sig: NodeJS.Signals) => {
      if (win) return void (sig === 'SIGKILL' || !child.pid ? undefined : killCommandTree(child))
      try {
        if (child.pid) process.kill(-child.pid, sig)
      } catch {}
    }
    const stop = () => {
      kill('SIGTERM')
      setTimeout(() => kill('SIGKILL'), 1000).unref()
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, o.timeoutMs)
    const onAbort = () => {
      aborted = true
      stop()
    }
    if (o.signal?.aborted) onAbort()
    else o.signal?.addEventListener('abort', onAbort, { once: true })
    const finish = (exitCode: number | null, spawnError?: string) => {
      if (done) return
      done = true
      clearTimeout(timer)
      o.signal?.removeEventListener('abort', onAbort)
      resolve({ exitCode, stdout, stderr, durationMs: Date.now() - start, timedOut, aborted, ...(spawnError ? { spawnError } : {}) })
    }
    child.stdout.on('data', (d) => {
      if (stdout.length < MAX_STREAM) stdout += d.toString('utf8').slice(0, MAX_STREAM - stdout.length)
    })
    child.stderr.on('data', (d) => {
      if (stderr.length < MAX_STREAM) stderr += d.toString('utf8').slice(0, MAX_STREAM - stderr.length)
    })
    child.on('error', (e) => finish(null, e.message))
    child.on('close', (code, sig) => finish(code ?? (sig ? null : 0)))
    child.stdin.on('error', () => {}) // the hook may exit without reading stdin
    child.stdin.end(input)
  })
}

const clip = (s: string, n = MAX_MESSAGE) => {
  const t = s.trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function parseJson(stdout: string): any | undefined {
  const t = stdout.trim()
  if (!t.startsWith('{')) return undefined
  try {
    const v = JSON.parse(t)
    return v && typeof v === 'object' ? v : undefined
  } catch {
    return undefined
  }
}

export interface HookRunnerOptions {
  cwd: string
  sessionId: string
  /** JSONL log of every run (stdout/stderr tails included); off when unset */
  logFile?: string
  env?: NodeJS.ProcessEnv
}

export class HookRunner {
  constructor(
    readonly config: HooksConfig,
    private o: HookRunnerOptions,
  ) {}

  has(event: HookEvent): boolean {
    return !!this.config[event]?.length
  }

  /** hooks of `event` whose matcher selects `subject` (tool name or SessionStart source) */
  select(event: HookEvent, subject?: string): Array<{ matcher?: string; hook: HookCommand }> {
    const out: Array<{ matcher?: string; hook: HookCommand }> = []
    const seen = new Set<string>()
    for (const m of this.config[event] ?? []) {
      if (!matches(m.matcher, subject)) continue
      for (const hook of m.hooks) {
        // the same command listed twice (e.g. user + project settings) runs once; plugins are kept apart
        const key = `${hook.plugin ?? ''}\u0000${hook.command}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ matcher: m.matcher, hook })
      }
    }
    return out
  }

  /**
   * Run every matching hook of `event` in parallel with `payload` (plus the common fields) on stdin.
   * `onRun` sees each run as it finishes.
   */
  async run(
    event: HookEvent,
    payload: Record<string, unknown>,
    o: { subject?: string; toolCallId?: string; signal?: AbortSignal; permissionMode?: string } = {},
  ): Promise<HookDecision> {
    const selected = this.select(event, o.subject)
    const decision: HookDecision = { runs: [], blocked: false }
    if (!selected.length) return decision
    const input = JSON.stringify({
      session_id: this.o.sessionId,
      cwd: this.o.cwd,
      hook_event_name: event,
      ...(o.permissionMode ? { permission_mode: o.permissionMode } : {}),
      ...payload,
    })
    const env = hookEnv(this.o.cwd, this.o.env)
    const results = await Promise.all(
      selected.map(async ({ matcher, hook }) => {
        const timeoutMs = Math.max(0.1, hook.timeout ?? DEFAULT_HOOK_TIMEOUT_S) * 1000
        const r = await execHook(hook.command, input, { cwd: this.o.cwd, timeoutMs, env: hook.env ? { ...env, ...hook.env } : env, signal: o.signal })
        return { matcher, hook, r }
      }),
    )
    const reasons: string[] = []
    const contexts: string[] = []
    const perms: Array<'allow' | 'deny' | 'ask'> = []
    for (const { matcher, hook, r } of results) {
      const json = r.exitCode === 0 ? parseJson(r.stdout) : undefined
      const spec = json?.hookSpecificOutput ?? {}
      let outcome: HookOutcomeKind = 'ok'
      let message: string | undefined
      if (r.spawnError) {
        outcome = 'error'
        message = r.spawnError
      } else if (r.timedOut) {
        outcome = 'timeout'
        message = `timed out after ${Math.round((hook.timeout ?? DEFAULT_HOOK_TIMEOUT_S) * 10) / 10}s`
      } else if (r.aborted) {
        outcome = 'error'
        message = 'interrupted'
      } else if (r.exitCode === 2) {
        outcome = 'blocked'
        message = clip(r.stderr) || clip(r.stdout) || `${event} hook blocked (exit 2)`
      } else if (r.exitCode !== 0) {
        outcome = 'error'
        message = clip(r.stderr) || clip(r.stdout) || `exit code ${r.exitCode}`
      } else if (json) {
        const pd = spec.permissionDecision ?? (json.decision === 'approve' ? 'allow' : undefined)
        if (pd === 'allow' || pd === 'deny' || pd === 'ask') perms.push(pd)
        const why = spec.permissionDecisionReason ?? json.reason ?? json.stopReason
        if (json.decision === 'block' || pd === 'deny') {
          outcome = 'blocked'
          message = clip(String(why ?? `${event} hook blocked`))
        } else if (json.continue === false) {
          outcome = 'blocked'
          message = clip(String(json.stopReason ?? json.reason ?? 'stopped by hook'))
          decision.stop = message
        } else if (pd) message = `permission: ${pd}${why ? ` (${clip(String(why), 200)})` : ''}`
        const ctx = spec.additionalContext ?? json.additionalContext
        if (typeof ctx === 'string' && ctx.trim()) contexts.push(ctx.trim())
      } else if ((event === 'UserPromptSubmit' || event === 'SessionStart') && r.stdout.trim()) {
        contexts.push(r.stdout.trim().slice(0, 10_000))
        message ??= `added ${r.stdout.trim().split('\n').length} line(s) of context`
      }
      if (outcome === 'blocked' && message) reasons.push(message)
      const run: HookRun = {
        event,
        command: hook.command,
        ...(matcher ? { matcher } : {}),
        ...(event === 'PreToolUse' || event === 'PostToolUse' ? { toolName: o.subject } : {}),
        ...(o.toolCallId ? { toolCallId: o.toolCallId } : {}),
        ...(hook.plugin ? { plugin: hook.plugin } : {}),
        outcome,
        exitCode: r.exitCode,
        durationMs: r.durationMs,
        ...(message ? { message } : {}),
      }
      decision.runs.push(run)
      this.log(run, r)
    }
    if (reasons.length) {
      decision.blocked = true
      decision.reason = reasons.join('\n')
    }
    decision.permission = perms.includes('deny') ? 'deny' : perms.includes('ask') ? 'ask' : perms.includes('allow') ? 'allow' : undefined
    if (decision.permission === 'deny') decision.blocked = true
    if (contexts.length) decision.context = contexts.join('\n\n')
    return decision
  }

  private log(run: HookRun, r: ExecResult) {
    if (!this.o.logFile) return
    try {
      fs.mkdirSync(path.dirname(this.o.logFile), { recursive: true })
      const line = { at: new Date().toISOString(), sessionId: this.o.sessionId, cwd: this.o.cwd, ...run, stdout: r.stdout.slice(-2000), stderr: r.stderr.slice(-2000) }
      fs.appendFileSync(this.o.logFile, JSON.stringify(redactDeep(line)) + '\n', { mode: 0o600 })
    } catch {}
  }
}
