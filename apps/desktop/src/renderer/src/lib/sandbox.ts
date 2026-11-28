// BL-091b: pure helpers behind Settings → Sandbox, the composer sandbox chip and the "outside the sandbox" approval.
import type { SandboxResponse } from '@ode/server'
import { t } from '../i18n'
import { pathWithin } from './paths'

export type SandboxMode = SandboxResponse['policy']['mode']
export type SandboxTone = 'on' | 'ro' | 'off' | 'warn'

/** English source text; `SANDBOX_MODE_INFO` reads translate (BL-107b) */
export const SANDBOX_MODE_EN: Record<SandboxMode, { label: string; short: string; description: string }> = {
  'workspace-write': {
    label: 'Workspace write',
    short: 'Sandboxed',
    description: 'Commands can change files in this folder (and its git repo) only. The agent’s own settings and git hooks stay locked.',
  },
  'read-only': {
    label: 'Read-only',
    short: 'Read-only',
    description: 'Commands can read anything but write nothing. Good for exploring an unfamiliar repo.',
  },
  full: {
    label: 'Off',
    short: 'No sandbox',
    description: 'Commands run with your full access. Approvals are the only guard.',
  },
}
const tinfo = (m: SandboxMode) => ({
  get label() {
    return t(SANDBOX_MODE_EN[m].label)
  },
  get short() {
    return t(SANDBOX_MODE_EN[m].short)
  },
  get description() {
    return t(SANDBOX_MODE_EN[m].description)
  },
})
export const SANDBOX_MODE_INFO: Record<SandboxMode, { readonly label: string; readonly short: string; readonly description: string }> = {
  'workspace-write': tinfo('workspace-write'),
  'read-only': tinfo('read-only'),
  full: tinfo('full'),
}

/** order on the settings page: safest useful default first */
export const SANDBOX_MODE_ORDER: SandboxMode[] = ['workspace-write', 'read-only', 'full']

export const BACKEND_LABEL: Record<SandboxResponse['support']['backend'], string> = {
  bubblewrap: 'bubblewrap',
  seatbelt: 'macOS Seatbelt',
  get none() {
    return t('none')
  },
}

export interface SandboxChip {
  label: string
  tone: SandboxTone
  /** tooltip */
  title: string
}

/**
 * BL-209: core's sandbox reasons and fixes are English (the CLI and the model read them). Show them in the UI
 * language and in the app's words ("Off", not the CLI's `/sandbox full`); unknown text passes through.
 */
const SANDBOX_TEXT: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/^Windows has no OS sandbox for the agent yet\.?$/, () => t('Windows has no OS sandbox for the agent yet')],
  [/^no OS sandbox on Windows yet\.?$/, () => t('Windows has no OS sandbox for the agent yet')],
  [
    /^Keep the sandbox Off \(\/sandbox full\): approvals still apply, and the agent asks before each command unless you allowed it\. For a real sandbox, run the Ode Agent CLI inside WSL2 \(Linux\), where bubblewrap works\.$/,
    () => t('Keep the sandbox Off: approvals still apply, and the agent asks before each command unless you allowed it. For a real sandbox, run the Ode Agent CLI inside WSL2 (Linux), where bubblewrap works.'),
  ],
  [/^Use sandbox mode "full" with approvals, or run the agent inside WSL2 where bubblewrap works\.$/, () => t('Keep the sandbox Off: approvals still apply, and the agent asks before each command unless you allowed it. For a real sandbox, run the Ode Agent CLI inside WSL2 (Linux), where bubblewrap works.')],
  [/^no OS sandbox on (\S+) yet\.?$/, (m) => t('no OS sandbox on {platform} yet', { platform: m[1]! })],
  [/^Keep the sandbox Off \(\/sandbox full\): approvals still apply\.$/, () => t('Keep the sandbox Off: approvals still apply.')],
  [/^no OS sandbox here$/, () => t('no OS sandbox here')],
  [/^bubblewrap \(bwrap\) is not installed$/, () => t('bubblewrap (bwrap) is not installed')],
  [/^Install it: (.+)$/, (m) => t('Install it: {commands}', { commands: m[1]! })],
  [/^bubblewrap can't create a sandbox here: (.*)$/, (m) => t('bubblewrap can’t create a sandbox here: {error}', { error: m[1]! })],
  [/^Unprivileged user namespaces may be off/, () => t('Unprivileged user namespaces may be off (sysctl kernel.unprivileged_userns_clone=1, or an AppArmor profile for bwrap on Ubuntu 24.04+); inside Docker, run with --security-opt seccomp=unconfined.')],
  [/^the macOS Seatbelt sandbox isn't verified yet, so it isn't on by default$/, () => t('the macOS Seatbelt sandbox isn’t verified yet, so it isn’t on by default')],
  [/^Turn it on yourself in Settings → Sandbox/, () => t('Turn it on yourself here if you want it.')],
  [/^ODE_SANDBOX_DEFAULT=(.+) is set$/, (m) => t('ODE_SANDBOX_DEFAULT={value} is set', { value: m[1]! })],
  [/^the sandbox was not checked$/, () => t('the sandbox was not checked')],
  [/^sandbox-exec was not found$/, () => t('sandbox-exec was not found')],
]
export function sandboxText(s: string): string
export function sandboxText(s: string | undefined): string | undefined
export function sandboxText(s: string | undefined): string | undefined {
  if (s === undefined) return undefined
  for (const [re, fill] of SANDBOX_TEXT) {
    const m = s.match(re)
    if (m) return fill(m)
  }
  return s
}

