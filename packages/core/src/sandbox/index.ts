import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findOnPath } from '../git/path-lookup'
import { buildSeatbeltCommand, realOrPlannedPath } from './macos'
import { shellCommand } from './shell'
import { readSettingsText, writeSettingsJson } from '../settings-text'
export * from './macos'
export * from './shell'

/**
 * OS-level sandbox for the commands the agent runs (Bash, background jobs).
 * - `read-only`: the whole filesystem is read-only (a private, empty /tmp is writable and thrown away)
 * - `workspace-write`: the cwd (plus configured writable roots and the repo's git dir) is writable; `.ode/`,
 *   `.git/hooks` and `.git/config` stay read-only so a command can't change the agent's own settings or plant hooks
 * - `full`: no sandbox
 * with no `sandbox.mode` set anywhere, the default is `workspace-write` (network off) wherever the
 * sandbox works (Linux with bubblewrap, macOS with Seatbelt); it stays `full` where it can't run (no bwrap, user
 * namespaces off, Windows), and `defaultSandbox()` says why and how to fix it.
 * Network is off in both sandboxed modes unless `network: true`.
 * Linux uses bubblewrap; macOS uses sandbox-exec (Seatbelt); Windows has no sandbox: there, commands need approval
 * one by one in Auto too unless the user chose no sandbox (`SandboxResolution.unprotected`, `execApprovalFor()`).
 */
export type SandboxMode = 'read-only' | 'workspace-write' | 'full'
export type SandboxModeInput = SandboxMode | 'off'
export const SANDBOX_MODES: SandboxMode[] = ['read-only', 'workspace-write', 'full']

export interface SandboxSettings {
  mode?: SandboxMode
  /** allow network access inside the sandbox (default false) */
  network?: boolean
  /** extra writable folders in workspace-write mode (absolute or ~/…; user settings only) */
  writableRoots?: string[]
}

export interface SandboxPolicy {
  mode: SandboxMode
  network: boolean
  writableRoots: string[]
}

export type SandboxBackend = 'bubblewrap' | 'seatbelt' | 'none'

export interface SandboxSupport {
  available: boolean
  backend: SandboxBackend
  /** the helper binary */
  path?: string
  /** why it is unavailable */
  reason?: string
  /** how to fix it */
  fix?: string
  /** works on this platform but was never tested by us (macOS) */
  unverified?: boolean
}

export const NO_SANDBOX: SandboxPolicy = { mode: 'full', network: true, writableRoots: [] }

const RANK: Record<SandboxMode, number> = { full: 0, 'workspace-write': 1, 'read-only': 2 }

export function isSandboxMode(v: unknown): v is SandboxMode {
  return typeof v === 'string' && (SANDBOX_MODES as string[]).includes(v)
}

/** Normalizes `mode` inputs, accepting `'off'` as a clear alias for `'full'` (no sandbox). */
export function normalizeSandboxMode(v: unknown): SandboxMode | undefined {
  if (v === 'off') return 'full'
  return isSandboxMode(v) ? v : undefined
}

/** the stricter of two modes */
export function stricterMode(a: SandboxModeInput, b: SandboxModeInput): SandboxMode {
  const ma = a === 'off' ? 'full' : a
  const mb = b === 'off' ? 'full' : b
  return RANK[mb] > RANK[ma] ? mb : ma
}

/** only known keys with sane types; `writableRoots` only when `allowRoots` (user settings) */
export function cleanSandboxSettings(v: unknown, allowRoots: boolean): SandboxSettings {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const s = v as Record<string, unknown>
  const out: SandboxSettings = {}
  const m = normalizeSandboxMode(s.mode)
  if (m) out.mode = m
  if (typeof s.network === 'boolean') out.network = s.network
  if (allowRoots && Array.isArray(s.writableRoots)) out.writableRoots = s.writableRoots.filter((r): r is string => typeof r === 'string' && r.trim() !== '').slice(0, 32)
  return out
}

