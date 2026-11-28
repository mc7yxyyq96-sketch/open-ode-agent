/**
 * BL-072c: the Language servers page — which servers are known, which one a folder would use (and where it was
 * found), what runs right now, recent start failures and the auto-diagnostics switch with where its value comes from.
 * Read only; nothing is started here.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { autoDiagnosticsLevelFromEnv, settingsFiles } from '../settings'
import type { LspPool } from './pool'
import { resolveServer, type LspServerSpec } from './servers'
import { readSettingsText, writeSettingsJson } from '../settings-text'

export type LspFoundFrom = 'project' | 'path' | 'override'

export interface LspServerInfo {
  id: string
  name: string
  /** file extensions it handles */
  extensions: string[]
  /** found = would start for this folder; missing = not installed; off = turned off by env */
  state: 'found' | 'missing' | 'off'
  /** the binary (found only) */
  command?: string
  /** BL-256: its arguments (found only) */
  args?: string[]
  from?: LspFoundFrom
  install: string
  /** what the Diagnostics tool suggests running instead when it is missing */
  fallback?: string
}

export interface LspRunningInfo {
  id: string
  name: string
  root: string
  pid?: number
  startedAt: string
  lastUsed: string
  openFiles: number
  errors: number
  warnings: number
}

export type AutoDiagnosticsSource = 'env' | 'project' | 'user' | 'default'

export interface AutoDiagnosticsState {
  on: boolean
  /** where `on` comes from: env ODE_AUTO_DIAGNOSTICS beats the project's settings, which beat the user's */
  source: AutoDiagnosticsSource
  /** the value saved in ~/.ode/settings.json (what the switch writes) */
  user?: boolean
  /** the project settings file that decides it (source = project) */
  file?: string
  /** BL-072e: what it reports — 'errors' (default) or 'warnings' (errors and warnings) */
  level: 'errors' | 'warnings'
  /** where `level` comes from (same order: env ODE_AUTO_DIAGNOSTICS_LEVEL, project, user, default) */
  levelSource: AutoDiagnosticsSource
  /** the level saved in ~/.ode/settings.json */
  userLevel?: 'errors' | 'warnings'
  /** the project settings file that decides the level (levelSource = project) */
  levelFile?: string
}

export interface LspStatus {
  cwd?: string
  servers: LspServerInfo[]
  running: LspRunningInfo[]
  starting: Array<{ id: string; name: string; root: string; since: string }>
  failed: Array<{ id: string; name: string; root: string; error: string; at: string; /** BL-256: the server's last stderr lines */ log?: string }>
  /** a running server stops after this long without requests */
  idleMs: number
  /** ODE_LSP=off turns every server off */
  allOff: boolean
  autoDiagnostics: AutoDiagnosticsState
}

const iso = (ms: number) => new Date(ms).toISOString()

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const s = JSON.parse(readSettingsText(file))
    return s && typeof s === 'object' && !Array.isArray(s) ? s : undefined
  } catch {
    return undefined
  }
}
function readBool(file: string): boolean | undefined {
  const s = readJson(file)
  return s && typeof s.autoDiagnostics === 'boolean' ? s.autoDiagnostics : undefined
}
function readLevel(file: string): 'errors' | 'warnings' | undefined {
  const v = readJson(file)?.autoDiagnosticsLevel
  return v === 'errors' || v === 'warnings' ? v : undefined
}

/** BL-072e: the level and the setting that decides it */
function levelState(cwd: string | undefined, files: string[], env: NodeJS.ProcessEnv): Pick<AutoDiagnosticsState, 'level' | 'levelSource' | 'userLevel' | 'levelFile'> {
  const userLevel = readLevel(files[0]!)
  const base = userLevel ? { userLevel } : {}
  const e = autoDiagnosticsLevelFromEnv(env)
  if (e) return { level: e, levelSource: 'env', ...base }
  if (cwd) {
    for (const f of files.slice(1).reverse()) {
      if (f.endsWith('.mcp.json') || path.resolve(f) === path.resolve(files[0]!)) continue
      const v = readLevel(f)
      if (v) return { level: v, levelSource: 'project', levelFile: f, ...base }
    }
  }
  if (userLevel) return { level: userLevel, levelSource: 'user', userLevel }
  return { level: 'errors', levelSource: 'default' }
}

