import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { settingsFiles } from '../settings'
import { DEFAULT_HOOK_TIMEOUT_S, HOOK_EVENTS, mergeHooks, type HookEvent, type HookOutcomeKind, type HooksConfig } from './index'
import { readSettingsText, writeSettingsJson } from '../settings-text'

/** One configured hook command, with the settings file it came from. */
export interface HookEntry {
  event: HookEvent
  matcher?: string
  command: string
  timeoutS: number
  file: string
  scope: 'user' | 'project' | 'local'
}

/** One line of ~/.ode/logs/hooks.jsonl (output trimmed for display). */
export interface HookLogEntry {
  at: string
  sessionId?: string
  cwd?: string
  event: HookEvent
  command: string
  matcher?: string
  toolName?: string
  outcome: HookOutcomeKind
  exitCode: number | null
  durationMs: number
  message?: string
  stderr?: string
}

export interface HookStats {
  runs: number
  failures: number
  last?: HookLogEntry
}

export interface HookInventory {
  /** settings files that can hold hooks, in merge order */
  files: string[]
  hooks: HookEntry[]
  /** true when any settings file sets `disableAllHooks` */
  disabled: boolean
  disabledBy: string[]
}

const scopeOf = (f: string, home: string): HookEntry['scope'] =>
  f === path.join(home, '.ode', 'settings.json') ? 'user' : f.endsWith('settings.local.json') ? 'local' : 'project'

/** Configured hooks per file. Unreadable or invalid files are skipped (loadSettings reports those). */
export function listHooks(cwd: string, home = os.homedir()): HookInventory {
  const files = settingsFiles(cwd, home).filter((f) => !f.endsWith('.mcp.json'))
  const hooks: HookEntry[] = []
  const disabledBy: string[] = []
  for (const file of files) {
    let s: any
    try {
      s = JSON.parse(readSettingsText(file))
    } catch {
      continue
    }
    if (s?.disableAllHooks === true) disabledBy.push(file)
    const cfg: HooksConfig = mergeHooks({}, s?.hooks)
    for (const event of HOOK_EVENTS)
      for (const m of cfg[event] ?? [])
        for (const h of m.hooks)
          hooks.push({ event, ...(m.matcher ? { matcher: m.matcher } : {}), command: h.command, timeoutS: h.timeout ?? DEFAULT_HOOK_TIMEOUT_S, file, scope: scopeOf(file, home) })
  }
  return { files, hooks, disabled: disabledBy.length > 0, disabledBy }
}

const TAIL_BYTES = 512 * 1024

/** Most recent hook runs, newest first. Reads only the tail of the log; torn lines are skipped. */
export function readHookLog(file: string, o: { cwd?: string; limit?: number } = {}): HookLogEntry[] {
  let text: string
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const size = fs.fstatSync(fd).size
      const start = Math.max(0, size - TAIL_BYTES)
      const buf = Buffer.alloc(size - start)
      fs.readSync(fd, buf, 0, buf.length, start)
      text = buf.toString('utf8')
      if (start > 0) text = text.slice(text.indexOf('\n') + 1)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return []
  }
  const out: HookLogEntry[] = []
  const lines = text.split('\n')
  const limit = o.limit ?? 50
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    if (!lines[i].trim()) continue
    let r: any
    try {
      r = JSON.parse(lines[i])
    } catch {
      continue
    }
    if (!r || typeof r.command !== 'string' || typeof r.event !== 'string') continue
    if (o.cwd && r.cwd !== o.cwd) continue
    const stderr = typeof r.stderr === 'string' && r.stderr.trim() ? r.stderr.trim().slice(-500) : undefined
    out.push({
      at: String(r.at ?? ''),
      ...(r.sessionId ? { sessionId: r.sessionId } : {}),
      ...(r.cwd ? { cwd: r.cwd } : {}),
      event: r.event,
      command: r.command,
      ...(r.matcher ? { matcher: r.matcher } : {}),
      ...(r.toolName ? { toolName: r.toolName } : {}),
      outcome: r.outcome ?? 'ok',
      exitCode: r.exitCode ?? null,
      durationMs: Number(r.durationMs) || 0,
      ...(r.message ? { message: String(r.message) } : {}),
      ...(stderr ? { stderr } : {}),
    })
  }
  return out
}

/** Per-hook run stats keyed by `event + command` (see hookKey). `runs` must be newest first. */
export const hookKey = (h: { event: string; command: string }) => `${h.event}\u0000${h.command}`
export function hookStats(runs: HookLogEntry[]): Record<string, HookStats> {
  const by: Record<string, HookStats> = {}
  for (const r of runs) {
    const s = (by[hookKey(r)] ??= { runs: 0, failures: 0 })
    s.runs++
    if (r.outcome === 'error' || r.outcome === 'timeout') s.failures++
    s.last ??= r
  }
  return by
}

/** Set or clear `disableAllHooks` in the workspace's .ode/settings.local.json, keeping other keys. */
export function setWorkspaceHooksDisabled(cwd: string, disabled: boolean): string {
  const file = path.join(cwd, '.ode', 'settings.local.json')
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  if (disabled) s.disableAllHooks = true
  else delete s.disableAllHooks
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
  return file
}