/** BL-209: the mode to recommend here: workspace write only where the sandbox can actually start, else Off */
export function recommendedMode(s: SandboxResponse): SandboxMode {
  return s.support.available ? 'workspace-write' : 'full'
}

/** BL-209: a sandboxed mode on a system with no sandbox at all (Windows) can never start: don't offer it */
export function modeUnusable(s: SandboxResponse, m: SandboxMode): boolean {
  return m !== 'full' && !s.support.available && s.support.backend === 'none'
}

/** BL-209: the saved mode can't start here, so this run uses no sandbox and asks before every command */
export function sandboxFallback(s: SandboxResponse): { from: SandboxMode; reason: string } | undefined {
  if (!s.fallback) return undefined
  return { from: s.fallback.from, reason: sandboxText(s.fallback.reason).replace(/[.。\s]+$/, '') }
}

/** the composer chip for the sandbox new commands in this workspace get (undefined: still loading) */
export function sandboxChip(s: SandboxResponse | undefined): SandboxChip | undefined {
  if (!s) return undefined
  const { policy, support } = s
  const fb = sandboxFallback(s)
  if (fb)
    return {
      label: t('Sandbox off'),
      tone: 'warn',
      title: t('The {mode} sandbox you picked can’t start here ({reason}). Commands run without it and ask you first. Click to fix.', { mode: SANDBOX_MODE_INFO[fb.from].label.toLowerCase(), reason: fb.reason }),
    }
  const off = defaultOff(s)
  // BL-091c: the default would have turned it on, but it can't run here
  if (off) return { label: t('Sandbox off'), tone: 'warn', title: t('Sandbox off: {reason}. Commands run with your full access. Click for the fix.', { reason: off.reason }) }
  if (policy.mode === 'full') return { label: t('No sandbox'), tone: 'off', title: t('Sandbox off (your choice): commands run with your full access. Click to turn it on.') }
  if (!support.available)
    return { label: t('Sandbox unavailable'), tone: 'warn', title: t('The sandbox is on but {reason}, so commands won’t run. Click for the fix.', { reason: support.reason ?? t('unavailable here') }) }
  const net = policy.network ? t('network on') : t('network off')
  const origin = s.source === 'default' ? t(', the default') : ''
  const backend = BACKEND_LABEL[support.backend] + origin
  if (policy.mode === 'read-only') return { label: t('Read-only'), tone: 'ro', title: t('Sandbox: read-only, {net} ({backend})', { net, backend }) }
  return { label: policy.network ? t('Sandboxed · net') : t('Sandboxed'), tone: 'on', title: t('Sandbox: workspace write, {net} ({backend})', { net, backend }) }
}

/** BL-091c: the mode you picked, or the machine's default when you never picked one */
export function chosenMode(s: SandboxResponse): SandboxMode {
  return s.user.mode ?? s.default?.mode ?? 'full'
}

/** BL-091c: no mode was chosen and the default couldn't turn the sandbox on: why, and the fix */
export function defaultOff(s: SandboxResponse): { reason: string; fix?: string; command?: string } | undefined {
  if (s.source !== 'default' || s.policy.mode !== 'full' || !s.default?.reason) return undefined
  const cmd = s.default.fix && /sudo [a-z-]+ (?:install|-S) bubblewrap/.exec(s.default.fix)
  return { reason: sandboxText(s.default.reason).replace(/[.。\s]+$/, ''), ...(s.default.fix ? { fix: sandboxText(s.default.fix) } : {}), ...(cmd ? { command: cmd[0] } : {}) }
}