/** BL-072c: whether edits get a language-server check, and which setting decides it (same rules as autoDiagnosticsOn) */
export function autoDiagnosticsState(
  cwd: string | undefined,
  home = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): AutoDiagnosticsState {
  const files = settingsFiles(cwd ?? home, home)
  const user = readBool(files[0]!)
  const e = env.ODE_AUTO_DIAGNOSTICS?.trim().toLowerCase()
  const base = { ...(user === undefined ? {} : { user }), ...levelState(cwd, files, env) }
  if (e === '1' || e === 'true' || e === 'on') return { on: true, source: 'env', ...base }
  if (e === '0' || e === 'false' || e === 'off') return { on: false, source: 'env', ...base }
  if (cwd) {
    for (const f of files.slice(1).reverse()) {
      if (f.endsWith('.mcp.json') || path.resolve(f) === path.resolve(files[0]!)) continue
      const v = readBool(f)
      if (v !== undefined) return { on: v, source: 'project', file: f, ...base }
    }
  }
  if (user !== undefined) return { on: user, source: 'user', ...base }
  return { on: true, source: 'default', ...base }
}

/** where a resolved binary came from */
export function lspFoundFrom(spec: LspServerSpec, command: string, env: NodeJS.ProcessEnv): LspFoundFrom {
  if (env[`ODE_LSP_${spec.id.toUpperCase()}`]?.trim()) return 'override'
  return command.split(/[\\/]/).includes('node_modules') ? 'project' : 'path'
}

export function lspStatus(o: { pool: LspPool; cwd?: string; home?: string; env?: NodeJS.ProcessEnv; now?: number }): LspStatus {
  const env = o.env ?? process.env
  const root = o.cwd ?? o.home ?? os.homedir()
  const servers = o.pool.specs.map((spec): LspServerInfo => {
    const r = resolveServer(spec, root, env)
    const base = {
      id: spec.id,
      name: spec.name,
      extensions: spec.extensions,
      install: spec.install,
      ...(spec.fallback ? { fallback: spec.fallback } : {}),
    }
    if ('missing' in r) return { ...base, state: r.disabled ? 'off' : 'missing' }
    return { ...base, state: 'found', command: r.command, ...(r.args.length ? { args: r.args } : {}), from: lspFoundFrom(spec, r.command, env) }
  })
  const d = o.pool.details(o.now)
  const nameOf = (id: string) => o.pool.specs.find((s) => s.id === id)?.name ?? id
  // this folder's servers first, then the rest by most recent use
  const here = (r: string) => (o.cwd && path.resolve(r) === path.resolve(o.cwd) ? 0 : 1)
  return {
    ...(o.cwd ? { cwd: o.cwd } : {}),
    servers,
    running: d.running
      .sort((a, b) => here(a.root) - here(b.root) || b.lastUsed - a.lastUsed)
      .map((x) => ({
        id: x.id,
        name: x.name,
        root: x.root,
        ...(x.pid ? { pid: x.pid } : {}),
        startedAt: iso(x.startedAt),
        lastUsed: iso(x.lastUsed),
        openFiles: x.openFiles,
        errors: x.errors,
        warnings: x.warnings,
      })),
    starting: d.starting.map((x) => ({ id: x.id, name: x.name, root: x.root, since: iso(x.since) })),
    failed: d.failed.map((x) => ({ id: x.id, name: nameOf(x.id), root: x.root, error: x.error, at: iso(x.at), ...(x.log ? { log: x.log } : {}) })),
    idleMs: d.idleMs,
    allOff: env.ODE_LSP?.trim() === 'off',
    autoDiagnostics: autoDiagnosticsState(o.cwd, o.home, env),
  }
}

/** BL-072c: save `autoDiagnostics` in the user's ~/.ode/settings.json (other keys kept) */
export function saveAutoDiagnostics(home: string, on: boolean): void {
  if (typeof on !== 'boolean') throw new Error('autoDiagnostics must be true or false')
  saveUserKey(home, 'autoDiagnostics', on)
}

/** BL-072e: save `autoDiagnosticsLevel` ('errors' | 'warnings') in the user's ~/.ode/settings.json (other keys kept) */
export function saveAutoDiagnosticsLevel(home: string, level: 'errors' | 'warnings'): void {
  if (level !== 'errors' && level !== 'warnings') throw new Error("autoDiagnosticsLevel must be 'errors' or 'warnings'")
  saveUserKey(home, 'autoDiagnosticsLevel', level)
}

function saveUserKey(home: string, key: string, value: unknown): void {
  const file = path.join(home, '.ode', 'settings.json')
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  s[key] = value
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
}
