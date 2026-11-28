import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

const START_MARKER = '__ODE_AGENT_PATH_START__'
const END_MARKER = '__ODE_AGENT_PATH_END__'
const ALLOWED_SHELL_PREFIXES = ['/bin/', '/usr/bin/', '/usr/local/bin/', '/opt/homebrew/bin/', '/run/current-system/sw/bin/']

export interface ShellEnvDeps {
  platform?: NodeJS.Platform | string
  home?: string
  cwd?: () => string
  chdir?: (dir: string) => void
  env?: NodeJS.ProcessEnv
  exists?: (p: string) => boolean
  isExecutable?: (p: string) => boolean
  readDir?: (p: string) => string[]
  runShell?: (shell: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) => string
  timeoutMs?: number
}

const defaultIsExe = (p: string): boolean => {
  try {
    accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

const defaultReadDir = (p: string): string[] => {
  try {
    return readdirSync(p)
  } catch {
    return []
  }
}

const defaultRunShell = (shell: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): string =>
  execFileSync(shell, args, {
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 256 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  })

function compareNodeVersionDirs(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] ?? 0) - (pa[i] ?? 0)
    if (d !== 0) return d
  }
  return b.localeCompare(a)
}

function fallbackBinDirs(platform: string, home: string, exists: (p: string) => boolean, readDir: (p: string) => string[]): string[] {
  const candidates: string[] = []
  if (platform === 'darwin') {
    candidates.push('/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/local/sbin')
  } else if (platform === 'linux') {
    candidates.push('/usr/local/bin', '/snap/bin')
  }
  if (home) {
    candidates.push(
      join(home, '.local', 'bin'),
      join(home, '.cargo', 'bin'),
      join(home, '.bun', 'bin'),
      join(home, '.volta', 'bin'),
      join(home, '.fnm', 'current', 'bin'),
      ...(platform === 'darwin' ? [join(home, 'Library', 'pnpm')] : [join(home, '.local', 'share', 'pnpm')]),
    )
    const nvmRoot = join(home, '.nvm', 'versions', 'node')
    if (exists(nvmRoot)) {
      const versions = readDir(nvmRoot).sort(compareNodeVersionDirs)
      if (versions[0]) candidates.push(join(nvmRoot, versions[0], 'bin'))
    }
  }
  const existing = candidates.filter((p) => exists(p))
  const systemBins = platform === 'darwin'
    ? ['/Library/Apple/usr/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
    : ['/usr/bin', '/bin', '/usr/sbin', '/sbin']
  return [...existing, ...systemBins]
}

function pickLoginShell(platform: string, rawShell: string | undefined, isExe: (p: string) => boolean): string | undefined {
  if (platform === 'win32') return undefined
  const cand = rawShell?.trim()
  if (cand && ALLOWED_SHELL_PREFIXES.some((pre) => cand.startsWith(pre)) && isExe(cand)) return cand
  const defaults = platform === 'darwin' ? ['/bin/zsh', '/bin/bash', '/bin/sh'] : ['/bin/bash', '/usr/bin/zsh', '/bin/sh']
  return defaults.find((s) => isExe(s))
}

export function parseMarkedPath(stdout: string): string | undefined {
  const start = stdout.indexOf(START_MARKER)
  if (start < 0) return undefined
  const after = start + START_MARKER.length
  const end = stdout.indexOf(END_MARKER, after)
  if (end < 0) return undefined
  const val = stdout.slice(after, end).trim()
  return val || undefined
}

export function mergePathEntries(groups: ReadonlyArray<string | readonly string[] | undefined>, sep = delimiter): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const g of groups) {
    if (!g) continue
    const list = typeof g === 'string' ? g.split(sep) : g
    for (const raw of list) {
      const entry = raw.trim()
      if (!entry || seen.has(entry)) continue
      seen.add(entry)
      out.push(entry)
    }
  }
  return out.join(sep)
}

/**
 * Compute hydrated environment updates for GUI-launched desktop builds (Finder / Dock / Login Item):
 * - Probes login-shell `$PATH` (`-lc`) with a bounded timeout when on macOS/Linux.
 * - Appends deterministic Homebrew / `~/.local/bin` / `~/.nvm` / `~/.cargo/bin` fallbacks.
 * - Ensures a UTF-8 `LANG` fallback when GUI launch omits locale variables.
 */
export function resolveGuiShellEnv(deps: ShellEnvDeps = {}): { PATH?: string; LANG?: string; chdirTo?: string } {
  const platform = deps.platform ?? process.platform
  if (platform === 'win32') return {}
  const home = deps.home ?? homedir()
  const env = deps.env ?? process.env
  const exists = deps.exists ?? existsSync
  const isExe = deps.isExecutable ?? defaultIsExe
  const readDir = deps.readDir ?? defaultReadDir
  const runShell = deps.runShell ?? defaultRunShell
  const timeoutMs = deps.timeoutMs ?? 2_000

  let currentCwd = ''
  try {
    currentCwd = (deps.cwd ?? (() => process.cwd()))()
  } catch {
    currentCwd = '/'
  }
  const chdirTo = (currentCwd === '/' || currentCwd === '') && home ? home : undefined

  let shellPath: string | undefined
  const shell = pickLoginShell(platform, env.SHELL, isExe)
  if (shell) {
    try {
      const raw = runShell(
        shell,
        ['-lc', `printf "${START_MARKER}%s${END_MARKER}" "$PATH"`],
        { ...env, HOME: home || env.HOME, DISABLE_AUTO_UPDATE: 'true' },
        timeoutMs,
      )
      shellPath = parseMarkedPath(raw)
    } catch {
      shellPath = undefined
    }
  }

  const sep = platform === 'win32' ? ';' : ':'
  const mergedPath = mergePathEntries(
    [shellPath, env.PATH, fallbackBinDirs(platform, home, exists, readDir)],
    sep,
  )

  const hasUtf8 = /utf-?8/i.test(env.LC_ALL ?? '') || /utf-?8/i.test(env.LC_CTYPE ?? '') || /utf-?8/i.test(env.LANG ?? '')
  return {
    ...(mergedPath ? { PATH: mergedPath } : {}),
    ...(!hasUtf8 ? { LANG: 'en_US.UTF-8' } : {}),
    ...(chdirTo ? { chdirTo } : {}),
  }
}

/** Apply `resolveGuiShellEnv` once at main-process startup. */
export function hydrateGuiProcessEnv(deps: ShellEnvDeps = {}): void {
  const updates = resolveGuiShellEnv(deps)
  const env = deps.env ?? process.env
  if (updates.PATH) env.PATH = updates.PATH
  if (updates.LANG) env.LANG = updates.LANG
  if (updates.chdirTo) {
    try {
      ;(deps.chdir ?? process.chdir)(updates.chdirTo)
    } catch {}
  }
}