/** BL-091c: the small tag on a mode card ("Default" / "Your choice") */
export function modeTag(s: SandboxResponse, m: SandboxMode): 'default' | 'yours' | undefined {
  if (s.user.mode === m) return 'yours'
  if (!s.user.mode && s.default?.mode === m) return 'default'
  return undefined
}

export interface BackendStatus {
  tone: 'ok' | 'warn' | 'bad'
  title: string
  detail?: string
  fix?: string
  /** a copyable shell command from the fix text, if any */
  command?: string
}

export function backendStatus(s: SandboxResponse['support']): BackendStatus {
  if (s.available)
    return {
      tone: s.unverified ? 'warn' : 'ok',
      title: t('{backend} is ready', { backend: BACKEND_LABEL[s.backend] }),
      detail: [s.path, s.unverified ? t('not verified on this platform yet') : ''].filter(Boolean).join(' · ') || undefined,
    }
  const cmd = s.fix && /sudo [a-z-]+ (?:install|-S) bubblewrap/.exec(s.fix)
  return { tone: 'bad', title: s.backend === 'none' ? t('No OS sandbox on this system') : t('{backend} can’t run here', { backend: BACKEND_LABEL[s.backend] }), detail: sandboxText(s.reason), fix: sandboxText(s.fix), command: cmd ? cmd[0] : undefined }
}

/** the workspace's own settings made the sandbox stricter than what you picked */
export function workspaceTightened(s: SandboxResponse): string | undefined {
  // BL-209: a fallback (saved mode can't start here) isn't the workspace's doing; the fallback notice explains it
  if (s.fallback) return undefined
  const mine = chosenMode(s)
  const parts: string[] = []
  if (mine !== s.policy.mode) parts.push(t('mode {mode}', { mode: SANDBOX_MODE_INFO[s.policy.mode].label.toLowerCase() }))
  if (s.policy.mode !== 'full' && s.user.network === true && !s.policy.network) parts.push(t('network off'))
  return parts.length ? t('This workspace’s .ode/settings.json makes it stricter: {parts}.', { parts: parts.join(t(', ')) }) : undefined
}

/** ~/… for paths in the home folder */
export function tildePath(p: string, home?: string): string {
  if (!home) return p
  // BL-211: Windows homes match whatever the drive letter case and separator
  const inner = pathWithin(p, home)
  if (inner === undefined) return p
  return inner ? '~' + p.slice(p.length - inner.length - 1) : '~'
}

/** a path relative to the workspace when it is inside it ("./.ode"), else tilde-shortened */
export function workspacePath(p: string, cwd?: string, home?: string): string {
  if (cwd) {
    const inner = pathWithin(p, cwd)
    if (inner === '') return '.'
    if (inner !== undefined) return '.' + p.charAt(p.length - inner.length - 1) + inner
  }
  return tildePath(p, home)
}

/** what a sandbox toggle saved, for the toast */
export function savedNote(patch: { mode?: SandboxMode | null; network?: boolean }, after: { mode?: SandboxMode; network?: boolean }): string {
  const mode = after.mode ?? 'full'
  if (patch.mode === null)
    return mode === 'full' ? t('Back to the default: the sandbox can’t run here, so it stays off.') : t('Back to the default: {mode}. Applies from the next message.', { mode: SANDBOX_MODE_INFO[mode].label.toLowerCase() })
  if (patch.mode !== undefined)
    return mode === 'full' ? t('Sandbox off. New commands run with your full access.') : t('Sandbox: {mode}. Applies from the next message.', { mode: SANDBOX_MODE_INFO[mode].label.toLowerCase() })
  return after.network ? t('Network on inside the sandbox') : t('Network off inside the sandbox')
}

type PermLike = { status?: string; input?: any; permission?: { outsideSandbox?: string; sensitive?: unknown } }

/** the reason the agent gave for leaving the sandbox (live requests carry it; reopened history has the input) */
export function outsideSandboxReason(p: PermLike): string | undefined {
  const r = p.permission?.outsideSandbox ?? (typeof p.input?.outside_sandbox === 'string' ? p.input.outside_sandbox : undefined)
  return r === undefined ? undefined : r.trim() || t('No reason given')
}

/** an approval that only offers Allow once / Deny (leaving the sandbox, or BL-098 a sensitive browser action) */
export const isEscalation = (t: PermLike) => t.permission?.outsideSandbox !== undefined || !!t.permission?.sensitive
