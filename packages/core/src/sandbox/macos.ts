import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SandboxPolicy } from './index'

const realOf = (p: string): string | undefined => {
  try {
    return fs.realpathSync(p)
  } catch {
    return undefined
  }
}

/** Resolve canonical path even when leaf directories do not exist yet, preventing symlink/mkdir Seatbelt bypasses. */
export function realOrPlannedPath(p: string): string | undefined {
  const abs = path.resolve(p)
  const r = realOf(abs)
  if (r) return r
  const tail: string[] = []
  let cur = abs
  for (;;) {
    const parent = path.dirname(cur)
    if (parent === cur) return undefined
    tail.unshift(path.basename(cur))
    cur = parent
    const base = realOf(cur)
    if (base) return path.join(base, ...tail)
  }
}

/**
 * Host macOS application state & updater cache directories that sandboxed commands must NEVER modify,
 * even if `cwd` or `writableRoots` covers `$HOME` or `~/Library`:
 * - `~/Library/Application Support/Ode Agent`: protects `update.json` (`feedUrl`), `app-lock.json`, `connection-keys.json`, Electron storage
 * - `~/Library/Caches/ode-agent-updater`: protects staged `.app` bundles, `.zip` downloads, and detached `install.sh` swap helpers
 */
export const MACOS_HOST_PROTECTED_SUBPATHS = [
  path.join('Library', 'Application Support', 'Ode Agent'),
  path.join('Library', 'Caches', 'ode-agent-updater'),
] as const

export function macosHostProtectedPaths(homeDir: string): string[] {
  const out = new Set<string>()
  for (const sub of MACOS_HOST_PROTECTED_SUBPATHS) {
    const raw = path.join(homeDir, sub)
    const canonical = realOrPlannedPath(raw)
    if (canonical) out.add(canonical)
    const parentCanonical = realOrPlannedPath(path.dirname(raw))
    if (parentCanonical) out.add(path.join(parentCanonical, path.basename(raw)))
  }
  return [...out]
}

/** Seatbelt profile (macOS). Paths come in as -D parameters, so nothing is spliced into the profile text. */
export function seatbeltProfile(
  policy: SandboxPolicy,
  writableCount: number,
  protectCount: number,
  o: { sensitiveReadCount?: number; hostProtectCount?: number; hasIsolatedTmp?: boolean } = {},
): string {
  const tmpAllow =
    policy.mode === 'read-only'
      ? o.hasIsolatedTmp
        ? ' (subpath (param "TMP_DIR"))'
        : ''
      : `${o.hasIsolatedTmp ? ' (subpath (param "TMP_DIR"))' : ' (subpath "/private/var/folders")'} (subpath "/private/tmp")`
  const lines = [
    '(version 1)',
    '(deny default)',
    '(allow process-exec process-fork signal sysctl-read mach-lookup ipc-posix-shm pseudo-tty iokit-open)',
    '(allow file-read*)',
    '(deny file-read* (regex #"^/Users/[^/]+/\\.(ssh|aws|gnupg)(/|$)") (regex #"^/var/root/\\.(ssh|aws|gnupg)(/|$)"))',
    ...(o.sensitiveReadCount ? [`(deny file-read* ${Array.from({ length: o.sensitiveReadCount }, (_, i) => `(subpath (param "SENSITIVE_READ_${i}"))`).join(' ')})`] : []),
    `(allow file-write* (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/")${tmpAllow})`,
    '(allow file-ioctl (literal "/dev/tty"))',
  ]
  if (policy.mode === 'workspace-write' && writableCount) {
    lines.push(`(allow file-write* ${Array.from({ length: writableCount }, (_, i) => `(subpath (param "WRITABLE_ROOT_${i}"))`).join(' ')})`)
    if (protectCount) lines.push(`(deny file-write* ${Array.from({ length: protectCount }, (_, i) => `(subpath (param "PROTECTED_${i}"))`).join(' ')})`)
  }
  // Always deny writes to Open Ode Agent's userData and self-updater cache after any writable roots so even `$HOME` writable roots cannot tamper with updates or app-lock
  lines.push(
    '(deny file-write* (regex #"^/Users/[^/]+/Library/Application Support/Ode Agent(/|$)") (regex #"^/Users/[^/]+/Library/Caches/ode-agent-updater(/|$)"))',
  )
  if (o.hostProtectCount) {
    lines.push(`(deny file-write* ${Array.from({ length: o.hostProtectCount }, (_, i) => `(subpath (param "HOST_PROTECTED_${i}"))`).join(' ')})`)
  }
  if (policy.network) lines.push('(allow network*)')
  return lines.join('\n')
}

export function buildSeatbeltCommand(o: {
  bin: string
  shell: string
  command: string
  policy: SandboxPolicy
  writable: string[]
  protect: string[]
  env?: NodeJS.ProcessEnv
}): { file: string; args: string[] } {
  const homeDir = (o.env ?? process.env).HOME || os.homedir()
  const realHome = os.homedir()
  const sensitive = ['.ssh', '.aws', '.gnupg'].map((d) => realOrPlannedPath(path.join(homeDir, d))).filter((p): p is string => !!p)
  const hostProtect = [
    ...new Set([...macosHostProtectedPaths(homeDir), ...(realHome && realHome !== homeDir ? macosHostProtectedPaths(realHome) : [])]),
  ]
  const runTmp = realOf(fs.mkdtempSync(path.join(os.tmpdir(), o.policy.mode === 'read-only' ? 'agent-sbx-ro-' : 'agent-sbx-tmp-')))
  const args = [
    '-p',
    seatbeltProfile(o.policy, o.writable.length, o.protect.length, {
      sensitiveReadCount: sensitive.length,
      hostProtectCount: hostProtect.length,
      hasIsolatedTmp: !!runTmp,
    }),
  ]
  if (runTmp) args.push(`-DTMP_DIR=${runTmp}`)
  sensitive.forEach((s, i) => args.push(`-DSENSITIVE_READ_${i}=${s}`))
  o.writable.forEach((w, i) => args.push(`-DWRITABLE_ROOT_${i}=${w}`))
  o.protect.forEach((p, i) => args.push(`-DPROTECTED_${i}=${p}`))
  hostProtect.forEach((hp, i) => args.push(`-DHOST_PROTECTED_${i}=${hp}`))
  if (runTmp) return { file: o.bin, args: [...args, '/usr/bin/env', `TMPDIR=${runTmp}`, o.shell, '-c', o.command] }
  return { file: o.bin, args: [...args, o.shell, '-c', o.command] }
}
