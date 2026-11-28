import { getLocale, t, tn } from '../i18n'
import type { Starter, WorkspaceProfile } from '@ode/core'
import type { SessionSummary } from '@ode/server'

export type RecentProject = { cwd: string; at: string; n: number; title?: string }

/** Folders of past sessions, most recently used first, with session counts; `exclude` drops the current folder. */
export function recentProjects(sessions: SessionSummary[], o: { exclude?: string; limit?: number } = {}): RecentProject[] {
  const map = new Map<string, RecentProject>()
  for (const s of sessions) {
    const at = s.updatedAt ?? s.createdAt
    const r = map.get(s.cwd)
    if (!r) map.set(s.cwd, { cwd: s.cwd, at, n: 1, title: s.title })
    else {
      r.n++
      if (Date.parse(at) > Date.parse(r.at)) Object.assign(r, { at, title: s.title })
    }
  }
  return [...map.values()]
    .filter((r) => r.cwd !== o.exclude)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, o.limit ?? 5)
}

/** Shown when the project profile can't be loaded (old server, unreadable folder). */
export const FALLBACK_STARTERS: Starter[] = [
  { id: 'explain', title: 'Explain this codebase', prompt: 'Give me a tour of this codebase: the main modules, how they fit together, and where to start reading.' },
  { id: 'tests', title: 'Find and fix a bug', prompt: 'Run the tests, find out why any of them fail, and fix the root cause.' },
  { id: 'setup-tests', title: 'Add tests', prompt: 'Find the least-tested module here and add focused unit tests for it.' },
  { id: 'plan', title: 'Plan a change', prompt: 'Before changing anything, propose a step-by-step plan for: ', draft: true },
]

/**
 * BL-107b slice 8: starters arrive from the server in English (core `deriveStarters`, shared with the CLI). In
 * another UI language the card is rebuilt from its id and the project profile, so the title, the prompt that is
 * sent (or drafted) and the evidence line all read in that language. English keeps the server's text as is;
 * a starter we can't rebuild (unknown id, no profile) keeps its prompt and only gets known labels translated.
 */
export function localStarters(starters: Starter[], p?: WorkspaceProfile): Starter[] {
  if (getLocale() === 'en') return starters
  return starters.map((s) => rebuildStarter(s, p))
}

const FALLBACK_PROMPTS = new Set(FALLBACK_STARTERS.map((s) => s.prompt))
const DETAIL_LABELS = new Set(['Empty folder', 'No README', 'No tests found'])

