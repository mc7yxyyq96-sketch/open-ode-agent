import type { GitFile, GitStatus } from '@ode/server'
import { t, tmap, tn } from '../i18n'
import { splitDirBase } from './paths'

/** Pure helpers behind the Git panel and the header branch chip (BL-040). */

export type GitSection = 'conflicted' | 'staged' | 'unstaged' | 'untracked'
export const SECTION_LABEL: Record<GitSection, string> = tmap({ conflicted: 'Merge conflicts', staged: 'Staged', unstaged: 'Changes', untracked: 'Untracked' })
export const SECTION_ORDER: GitSection[] = ['conflicted', 'staged', 'unstaged', 'untracked']

export const KIND_LETTER: Record<GitFile['kind'], string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', copied: 'C', typechange: 'T', untracked: 'U', conflicted: '!' }
export const KIND_LABEL: Record<GitFile['kind'], string> = tmap({
  modified: 'Modified',
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  copied: 'Copied',
  typechange: 'Type changed',
  untracked: 'New file (untracked)',
  conflicted: 'Conflict',
})

export function splitPath(p: string): { name: string; dir: string } {
  const { dir, base } = splitDirBase(p)
  return { name: base, dir: dir.slice(0, -1) }
}

/** Distinct changed paths (a file both staged and modified again counts once). */
export function changeCount(st: GitStatus | null | undefined): number {
  if (!st) return 0
  return new Set([...st.conflicted, ...st.staged, ...st.unstaged, ...st.untracked].map((f) => f.path)).size
}

export function lineTotals(files: GitFile[]): { adds: number; dels: number } {
  return files.reduce((t, f) => ({ adds: t.adds + (f.adds ?? 0), dels: t.dels + (f.dels ?? 0) }), { adds: 0, dels: 0 })
}

export const SUBJECT_SOFT = 50
export const SUBJECT_MAX = 72

/** Subject line facts for the commit box: length, over the 72-column limit, missing blank line before the body. */
export function subjectInfo(message: string) {
  const lines = message.replace(/\r\n/g, '\n').split('\n')
  const subject = (lines[0] ?? '').trim()
  return {
    subject,
    length: [...subject].length,
    tone: [...subject].length > SUBJECT_MAX ? ('over' as const) : [...subject].length > SUBJECT_SOFT ? ('long' as const) : ('ok' as const),
    needsBlank: lines.length > 1 && (lines[1] ?? '').trim() !== '',
  }
}

export interface CommitPlan {
  enabled: boolean
  /** commit with `all` (stage every change first) */
  all: boolean
  label: string
  /** why it's disabled, or what will happen */
  hint: string
}

/** What the Commit button does right now. */
export function commitPlan(st: GitStatus | null | undefined, message: string, busy = false): CommitPlan {
  const n = changeCount(st)
  const staged = st?.staged.length ?? 0
  const base = { enabled: false, all: false }
  if (!st) return { ...base, label: t('Commit'), hint: t('Not a git repository') }
  if (st.conflicted.length) return { ...base, label: t('Commit'), hint: tn(st.conflicted.length, 'Resolve {n} conflict first', 'Resolve {n} conflicts first') }
  if (!n) return { ...base, label: t('Commit'), hint: t('Nothing to commit') }
  const all = staged === 0
  const label = all ? t('Commit all {n}', { n }) : tn(staged, 'Commit {n} file', 'Commit {n} files')
  if (busy) return { ...base, all, label, hint: t('Working…') }
  if (!message.trim()) return { ...base, all, label, hint: all ? t('Nothing staged: a commit takes every change. Write or draft a message.') : t('Write or draft a message') }
  return { enabled: true, all, label, hint: all ? t('Nothing staged, so every change is committed') : n === staged ? tn(n, 'All {n} change staged', 'All {n} changes staged') : tn(n - staged, '{n} other change stays uncommitted', '{n} other changes stay uncommitted') }
}

/** Header chip: branch (or short sha when detached), ahead/behind and dirty count. */
export function branchChip(st: GitStatus | null | undefined) {
  if (!st) return null
  const label = st.branch ?? (st.head ? t('{sha} (detached)', { sha: st.head }) : t('no commits'))
  const dirty = changeCount(st)
  const parts = [st.branch ? t('On {branch}', { branch: st.branch }) : st.head ? t('Detached at {sha}', { sha: st.head }) : t('No commits yet')]
  if (st.upstream) parts.push(st.ahead || st.behind ? t('{ahead} ahead, {behind} behind {upstream}', { ahead: st.ahead, behind: st.behind, upstream: st.upstream }) : t('up to date with {upstream}', { upstream: st.upstream }))
  else if (st.branch) parts.push(t('no upstream'))
  parts.push(dirty ? tn(dirty, '{n} changed file', '{n} changed files') : t('clean working tree'))
  if (st.operation) parts.push(t('{op} in progress', { op: st.operation }))
  return { label, ahead: st.ahead, behind: st.behind, dirty, title: parts.join(' · '), warn: !!st.conflicted.length || !!st.operation }
}

/** Section rows in display order, empty sections dropped. */
export function sections(st: GitStatus): { kind: GitSection; files: GitFile[] }[] {
  return SECTION_ORDER.map((kind) => ({ kind, files: st[kind] })).filter((s) => s.files.length)
}

/** Key for a file row (the same path can sit in Staged and Changes). */
export const rowKey = (kind: GitSection, p: string) => `${kind}:${p}`

/** Skip re-renders when a poll returns the same status. */
export const sameGit = (a: GitStatus | null | undefined, b: GitStatus | null | undefined) => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b))

/** the coding status line under the composer: folder · branch · changes (missing parts are left out) */
export function projectLine(folder: string | undefined, branch?: { label: string; dirty: number } | null): string[] {
  const parts: string[] = []
  if (folder) parts.push(folder)
  if (branch?.label) parts.push(branch.label)
  if (branch && branch.dirty > 0) parts.push(`±${branch.dirty}`)
  return parts
}
