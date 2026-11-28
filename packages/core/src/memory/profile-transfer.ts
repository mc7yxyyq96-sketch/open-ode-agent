/**
 * BL-352e: carry the profile document (`~/.ode/profile.md`, BL-352b) in memory exports and bring it back on import.
 *
 * - JSON export: `profile: "<text>"` next to `memories` (only when there is a profile).
 * - Markdown export: a readable `## Your profile` section (first, before the memories) whose text sits between the
 *   `PROFILE_MD_START` / `PROFILE_MD_END` comment lines, so the importer takes it out whole (`splitProfileMarkdown`)
 *   and its bullets never become memories.
 * - Import: `merge` (default) keeps every line already in your profile and adds the lines it lacks (same line =
 *   same words, case-insensitive, ignoring a leading bullet); an empty profile simply gets the imported one. `replace`
 *   swaps it, `skip` leaves it alone. The result goes through `validateProfileText` (length, secrets): a refused profile
 *   never stops the memories from importing. Dry runs write nothing.
 * Clean-room: written for this product.
 */
import { MemoryError } from './index'
import { PROFILE_MAX_CHARS, readProfile, saveProfile, validateProfileText } from './profile'

export const PROFILE_MD_START = '<!-- ode-agent:profile -->'
export const PROFILE_MD_END = '<!-- /ode-agent:profile -->'
export const PROFILE_MD_HEADING = '## Your profile'

export type ProfileImportMode = 'merge' | 'replace' | 'skip'
export const PROFILE_IMPORT_MODES: readonly ProfileImportMode[] = ['merge', 'replace', 'skip']

export interface ProfileImportResult {
  /**
   * set = your profile was empty and gets the imported one · merged = lines added to yours · replaced = yours swapped
   * for the imported one · same = nothing new · skipped = left alone on purpose · refused = the result failed the check
   */
  action: 'set' | 'merged' | 'replaced' | 'same' | 'skipped' | 'refused'
  /** non-blank lines added (set / replaced: the imported profile's lines) */
  lines: number
  /** characters in the profile after the import (or that it would have) */
  chars: number
  max: number
  /** refused only */
  code?: 'too-long' | 'secret'
  reason?: string
}

/** The `## Your profile` block for a Markdown export ('' when there is no profile). */
export function profileMarkdownSection(text: string): string {
  const t = text.trim()
  if (!t) return ''
  return [PROFILE_MD_HEADING, '', PROFILE_MD_START, t, PROFILE_MD_END].join('\n')
}

/** Take the profile block out of a Markdown file: `rest` keeps the other lines (line numbers stay the same). */
export function splitProfileMarkdown(input: string): { rest: string; profile?: string } {
  const lines = input.split(/\r\n?|\n/)
  const start = lines.findIndex((l) => l.trim() === PROFILE_MD_START)
  if (start < 0) return { rest: input }
  let end = lines.findIndex((l, i) => i > start && l.trim() === PROFILE_MD_END)
  if (end < 0) end = lines.length
  const profile = lines.slice(start + 1, end).join('\n').trim()
  const rest = lines.map((l, i) => (i >= start && i <= end ? '' : l))
  // the heading right above the block belongs to it
  for (let i = start - 1; i >= 0 && i >= start - 3; i--) {
    if (rest[i]!.trim() === PROFILE_MD_HEADING) {
      rest[i] = ''
      break
    }
    if (rest[i]!.trim()) break
  }
  return { rest: rest.join('\n'), ...(profile ? { profile } : {}) }
}

const lineKey = (l: string) => l.trim().replace(/^(?:[-*+•]|\d{1,3}[.)])\s+/, '').replace(/\s+/g, ' ').toLowerCase()
const countLines = (t: string) => t.split('\n').filter((l) => l.trim()).length

/** What importing `incoming` does to the profile `current` (pure). */
export function planProfileImport(current: string, incoming: string, mode: ProfileImportMode = 'merge'): { result: ProfileImportResult; text?: string } {
  const cur = current.replace(/\r\n?/g, '\n').trim()
  const inc = incoming.replace(/\r\n?/g, '\n').trim()
  const base = { max: PROFILE_MAX_CHARS }
  if (mode === 'skip') return { result: { action: 'skipped', lines: 0, chars: cur.length, ...base } }
  let next: string
  let action: ProfileImportResult['action']
  let lines: number
  if (!cur || mode === 'replace') {
    if (lineKeys(cur) === lineKeys(inc)) return { result: { action: 'same', lines: 0, chars: cur.length, ...base } }
    next = inc
    action = cur ? 'replaced' : 'set'
    lines = countLines(inc)
  } else {
    const have = new Set(cur.split('\n').map(lineKey).filter(Boolean))
    const add: string[] = []
    for (const l of inc.split('\n')) {
      const k = lineKey(l)
      if (!k) {
        if (add.length && add[add.length - 1] !== '') add.push('')
        continue
      }
      if (have.has(k)) continue
      have.add(k)
      add.push(l.replace(/\s+$/, ''))
    }
    while (add.length && add[add.length - 1] === '') add.pop()
    lines = add.filter((l) => l.trim()).length
    if (!lines) return { result: { action: 'same', lines: 0, chars: cur.length, ...base } }
    next = `${cur}\n\n${add.join('\n')}`
    action = 'merged'
  }
  try {
    const t = validateProfileText(next)
    return { result: { action, lines, chars: t.length, ...base }, text: t }
  } catch (e) {
    const code = e instanceof MemoryError && e.code === 'secret' ? 'secret' : 'too-long'
    return { result: { action: 'refused', lines: 0, chars: next.length, ...base, code, reason: (e as Error).message } }
  }
}
const lineKeys = (t: string) => t.split('\n').map(lineKey).filter(Boolean).join('\n')

/** Plan and (unless `dryRun`) save the imported profile. */
export function importProfile(home: string, incoming: string, o: { mode?: ProfileImportMode; dryRun?: boolean } = {}): ProfileImportResult {
  const plan = planProfileImport(readProfile(home).text, incoming, o.mode ?? 'merge')
  if (!o.dryRun && plan.text !== undefined) saveProfile(home, plan.text)
  return plan.result
}

/** true when the import changes (or would change) the profile */
export const profileImportChanges = (r: ProfileImportResult | undefined) => !!r && (r.action === 'set' || r.action === 'merged' || r.action === 'replaced')