/**
 * Merge sandbox settings: the user's file sets the base; project files may only make it stricter (a cloned repo
 * must not be able to turn the sandbox off or switch the network on).
 */
export function mergeSandboxSettings(user: SandboxSettings | undefined, project: SandboxSettings[]): SandboxSettings | undefined {
  let out: SandboxSettings | undefined = user ? { ...user, ...(user.mode ? { mode: normalizeSandboxMode(user.mode) ?? user.mode } : {}) } : undefined
  for (const p of project) {
    const pm = normalizeSandboxMode(p.mode)
    // with no user mode the default applies, so a project's `full` / `off` must not switch that default off
    if (pm && (out?.mode !== undefined || pm !== 'full')) {
      out ??= {}
      out.mode = out.mode ? stricterMode(out.mode, pm) : pm
    }
    if (p.network === false) {
      out ??= {}
      out.network = false
    }
  }
  return out
}

/** `ODE_SANDBOX_DEFAULT=off` (or full / 0 / false): the user keeps the default off */
const sandboxDefaultOff = (env: NodeJS.ProcessEnv): boolean => ['off', 'full', '0', 'false'].includes(env.ODE_SANDBOX_DEFAULT?.trim().toLowerCase() ?? '')

/** what a sandbox mode left unset becomes on this machine, and why it is off when it is */
export interface SandboxDefault {
  mode: SandboxMode
  /** the default couldn't turn the sandbox on: why */
  reason?: string
  /** …and how to turn it on */
  fix?: string
}

/** where the effective mode came from */
export type SandboxSource = 'flag' | 'settings' | 'default'

/**
 * the default sandbox: workspace-write (network off) when the backend works and is verified, else off
 * with the reason. `ODE_SANDBOX_DEFAULT=off` keeps the old off default (CI images without user namespaces).
 * Without `support` (a library caller that never probed) the default is off.
 */
export function defaultSandbox(support: SandboxSupport | undefined, env: NodeJS.ProcessEnv = process.env): SandboxDefault {
  if (sandboxDefaultOff(env))
    return { mode: 'full', reason: `ODE_SANDBOX_DEFAULT=${env.ODE_SANDBOX_DEFAULT!.trim()} is set`, fix: 'Unset ODE_SANDBOX_DEFAULT, or pick a mode in Settings → Sandbox (/sandbox workspace-write --save).' }
  if (!support) return { mode: 'full', reason: 'the sandbox was not checked' }
  if (!support.available) return { mode: 'full', reason: support.reason ?? 'no OS sandbox here', ...(support.fix ? { fix: support.fix } : {}) }
  if (support.unverified)
    return {
      mode: 'full',
      reason: `${support.backend === 'seatbelt' ? 'the macOS Seatbelt sandbox' : 'this sandbox'} isn't verified yet, so it isn't on by default`,
      fix: 'Turn it on yourself in Settings → Sandbox (or /sandbox workspace-write --save).',
    }
  return { mode: 'workspace-write' }
}

export interface SandboxResolution {
  policy: SandboxPolicy
  source: SandboxSource
  /** what an unset mode becomes here (also when a flag or setting chose the mode) */
  default: SandboxDefault
  /**
   * a saved setting asked for a sandbox this machine can't start (Windows, no bubblewrap…). Instead of
   * failing every command, this run uses no sandbox and the caller must keep approvals on for commands
   * (`execApprovalReason()`). The saved setting is left alone; the UI offers the fix.
   */
  fallback?: SandboxFallback
  /**
   * Nobody chose to run without a sandbox, but this system has none at all (Windows): commands run with the user's
   * full access, so the caller must keep approvals on for commands, in Auto too (`execApprovalFor()`). Not set when
   * that was the user's choice (a saved `full`, a flag, `ODE_SANDBOX_DEFAULT=off`), nor where a sandbox exists
   * but can't start (Linux without bubblewrap: the default says how to fix it).
   */
  unprotected?: { reason: string }
}

export interface SandboxFallback {
  /** the mode that was asked for */
  from: SandboxMode
  /** why it can't run here */
  reason: string
  fix?: string
}