/** Exported for tests: in English it must reproduce core `deriveStarters` word for word. */
export function rebuildStarter(s: Starter, p?: WorkspaceProfile): Starter {
  const out: Starter = { ...s, title: s.id === 'explain' && p && s.title === `Explain ${p.name}` ? t('Explain {name}', { name: p.name }) : t(s.title) }
  if (s.detail && DETAIL_LABELS.has(s.detail)) out.detail = t(s.detail)
  if (FALLBACK_PROMPTS.has(s.prompt)) return { ...out, prompt: t(s.prompt) }
  if (s.id === 'plan') return { ...out, prompt: t('Before changing anything, propose a step-by-step plan for: ') }
  if (s.id === 'scaffold') return { ...out, prompt: t('Set up a new project in this empty folder: ') }
  if (!p) return out
  const sep = t(', ')
  const list = (xs: string[], n = 3) => xs.slice(0, n).join(sep) + (xs.length > n ? t(', +{n} more', { n: xs.length - n }) : '')
  const changed = p.git?.changed ?? []
  const check = p.commands.lint ?? p.commands.typecheck
  switch (s.id) {
    case 'explain': {
      const stack = p.stack.slice(0, 3)
      out.prompt = stack.length
        ? t('Give me a tour of {name} ({stack}): what it does, the main modules and how they fit together, how to build and run it, and where I should start reading.', { name: p.name, stack: stack.join(sep) })
        : t('Give me a tour of {name}: what it does, the main modules and how they fit together, how to build and run it, and where I should start reading.', { name: p.name })
      if (!p.stack[0]) out.detail = tn(p.fileCount, '{n} file', '{n} files')
      return out
    }
    case 'review':
      if (!changed.length) return out
      out.prompt = tn(changed.length, "Review my {n} uncommitted change ({files}) for bugs, missing tests and edge cases. Don't edit anything yet; list findings by severity with file and line.", "Review my {n} uncommitted changes ({files}) for bugs, missing tests and edge cases. Don't edit anything yet; list findings by severity with file and line.", { files: list(changed) })
      out.detail = tn(changed.length, '{n} file changed', '{n} files changed')
      return out
    case 'tests':
      if (!p.commands.test) return out
      out.prompt = t("Run `{cmd}`. If anything fails, find the root cause, fix it, and rerun until the suite passes. Don't weaken or skip tests.", { cmd: p.commands.test })
      return out
    case 'setup-tests':
      out.prompt = p.stack.length
        ? t('This project has no tests yet. Pick a test setup that fits the {stack} stack, add it with a test script, and write first tests for the most important module.', { stack: p.stack.slice(0, 2).join(' + ') })
        : t('This project has no tests yet. Pick a test setup that fits it, add it with a test script, and write first tests for the most important module.')
      return out
    case 'todos':
      if (!p.todos.count) return out
      out.prompt = tn(p.todos.count, 'There is {n} TODO/FIXME comment in the code (e.g. {sample}). List them grouped by file with a one-line assessment each, then propose which to tackle first.', 'There are {n} TODO/FIXME comments in the code (e.g. {sample}). List them grouped by file with a one-line assessment each, then propose which to tackle first.', { sample: p.todos.sample.join(sep) })
      out.detail = t('{n} in code', { n: p.todos.count })
      return out
    case 'lint':
      if (!check) return out
      out.prompt = t('Run `{cmd}` and fix what it reports, starting with real bugs. Keep each fix minimal and rerun until it is clean.', { cmd: check })
      return out
    case 'readme':
      out.prompt = t('Write a README.md for {name}: what it is, how to install, build, run and test it, and the project layout. Base every command on the actual files.', { name: p.name })
      return out
    default:
      return out
  }
}

export type Fact = { kind: 'branch' | 'changed' | 'clean' | 'stack' | 'pm' | 'todos'; label: string; title?: string }

/** The small facts row under the project name: git branch + state, stack, package manager. */
export function projectFacts(p: WorkspaceProfile): Fact[] {
  const out: Fact[] = []
  if (p.git?.branch) out.push({ kind: 'branch', label: p.git.branch, title: p.git.lastCommit ? t('Last commit: {msg}', { msg: p.git.lastCommit }) : undefined })
  if (p.git) {
    const n = p.git.changed.length
    out.push(n ? { kind: 'changed', label: t('{n} changed', { n }), title: p.git.changed.slice(0, 12).join('\n') } : { kind: 'clean', label: t('clean') })
  }
  for (const s of p.stack.slice(0, 4)) out.push({ kind: 'stack', label: s })
  if (p.packageManager && !p.stack.some((s) => s.toLowerCase() === p.packageManager)) out.push({ kind: 'pm', label: p.packageManager })
  return out
}

/**
 * Starter hotkeys on the new-session screen: Alt+1..9 anywhere, or a bare digit when focus is not in a text field,
 * and only while the composer is empty (so typing a number into a prompt never fires one). Uses `code`, since
 * Option+digit on macOS produces a symbol in `key`.
 */
export function starterHotkey(e: { code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey?: boolean }, inTextField: boolean, count: number, composerEmpty: boolean): number | undefined {
  if (!composerEmpty || e.ctrlKey || e.metaKey || e.shiftKey) return undefined
  if (!e.altKey && inTextField) return undefined
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(e.code)
  if (!m) return undefined
  const i = Number(m[1]) - 1
  return i < count ? i : undefined
}
