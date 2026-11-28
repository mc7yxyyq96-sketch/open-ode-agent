// BL-072c: words for the Language servers page. Pure, so the copy is unit-tested in en and zh.
import type { LspActionResponse, LspStatusResponse } from '@ode/server'
import { t, tn } from '../i18n'
import { whenText } from './code-index'

type Server = LspStatusResponse['servers'][number]
type Running = LspStatusResponse['running'][number]
export type LspTone = 'ok' | 'warn' | 'muted' | 'bad'

/** the auto-diagnostics card: title, what it does, and where its value comes from */
export function autoDiagText(
  a: LspStatusResponse['autoDiagnostics'],
  home?: string,
): { title: string; detail: string; source: string; locked: boolean } {
  const title = t('Check every edit with the language server')
  const detail = t(
    'After the agent edits files, it asks the language server for new problems there and sees them right in the edit result, so it can fix them in the same turn. Several edits in one step are checked together, after the last one. Adds up to a few seconds per step.',
  )
  const short = (p: string) => (home && p.startsWith(home + '/') ? '~' + p.slice(home.length) : p)
  if (a.source === 'env')
    return {
      title,
      detail,
      locked: true,
      source: a.on
        ? t('Turned on by ODE_AUTO_DIAGNOSTICS in the environment, so the switch is locked.')
        : t('Turned off by ODE_AUTO_DIAGNOSTICS in the environment, so the switch is locked.'),
    }
  if (a.source === 'project')
    return {
      title,
      detail,
      locked: false,
      source: a.on
        ? t('On for this folder because {file} says so. The switch sets your default for other folders.', { file: short(a.file ?? '') })
        : t('Off for this folder because {file} says so. The switch sets your default for other folders.', { file: short(a.file ?? '') }),
    }
  if (a.source === 'user')
    return {
      title,
      detail,
      locked: false,
      source: t('Saved in ~/.ode/settings.json.'),
    }
  return { title, detail, locked: false, source: t('Off by default.') }
}

/** the switch's position: the project/env value shows what really happens, the user value is what the switch writes */
export const switchOn = (a: LspStatusResponse['autoDiagnostics']) => (a.source === 'project' ? (a.user ?? false) : a.on)

export type AutoDiagLevel = 'errors' | 'warnings'

/** BL-072e: the "Report" choice (errors only / errors and warnings): which one is selected and why */
export function levelText(
  a: LspStatusResponse['autoDiagnostics'],
  home?: string,
): { label: string; value: AutoDiagLevel; locked: boolean; source?: string; options: Array<{ value: AutoDiagLevel; label: string; hint: string }> } {
  const short = (p: string) => (home && p.startsWith(home + '/') ? '~' + p.slice(home.length) : p)
  const level: AutoDiagLevel = a.level ?? 'errors'
  const options: Array<{ value: AutoDiagLevel; label: string; hint: string }> = [
    { value: 'errors', label: t('Errors'), hint: t('Only problems that break the build or the types') },
    { value: 'warnings', label: t('Errors and warnings'), hint: t('Also new warnings, like unused variables or deprecated calls') },
  ]
  const base = { label: t('Report'), options }
  if (a.levelSource === 'env')
    return { ...base, value: level, locked: true, source: t('Set by ODE_AUTO_DIAGNOSTICS_LEVEL in the environment.') }
  if (a.levelSource === 'project')
    return {
      ...base,
      value: a.userLevel ?? 'errors',
      locked: false,
      source:
        level === 'warnings'
          ? t('This folder reports warnings too because {file} says so.', { file: short(a.levelFile ?? '') })
          : t('This folder reports errors only because {file} says so.', { file: short(a.levelFile ?? '') }),
    }
  return { ...base, value: level, locked: false }
}

export function runningTitle(s: LspStatusResponse): string {
  const n = s.running.length
  return n ? tn(n, '{n} server running', '{n} servers running') : t('Nothing running')
}

export function idleText(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000))
  return tn(
    min,
    'A server starts the first time the agent needs it in a folder and stops by itself after {n} minute without use.',
    'A server starts the first time the agent needs it in a folder and stops by itself after {n} minutes without use.',
    { n: min },
  )
}

/** "started 5m ago · used just now" */
export function runningTimes(r: Running, now = Date.now()): string {
  return t('started {a} · used {b}', {
    a: whenText(r.startedAt, now),
    b: whenText(r.lastUsed, now),
  })
}

export function openFilesText(n: number): string {
  return n ? tn(n, '{n} open file', '{n} open files') : t('No open files')
}