/** why commands must be approved one by one while a sandbox fallback is in force */
export function execApprovalReason(f: SandboxFallback): string {
  return `the ${f.from} sandbox you picked can't start here (${f.reason.replace(/[.\s]+$/, '')}), so commands run without it and need your approval`
}

/** why commands need approval one by one in this run, Auto included (a sandbox fallback, or no OS sandbox at all), or undefined */
export function execApprovalFor(r: Pick<SandboxResolution, 'fallback' | 'unprotected'>): string | undefined {
  if (r.fallback) return execApprovalReason(r.fallback)
  return r.unprotected ? `${r.unprotected.reason.replace(/[.\s]+$/, '')}, so each command needs your approval` : undefined
}

/** settings → policy plus where the mode came from (`override` = CLI flags / per-session pick, which beat settings) */
export function resolveSandbox(
  s: SandboxSettings | undefined,
  override: Partial<Omit<SandboxPolicy, 'mode'>> & { mode?: SandboxModeInput } = {},
  o: { home?: string; support?: SandboxSupport; env?: NodeJS.ProcessEnv } = {},
): SandboxResolution {
  const def = defaultSandbox(o.support, o.env)
  const overMode = normalizeSandboxMode(override.mode)
  const savedMode = normalizeSandboxMode(s?.mode)
  const source: SandboxSource = overMode ? 'flag' : savedMode ? 'settings' : 'default'
  const policy = resolveSandboxPolicy(s, { ...override, mode: overMode ?? savedMode ?? def.mode }, o.home)
  // a saved mode the machine can't run (e.g. workspace-write on Windows) made every command fail. Fall
  // back to no sandbox for this run, with approvals kept on by the caller. A CLI flag still fails closed: it was
  // asked for this run explicitly.
  if (source === 'settings' && policy.mode !== 'full' && o.support && !o.support.available)
    return {
      policy: { ...NO_SANDBOX },
      source,
      default: def,
      fallback: { from: policy.mode, reason: o.support.reason ?? 'no OS sandbox here', ...(o.support.fix ? { fix: o.support.fix } : {}) },
    }
  const none = source === 'default' && !sandboxDefaultOff(o.env ?? process.env) && o.support && !o.support.available && o.support.backend === 'none'
  return { policy, source, default: def, ...(none ? { unprotected: { reason: o.support!.reason ?? 'no OS sandbox here' } } : {}) }
}

/**
 * settings → policy (`override` = CLI flags / per-session pick, which beat settings). An unset mode is `full`
 * here; `resolveSandbox` applies the default.
 */
export function resolveSandboxPolicy(s: SandboxSettings | undefined, override: Partial<Omit<SandboxPolicy, 'mode'>> & { mode?: SandboxModeInput } = {}, home = os.homedir()): SandboxPolicy {
  const mode = normalizeSandboxMode(override.mode) ?? normalizeSandboxMode(s?.mode) ?? 'full'
  const network = override.network ?? s?.network ?? mode === 'full'
  const roots = (override.writableRoots ?? s?.writableRoots ?? [])
    .map((r) => (r === '~' ? home : r.startsWith('~/') ? path.join(home, r.slice(2)) : r))
    .filter((r) => path.isAbsolute(r))
    .map((r) => path.resolve(r))
  return { mode, network: mode === 'full' ? true : network, writableRoots: [...new Set(roots)] }
}

export function describeSandbox(p: Pick<SandboxPolicy, 'network' | 'writableRoots'> & { mode: SandboxModeInput }): string {
  if (p.mode === 'full' || p.mode === 'off') return 'off (commands run with full access)'
  const what = p.mode === 'read-only' ? 'read-only' : `workspace-write${p.writableRoots.length ? ` (+${p.writableRoots.length} folder${p.writableRoots.length === 1 ? '' : 's'})` : ''}`
  return `${what}, network ${p.network ? 'on' : 'off'}`
}

const probeCache = new Map<string, SandboxSupport>()

