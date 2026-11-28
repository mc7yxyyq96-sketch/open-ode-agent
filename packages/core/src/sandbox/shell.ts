import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { findOnPath } from '../git/path-lookup'

/**
 * BL-209: the shell the Bash tool (and background jobs) run commands with.
 * - Linux / macOS: `bash` from PATH, as before.
 * - Windows: there is no `bash` on PATH on a stock install, and `C:\Windows\System32\bash.exe` is the WSL
 *   launcher (runs in a different Linux filesystem), so look for Git for Windows' bash first: `ODE_SHELL`
 *   (an absolute path to a bash.exe), then next to `git` on PATH, then the usual install folders. Without Git Bash,
 *   fall back to Windows PowerShell so commands at least run (the system prompt tells the model which shell it has).
 */
export type ShellKind = 'bash' | 'powershell'

export interface ShellInfo {
  kind: ShellKind
  file: string
  /** argv before the command */
  args: string[]
}

type Deps = { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; exists?: (p: string) => boolean; which?: (bin: string) => string | undefined }

const isFile = (p: string) => {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

/** the WSL launchers, which run commands in a separate Linux, not in this Windows folder */
const isWslLauncher = (p: string) => /[\\/](?:system32|sysnative|windowsapps)[\\/]bash\.exe$/i.test(p)

/** where Git for Windows keeps bash.exe, given where its git.exe is (cmd\git.exe, bin\git.exe or mingw64\bin\git.exe) */
export function gitBashCandidates(gitExe: string): string[] {
  const w = path.win32
  const dir = w.dirname(gitExe)
  const root = /[\\/]mingw(?:32|64)[\\/]bin$/i.test(dir) ? w.dirname(w.dirname(dir)) : w.dirname(dir)
  return [w.join(root, 'bin', 'bash.exe'), w.join(root, 'usr', 'bin', 'bash.exe')]
}

/** Find the shell for this platform. Pure apart from `exists` and the PATH lookup; tests pass `platform` and `exists`. */
export function findShell(o: Deps = {}): ShellInfo {
  const env = o.env ?? process.env
  const platform = o.platform ?? process.platform
  if (platform !== 'win32') return { kind: 'bash', file: 'bash', args: ['-c'] }
  const exists = o.exists ?? isFile
  const which = o.which ?? ((bin: string) => findOnPath(bin, env, platform))
  const w = path.win32
  const tries: string[] = []
  const forced = env.ODE_SHELL?.trim()
  if (forced && w.isAbsolute(forced) && /bash(?:\.exe)?$/i.test(forced)) tries.push(forced)
  const git = which('git')
  if (git) tries.push(...gitBashCandidates(git))
  for (const base of [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)'], env.LOCALAPPDATA && w.join(env.LOCALAPPDATA, 'Programs')])
    if (base && w.isAbsolute(base)) tries.push(w.join(base, 'Git', 'bin', 'bash.exe'))
  if (env.USERPROFILE && w.isAbsolute(env.USERPROFILE)) tries.push(w.join(env.USERPROFILE, 'scoop', 'apps', 'git', 'current', 'bin', 'bash.exe'))
  for (const p of tries) if (!isWslLauncher(p) && exists(p)) return { kind: 'bash', file: p, args: ['-c'] }
  const onPath = which('bash')
  if (onPath && !isWslLauncher(onPath)) return { kind: 'bash', file: onPath, args: ['-c'] }
  const root = env.SystemRoot ?? env.windir ?? 'C:\\Windows'
  const ps = w.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return { kind: 'powershell', file: exists(ps) ? ps : 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'] }
}

let cached: ShellInfo | undefined

/** the shell for this process (looked up once) */
export function currentShell(): ShellInfo {
  return (cached ??= findShell())
}

/** @internal tests */
export function setShellForTests(s: ShellInfo | undefined) {
  cached = s
}

/** argv that runs `command` with this machine's shell (no sandbox) */
export function shellCommand(command: string, shell: ShellInfo = currentShell()): { file: string; args: string[] } {
  return { file: shell.file, args: [...shell.args, command] }
}

/** one line for the model's <env> block on Windows, where the shell isn't obvious */
export function shellPromptLine(shell: ShellInfo = currentShell(), platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== 'win32') return undefined
  return shell.kind === 'bash'
    ? 'shell: Git Bash (bash on Windows; use forward slashes or quote Windows paths, e.g. "C:/Users/me")'
    : 'shell: Windows PowerShell (no bash on this machine: Bash commands run in PowerShell, so write PowerShell syntax)'
}

/**
 * BL-211: the first sentence of the Bash tool's description, naming the shell commands really run in. On Windows
 * without Git Bash that is PowerShell, so the model must not write bash syntax (Windows PowerShell 5.1 has no `&&`).
 */
export function bashShellSentence(shell: ShellInfo = currentShell(), platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return 'Run a shell command in the workspace with bash.'
  if (shell.kind === 'bash') return 'Run a shell command in the workspace with Git Bash (bash on Windows; use forward slashes or quote Windows paths, e.g. "C:/Users/me").'
  return (
    'Run a command in the workspace with Windows PowerShell: this machine has no bash, so write PowerShell, not bash ' +
    '(Get-ChildItem not ls -la, $env:NAME not $NAME, separate commands with ";" because Windows PowerShell 5.1 has no "&&").'
  )
}

/**
 * BL-209: spawn options for a command's process. POSIX: its own process group (so a timeout kills the whole
 * tree). Windows: `detached` would open a console window per command, so stay attached and hide the window.
 */
export function commandSpawnOptions(platform: NodeJS.Platform = process.platform): { detached: boolean; windowsHide: boolean } {
  return { detached: platform !== 'win32', windowsHide: true }
}

type KillDeps = {
  platform?: NodeJS.Platform
  /** start `taskkill` (tests pass a fake) */
  spawn?: (file: string, args: string[]) => { on(ev: 'error', cb: (e: Error) => void): unknown }
  /** process.kill (tests pass a fake) */
  kill?: (pid: number, sig: NodeJS.Signals) => void
}

/**
 * BL-211: stop a process and everything it started.
 * - POSIX: signal its process group (it must have been spawned with `detached: true`), else just the pid.
 * - Windows: there are no process groups or POSIX signals, and `process.kill(pid)` only ends the top process
 *   (a `pnpm dev` under it keeps running), so use `taskkill /pid <pid> /T /F`. It is always forced: console
 *   programs ignore the polite close that taskkill sends without /F. If taskkill can't start, end the pid itself.
 * Returns what it did ('gone' when the process had already exited).
 */
export function killProcessTree(pid: number | undefined, sig: NodeJS.Signals = 'SIGKILL', d: KillDeps = {}): 'none' | 'taskkill' | 'group' | 'pid' | 'gone' {
  if (!pid) return 'none'
  const platform = d.platform ?? process.platform
  const kill = d.kill ?? ((p: number, s: NodeJS.Signals) => void process.kill(p, s))
  const one = (): 'pid' | 'gone' => {
    try {
      kill(pid, sig)
      return 'pid'
    } catch {
      return 'gone'
    }
  }
  if (platform === 'win32') {
    const run = d.spawn ?? ((file: string, args: string[]) => spawn(file, args, { stdio: 'ignore', windowsHide: true }))
    try {
      run('taskkill', ['/pid', String(pid), '/T', '/F']).on('error', () => void one())
      return 'taskkill'
    } catch {
      return one()
    }
  }
  try {
    kill(-pid, sig)
    return 'group'
  } catch {
    return one()
  }
}

/** kill a command and its children (POSIX process group; Windows `taskkill /T /F`) */
export function killCommandTree(child: { pid?: number; kill(sig?: NodeJS.Signals): boolean }, platform: NodeJS.Platform = process.platform) {
  if (!child.pid) {
    try {
      child.kill('SIGKILL')
    } catch {}
    return
  }
  killProcessTree(child.pid, 'SIGKILL', {
    platform,
    kill: (pid, sig) => {
      // the pid fallback goes through the ChildProcess so Node marks it killed
      if (pid === child.pid) child.kill(sig)
      else process.kill(pid, sig)
    },
  })
}