/** errors/warnings the server reported for the files it has open */
export function problemsText(r: Pick<Running, 'errors' | 'warnings'>): {
  tone: LspTone
  text: string
} {
  if (!r.errors && !r.warnings) return { tone: 'ok', text: t('No problems') }
  const parts: string[] = []
  if (r.errors) parts.push(tn(r.errors, '{n} error', '{n} errors'))
  if (r.warnings) parts.push(tn(r.warnings, '{n} warning', '{n} warnings'))
  return { tone: r.errors ? 'bad' : 'warn', text: parts.join(' · ') }
}

export function serverStateText(
  s: Server,
  /** BL-256: its start failed for this folder in the last minute */
  failedHere = false,
): {
  tone: LspTone
  label: string
  detail: string
} {
  if (s.state === 'off')
    return {
      tone: 'muted',
      label: t('Turned off'),
      detail: t('Turned off with ODE_LSP or ODE_LSP_{id}=off.', {
        id: s.id.toUpperCase(),
      }),
    }
  if (s.state === 'missing')
    return {
      tone: 'muted',
      label: t('Not installed'),
      detail: s.fallback
        ? t('Without it the agent runs {cmd} to find errors.', {
            cmd: s.fallback,
          })
        : t('Without it the agent can’t check {exts} files.', {
            exts: s.extensions.join(' '),
          }),
    }
  const from =
    s.from === 'project'
      ? t('from this folder’s node_modules')
      : s.from === 'override'
        ? t('set by ODE_LSP_{id}', { id: s.id.toUpperCase() })
        : t('on PATH')
  if (failedHere) return { tone: 'bad', label: t('Couldn’t start'), detail: from }
  return { tone: 'ok', label: t('Ready'), detail: from }
}

type Failed = LspStatusResponse['failed'][number]
const homeShort = (text: string, home?: string) => (home && home.length > 1 ? text.split(home + '/').join('~/') : text)

/**
 * BL-256: why a start failed, without the repeated "pyright failed to start: pyright exited (1):" prefix.
 * `exit` is "exit code 1" / "signal SIGKILL" when the process ended; paths under home are shortened to ~/.
 */
export function failureText(f: Pick<Failed, 'name' | 'error'>, home?: string): { reason: string; exit?: string } {
  let rest = f.error.trim()
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  rest = rest.replace(new RegExp(`^${esc(f.name)} failed to start:\\s*`), '')
  let exit: string | undefined
  const m = rest.match(new RegExp(`^${esc(f.name)} exited \\(([^)]+)\\):?\\s*`))
  if (m) {
    const c = m[1]!
    exit = /^-?\d+$/.test(c) ? t('exit code {n}', { n: c }) : t('signal {s}', { s: c })
    rest = rest.slice(m[0].length)
  }
  if (!rest) rest = exit ? t('It stopped right away without saying why.') : f.error
  return { reason: homeShort(rest, home), ...(exit ? { exit } : {}) }
}

/** BL-256: the full command a server starts with ("~/bin/node ~/fake/server.mjs --stdio") */
export function commandLine(s: Pick<Server, 'command' | 'args'>, home?: string): string {
  const quote = (a: string) => (/\s/.test(a) ? JSON.stringify(a) : a)
  return homeShort([s.command ?? '', ...(s.args ?? [])].filter(Boolean).map(quote).join(' '), home)
}

/** BL-256: "Show output (12 lines)" for a failed start's stderr */
export function logToggleText(open: boolean, log: string): string {
  const n = log.split('\n').length
  return open ? t('Hide output') : tn(n, 'Show output ({n} line)', 'Show output ({n} lines)')
}

/** "found" first, then not installed, then off; name order inside each */
export function sortServers(list: Server[]): Server[] {
  const rank = { found: 0, missing: 1, off: 2 } as const
  return [...list].sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name))
}

export function serversSummary(list: Server[]): string {
  const ready = list.filter((s) => s.state === 'found').length
  return t('{ready} of {total} ready for this folder', {
    ready,
    total: list.length,
  })
}

export function actionNote(kind: 'start' | 'restart' | 'stop' | 'stopAll', name: string, r: LspActionResponse): string {
  if (!r.ok) return r.error ?? t('{name} didn’t start.', { name })
  if (kind === 'start') return t('{name} started.', { name })
  if (kind === 'restart') return t('{name} restarted with a fresh view of the project.', { name })
  if (kind === 'stop')
    return t('{name} stopped. It starts again when the agent needs it.', {
      name,
    })
  return r.stopped ? tn(r.stopped, 'Stopped {n} server.', 'Stopped {n} servers.') : t('Nothing was running.')
}

export function autoNote(on: boolean): string {
  return on ? t('Edits are checked from the next one on.') : t('Edits are no longer checked.')
}