/** Is an OS sandbox usable here? Probes bubblewrap on Linux and sandbox-exec on macOS once per binary. */
export function detectSandbox(o: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; probe?: boolean } = {}): SandboxSupport {
  const env = o.env ?? process.env
  // ODE_SANDBOX_PLATFORM=win32 makes this machine look like Windows (no sandbox) for screenshots and
  // e2e tests on Linux. Explicit ODE_BWRAP_PATH without platform override tests bubblewrap behaviour anywhere.
  const platform = o.platform ?? (env.ODE_SANDBOX_PLATFORM === 'win32' ? 'win32' : env.ODE_BWRAP_PATH && path.isAbsolute(env.ODE_BWRAP_PATH) ? 'linux' : process.platform)
  if (platform === 'linux') {
    const bin = env.ODE_BWRAP_PATH && path.isAbsolute(env.ODE_BWRAP_PATH) ? env.ODE_BWRAP_PATH : findOnPath('bwrap', env, platform)
    if (!bin)
      return {
        available: false,
        backend: 'bubblewrap',
        reason: 'bubblewrap (bwrap) is not installed',
        fix: 'Install it: sudo apt install bubblewrap · sudo dnf install bubblewrap · sudo pacman -S bubblewrap',
      }
    if (o.probe === false) return { available: true, backend: 'bubblewrap', path: bin }
    const hit = probeCache.get(bin)
    if (hit) return hit
    const r = spawnSync(bin, ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', '--unshare-pid', '--die-with-parent', '--', 'true'], { timeout: 5000, encoding: 'utf8' })
    const support: SandboxSupport =
      r.status === 0
        ? { available: true, backend: 'bubblewrap', path: bin }
        : {
            available: false,
            backend: 'bubblewrap',
            path: bin,
            reason: `bubblewrap can't create a sandbox here: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n')[0]}`,
            fix: 'Unprivileged user namespaces may be off (sysctl kernel.unprivileged_userns_clone=1, or an AppArmor profile for bwrap on Ubuntu 24.04+); inside Docker, run with --security-opt seccomp=unconfined.',
          }
    probeCache.set(bin, support)
    return support
  }
  if (platform === 'darwin') {
    const bin = '/usr/bin/sandbox-exec'
    if (!fs.existsSync(bin)) return { available: false, backend: 'seatbelt', reason: 'sandbox-exec was not found', fix: 'macOS ships /usr/bin/sandbox-exec; check the system install.' }
    if (o.probe === false) return { available: true, backend: 'seatbelt', path: bin }
    const key = `seatbelt:${bin}`
    const hit = probeCache.get(key)
    if (hit) return hit
    const r = spawnSync(bin, ['-p', '(version 1)\n(deny default)\n(allow process-exec process-fork signal sysctl-read mach-lookup ipc-posix-shm pseudo-tty iokit-open)\n(allow file-read*)', '/usr/bin/true'], { timeout: 5000, encoding: 'utf8' })
    const support: SandboxSupport =
      r.status === 0
        ? { available: true, backend: 'seatbelt', path: bin }
        : {
            available: false,
            backend: 'seatbelt',
            path: bin,
            reason: `sandbox-exec can't create a sandbox here: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n')[0]}`,
            fix: 'Check macOS Seatbelt permissions or run outside nested sandboxes (/sandbox full).',
          }
    probeCache.set(key, support)
    return support
  }
  // the desktop shows these to the user (translated by matching the text), so name the UI's words: the
  // mode is called "Off" there (`full` in settings and the CLI)
  if (platform === 'win32')
    return {
      available: false,
      backend: 'none',
      reason: 'Windows has no OS sandbox for the agent yet',
      fix: 'Keep the sandbox Off (/sandbox full): approvals still apply, and the agent asks before each command unless you allowed it. For a real sandbox, run the Open Ode Agent CLI inside WSL2 (Linux), where bubblewrap works.',
    }
  return { available: false, backend: 'none', reason: `no OS sandbox on ${platform} yet`, fix: 'Keep the sandbox Off (/sandbox full): approvals still apply.' }
}

/** @internal tests */
export function clearSandboxProbeCache() {
  probeCache.clear()
}

/** the git dir a command must be able to write for `git add/commit` to work (worktrees keep it outside the cwd) */
export function gitDirsFor(cwd: string): { gitDir?: string; commonDir?: string } {
  let dir = path.resolve(cwd)
  for (;;) {
    const dot = path.join(dir, '.git')
    try {
      const st = fs.statSync(dot)
      if (st.isDirectory()) return { gitDir: dot, commonDir: dot }
      if (st.isFile()) {
        const m = /^gitdir:\s*(.+)\s*$/m.exec(fs.readFileSync(dot, 'utf8'))
        if (!m) return {}
        const gitDir = path.resolve(dir, m[1]!.trim())
        let commonDir = gitDir
        try {
          commonDir = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim())
        } catch {}
        return { gitDir, commonDir }
      }
    } catch {}
    const up = path.dirname(dir)
    if (up === dir) return {}
    dir = up
  }
}

const inside = (root: string, p: string) => {
  const rel = path.relative(root, p)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

const realOf = (p: string) => {
  try {
    return fs.realpathSync(p)
  } catch {
    return undefined
  }
}

const realOrPlanned = realOrPlannedPath

/** writable folders and the read-only spots carved out of them, for workspace-write */
export function sandboxLayout(policy: SandboxPolicy, cwd: string): { writable: string[]; protect: string[] } {
  if (policy.mode !== 'workspace-write') return { writable: [], protect: [] }
  const writable: string[] = []
  const add = (p?: string) => {
    const r = p && realOf(p)
    if (r && fs.statSync(r).isDirectory() && !writable.some((w) => inside(w, r))) {
      for (let i = writable.length - 1; i >= 0; i--) if (inside(r, writable[i]!)) writable.splice(i, 1)
      writable.push(r)
    }
  }
  add(cwd)
  for (const r of policy.writableRoots) add(r)
  const git = gitDirsFor(cwd)
  add(git.commonDir)
  add(git.gitDir)
  const protect = new Set<string>()
  for (const w of writable) for (const sub of ['.ode', '.git/hooks', '.git/config']) {
    const p = realOrPlanned(path.join(w, sub))
    if (p && inside(w, p)) protect.add(p)
  }
  for (const gd of [git.commonDir, git.gitDir]) {
    if (!gd) continue
    for (const sub of ['hooks', 'config']) {
      const p = realOrPlanned(path.join(gd, sub))
      if (p) protect.add(p)
    }
  }
  return { writable, protect: [...protect] }
}

/**
 * The argv that runs `bash -c command` under `policy`. `full` returns plain bash. Throws when a sandboxed mode
 * is asked for but no sandbox is available (fail closed).
 */
/** `chdir`: the folder the command starts in when not `cwd` (the sandbox layout still comes from `cwd`) */
export function sandboxedCommand(
  command: string,
  policy: Omit<SandboxPolicy, 'mode'> & { mode: SandboxModeInput },
  o: { cwd: string; chdir?: string; support?: SandboxSupport; shell?: string; env?: NodeJS.ProcessEnv },
): { file: string; args: string[] } {
  const canonical: SandboxPolicy = { ...policy, mode: normalizeSandboxMode(policy.mode) ?? 'full' }
  // Windows has no `bash` on PATH by default; find Git Bash or fall back to PowerShell
  if (canonical.mode === 'full' && !o.shell) return shellCommand(command)
  const shell = o.shell ?? 'bash'
  if (canonical.mode === 'full') return { file: shell, args: ['-c', command] }
  const support = o.support ?? detectSandbox()
  if (!support.available || !support.path) throw new SandboxUnavailableError(support)
  const { writable, protect } = sandboxLayout(canonical, o.cwd)
  if (support.backend === 'seatbelt') {
    return buildSeatbeltCommand({ bin: support.path, shell, command, policy: canonical, writable, protect, env: o.env })
  }
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp']
  // the private /tmp would hide a workspace that lives under /tmp: show it again (read-only unless writable below)
  const cwd = path.resolve(o.cwd)
  if (cwd === '/tmp' || cwd.startsWith('/tmp/')) args.push('--ro-bind', cwd, cwd)
  for (const w of writable) args.push('--bind', w, w)
  for (const p of protect) {
    if (fs.existsSync(p)) args.push('--ro-bind', p, p)
    // (in a git worktree `.git` is a file, so there is no `.git/hooks` folder to cover there)
    else if ((p.endsWith(`${path.sep}.ode`) || p.endsWith(`${path.sep}hooks`)) && isDir(path.dirname(p))) {
      const dirMount = `${p}/`
      args.push('--tmpfs', dirMount, '--remount-ro', dirMount)
    }
  }
  // a TMPDIR outside the private /tmp and the writable folders (e.g. /tmp/xyz, which the tmpfs hides, or a
  // read-only /var/tmp/...) would make mktemp & co. fail inside the sandbox: point it at the private /tmp instead
  const tmp = (o.env ?? process.env).TMPDIR
  if (tmp && path.isAbsolute(tmp)) {
    const t = path.resolve(tmp)
    if (t !== '/tmp' && !writable.some((w) => inside(w, t))) args.push('--setenv', 'TMPDIR', '/tmp')
  }
  if (!canonical.network) args.push('--unshare-net')
  args.push('--unshare-pid', '--die-with-parent', '--new-session', '--chdir', o.chdir ? path.resolve(o.chdir) : cwd, '--', shell, '-c', command)
  return { file: support.path, args }
}

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

export class SandboxUnavailableError extends Error {
  constructor(readonly support: SandboxSupport) {
    super(`The command was not run: the sandbox is on but ${support.reason ?? 'unavailable'}.${support.fix ? ` ${support.fix}` : ''}${/\/sandbox full/.test(support.fix ?? '') ? '' : ' (Or switch the sandbox off with /sandbox full.)'}`)
    this.name = 'SandboxUnavailableError'
  }
}

/** output that looks like the sandbox got in the way */
export function looksSandboxBlocked(output: string, policy: Pick<SandboxPolicy, 'network'> & { mode: SandboxModeInput }): boolean {
  if (policy.mode === 'full' || policy.mode === 'off') return false
  if (/Read-only file system|EROFS|Operation not permitted/i.test(output)) return true
  if (!policy.network && /Could not resolve host|Temporary failure in name resolution|Network is unreachable|getaddrinfo (?:EAI_AGAIN|ENOTFOUND)|ENETUNREACH|Name or service not known|Failed to connect/i.test(output)) return true
  return false
}

export function sandboxHint(policy: SandboxPolicy): string {
  return `[sandbox: ${describeSandbox(policy)}. If the sandbox blocked this command, run it again with outside_sandbox set to a one-line reason; the user is asked first.]`
}

/**
 * Save `mode` / `network` into a settings file (the user's ~/.ode/settings.json); other keys, including
 * `writableRoots`, are kept. Returns the file's sandbox settings after the change.
 */
export function saveSandboxSettings(file: string, patch: { mode?: SandboxModeInput | null; network?: boolean }): SandboxSettings {
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  const norm = patch.mode === undefined || patch.mode === null ? patch.mode : normalizeSandboxMode(patch.mode)
  if (patch.mode !== undefined && patch.mode !== null && !norm) throw new Error(`sandbox mode must be one of ${SANDBOX_MODES.join(', ')}`)
  if (patch.network !== undefined && typeof patch.network !== 'boolean') throw new Error('network must be true or false')
  const cur: SandboxSettings = { ...cleanSandboxSettings(s.sandbox, true), ...(norm ? { mode: norm } : {}), ...(patch.network !== undefined ? { network: patch.network } : {}) }
  // null: forget the choice so the machine's default applies again
  if (patch.mode === null) delete cur.mode
  s.sandbox = cur
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
  return cur
}
