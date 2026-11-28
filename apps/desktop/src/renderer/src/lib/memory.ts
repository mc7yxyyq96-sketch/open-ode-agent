// BL-082: Settings → Memory & instructions — grouping, filtering and the composer chip (pure logic, tested in test/memory-ui.test.ts)
import type { MemoryCandidateEntry, MemoryEntry, MemoryImportResponse, MemoryResponse, MemoryUndoSummary } from '@ode/server'
import type { MemoryRefreshedItem } from '@ode/client'
import { getLocale, t, tn } from '../i18n'

export type MemoryGroupKey = 'project' | 'user' | 'other'
export interface MemoryGroup {
  key: MemoryGroupKey
  title: string
  hint: string
  items: MemoryEntry[]
}

/** last path segment, for "This project · shop" */
export function folderName(p: string | undefined): string {
  if (!p) return ''
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}

const newest = (a: MemoryEntry, b: MemoryEntry) => Number(!!b.pinned) - Number(!!a.pinned) || (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt)

/** This project (memories that reach sessions here), Everywhere, then other projects' (not used here). Empty groups are dropped. */
export function groupMemories(items: MemoryEntry[], cwd?: string): MemoryGroup[] {
  const project = items.filter((m) => m.scope === 'project' && m.active).sort(newest)
  const user = items.filter((m) => m.scope === 'user').sort(newest)
  const other = items.filter((m) => m.scope === 'project' && !m.active).sort(newest)
  const name = folderName(cwd)
  return [
    { key: 'project' as const, title: name ? t('This project · {name}', { name }) : t('This project'), hint: t('Only chats in this folder get these.'), items: project },
    { key: 'user' as const, title: t('Everywhere'), hint: t('Every chat, in every folder.'), items: user },
    { key: 'other' as const, title: t('Other projects'), hint: t('Saved in other folders; not used here.'), items: other },
  ].filter((g) => g.items.length)
}

/** case-insensitive match on the text and the project folder; every word must match */
export function filterMemories(items: MemoryEntry[], q: string): MemoryEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return items
  return items.filter((m) => {
    const hay = `${m.text} ${m.project ?? ''} ${(m.tags ?? []).map((x) => '#' + x).join(' ')}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

/** memories a chat in `cwd` sees */
export const activeCount = (r: MemoryResponse | undefined) => r?.memories.filter((m) => m.active !== false).length ?? 0

export interface MemoryChip {
  on: boolean
  label: string
  title: string
  /** BL-083b: lessons waiting for approval (a badge on the chip; clicking opens Experience) */
  ready?: number
  /** BL-191: lessons are off for this chat only (a small mark on the chip) */
  lessonsOff?: boolean
}

/**
 * Composer chip: "4 memories" when this chat uses memory, "Memory off" when it doesn't.
 * `session` = the chat's own switch (detail.memory); without a chat the global setting decides.
 */
export function memoryChip(r: MemoryResponse | undefined, session?: { memory?: boolean; memoryOverride?: boolean }): MemoryChip | undefined {
  if (!r) return undefined
  const on = session?.memory ?? r.enabled
  const n = activeCount(r)
  if (!on) {
    return {
      on,
      label: t('Memory off'),
      title: session?.memoryOverride === false ? t('Memory is off for this chat. Click to manage.') : t('Memory is off in settings. Click to manage.'),
    }
  }
  return {
    on,
    label: n ? tn(n, '{n} memory', '{n} memories') : t('Memory'),
    title: n ? tn(n, 'This chat knows {n} saved memory and can save new ones. Click to review.', 'This chat knows {n} saved memories and can save new ones. Click to review.') : t('Nothing saved yet. The agent can remember things you tell it. Click to manage.'),
  }
}

export interface InstructionsState {
  dirty: boolean
  over: boolean
  count: string
}
export function instructionsState(saved: string, draft: string, max: number): InstructionsState {
  const norm = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\s+$/, '')
  const n = draft.trim().length
  return { dirty: norm(saved) !== norm(draft), over: draft.length > max, count: `${n.toLocaleString('en-US')} / ${max.toLocaleString('en-US')}` }
}

/** "Added by you" / "Saved by the agent" / "Learned from a chat" (BL-115a: a suggestion you accepted) */
export const sourceLabel = (m: Pick<MemoryEntry, 'source'>) => (m.source === 'agent' ? t('Saved by the agent') : m.source === 'learned' ? t('Learned from a chat') : t('Added by you'))

/** BL-115a: the filter chips above the list */
// BL-MODE-7: 'assistant' / 'coding' = memories kept to one kind of chat (the chips show only when there are some)
export type MemoryFilter = 'all' | 'pinned' | 'project' | 'user' | 'assistant' | 'coding'
export const MEMORY_FILTERS: MemoryFilter[] = ['all', 'pinned', 'project', 'user', 'assistant', 'coding']
export function applyMemoryFilter(items: MemoryEntry[], f: MemoryFilter): MemoryEntry[] {
  if (f === 'pinned') return items.filter((m) => m.pinned)
  if (f === 'assistant' || f === 'coding') return items.filter((m) => m.scope === 'user' && m.space === f)
  if (f === 'project') return items.filter((m) => m.scope === 'project')
  if (f === 'user') return items.filter((m) => m.scope === 'user')
  return items
}
export function memoryFilterCounts(items: MemoryEntry[]): Record<MemoryFilter, number> {
  return Object.fromEntries(MEMORY_FILTERS.map((f) => [f, applyMemoryFilter(items, f).length])) as Record<MemoryFilter, number>
}
export function memoryFilterLabel(f: MemoryFilter): string {
  if (f === 'assistant') return t('Assistant only')
  if (f === 'coding') return t('Coding only')
  return f === 'all' ? t('All') : f === 'pinned' ? t('Pinned') : f === 'project' ? t('Project') : t('Everywhere')
}
/** BL-MODE-7: the space chips show only when some memory is kept to that kind of chat (or it is the chosen filter) */
export const memoryFilterShown = (f: MemoryFilter, counts: Record<MemoryFilter, number>, on: MemoryFilter) => (f !== 'assistant' && f !== 'coding') || counts[f] > 0 || on === f

/** BL-MODE-7: which kinds of chat a user-wide memory reaches */
export type MemorySpaceChoice = 'both' | 'assistant' | 'coding'
export const MEMORY_SPACE_CHOICES: MemorySpaceChoice[] = ['both', 'assistant', 'coding']
export const memorySpaceOf = (m: Pick<MemoryEntry, 'scope' | 'space'>): MemorySpaceChoice => (m.scope === 'user' && m.space ? m.space : 'both')
export function memorySpaceLabel(c: MemorySpaceChoice): string {
  return c === 'assistant' ? t('Assistant only') : c === 'coding' ? t('Coding only') : t('Assistant and Coding')
}
export function memorySpaceHint(c: MemorySpaceChoice): string {
  if (c === 'assistant') return t('Life memory: Assistant chats see it, Coding chats don’t.')
  if (c === 'coding') return t('Coding chats in every project see it, Assistant chats don’t.')
  return t('Every chat sees it.')
}
/** the PATCH body for a choice (null = both) */
export const memorySpaceBody = (c: MemorySpaceChoice): { space: 'assistant' | 'coding' | null } => ({ space: c === 'both' ? null : c })

/** BL-115a: the small line under a suggestion: what it is, how sure, how often it came up */
export function candidateMeta(c: Pick<MemoryCandidateEntry, 'kind' | 'confidence' | 'seen' | 'scope'>): string {
  const kind = c.kind === 'preference' ? t('Preference') : t('Fact')
  const sure = c.confidence >= 0.75 ? t('likely') : c.confidence >= 0.6 ? t('maybe') : t('a guess')
  const parts = [kind, sure]
  if (c.seen > 1) parts.push(tn(c.seen, 'said in {n} chat', 'said in {n} chats'))
  if (c.scope === 'project') parts.push(t('this project'))
  return parts.join(' · ')
}

/** BL-115a: "agent-memory-2026-10-30.json" (local date); BL-167: ".md" for the Markdown notes */
export function memoryExportName(now = new Date(), ext: 'json' | 'md' = 'json'): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `agent-memory-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.${ext}`
}

/** BL-167: tags as the store keeps them (lowercase, spaces → "-", no leading "#", ≤ 32 chars, ≤ 8 per memory) */
export const MEMORY_TAG_MAX = 8
export const MEMORY_TAG_CHARS = 32
export function normalizeTag(s: string): string {
  return s.trim().replace(/^#+/, '').trim().toLowerCase().replace(/\s+/g, '-')
}

/** BL-167: every tag in use with how many memories carry it (most used first, then A–Z) */
export function memoryTagCounts(items: Pick<MemoryEntry, 'tags'>[]): Array<{ tag: string; n: number }> {
  const n = new Map<string, number>()
  for (const m of items) for (const x of new Set(m.tags ?? [])) n.set(x, (n.get(x) ?? 0) + 1)
  return [...n].map(([tag, c]) => ({ tag, n: c })).sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag))
}

export const applyTagFilter = <T extends Pick<MemoryEntry, 'tags'>>(items: T[], tag: string | undefined): T[] => (tag ? items.filter((m) => m.tags?.includes(tag)) : items)

/**
 * BL-167: add what was typed in the tag box ("ci, Release notes" → "ci", "release-notes") to `cur`.
 * Returns the new list, or an error to show under the box (nothing is added then).
 */
export function addTagInput(cur: string[], input: string): { tags: string[]; error?: string } {
  const typed = input.split(/[,，]/).map(normalizeTag).filter(Boolean)
  if (!typed.length) return { tags: cur }
  const long = typed.find((x) => x.length > MEMORY_TAG_CHARS)
  if (long) return { tags: cur, error: t('A tag can be at most {n} characters.', { n: MEMORY_TAG_CHARS }) }
  const next = [...new Set([...cur, ...typed])]
  if (next.length > MEMORY_TAG_MAX) return { tags: cur, error: t('At most {n} tags per memory.', { n: MEMORY_TAG_MAX }) }
  return { tags: next }
}

/** BL-167: tags used on other memories that this one doesn't have yet (for one-click adding) */
export function tagSuggestions(all: Array<{ tag: string }>, cur: string[], typed = '', max = 6): string[] {
  const q = normalizeTag(typed)
  return all.map((x) => x.tag).filter((x) => !cur.includes(x) && (!q || x.includes(q))).slice(0, max)
}

export const sameTags = (a: string[] | undefined, b: string[] | undefined) => (a ?? []).join('\u0000') === (b ?? []).join('\u0000')

/** BL-115a: what the end-of-turn note says about each suggestion (gone = accepted / rejected / dropped since) */
export type SuggestionState = 'pending' | 'saved' | 'gone'
export function suggestionState(id: string, text: string, r: MemoryResponse | undefined): SuggestionState {
  if (!r) return 'pending'
  if (r.candidates?.some((c) => c.id === id)) return 'pending'
  if (r.memories.some((m) => m.text === text)) return 'saved'
  return 'gone'
}

/** what the per-chat switch row says */
export function sessionSwitchNote(enabled: boolean, override: boolean | undefined): string {
  if (override === undefined) return enabled ? t('Follows the setting above (on).') : t('Follows the setting above (off).')
  return override ? t('On for this chat only.') : t('Off for this chat only. Nothing is read or saved here.')
}

/**
 * BL-195: the per-chat memory row also says what happens to lessons (they need memory). null = nothing to add
 * (memory is on here and lessons are already off, or the computer didn't say).
 */
export function sessionLessonsNote(memoryOn: boolean, lessonsOn: boolean | undefined): { text: string; tone: 'with' | 'off' } | null {
  if (!memoryOn) return { text: t('Lessons are off here too while memory is off.'), tone: 'off' }
  if (lessonsOn === true) return { text: t('Turning memory off here turns lessons off too.'), tone: 'with' }
  return null
}

// BL-166: importing memories from a file (our export, a JSON list, Markdown / text notes)
export const MEMORY_IMPORT_ACCEPT = '.json,.md,.markdown,.txt,application/json,text/markdown,text/plain'
/** the file picker's limit (the server allows 1 MB of text) */
export const MEMORY_IMPORT_MAX_BYTES = 1_000_000
export type MemoryImportScope = 'file' | 'user' | 'project'

const IMPORT_SKIP: Record<MemoryImportResponse['skipped'][number]['code'], string> = {
  empty: 'Empty',
  'too-long': 'Too long (500 characters at most)',
  secret: 'Looks like a secret — never stored',
  'no-folder': 'A project memory with no folder — choose “Only this project”',
  full: 'Memory is full',
  'bad-entry': 'Not a memory',
}
export const importSkipReason = (code: MemoryImportResponse['skipped'][number]['code']) => t(IMPORT_SKIP[code])

export function importFormatLabel(f: MemoryImportResponse['format']): string {
  return f === 'ode-agent' ? t('A Ode Agent memory export') : f === 'json-list' ? t('A JSON list') : t('Notes — one memory per line or bullet')
}

/** BL-352e: what the import does with the file's profile document: merge (default), replace, or leave yours */
export type ProfileImportChoice = 'merge' | 'replace' | 'skip'
export const PROFILE_IMPORT_CHOICES: Array<[ProfileImportChoice, string]> = [
  ['merge', 'Add what mine lacks'],
  ['replace', 'Replace mine'],
  ['skip', 'Leave mine'],
]
const profileChanges = (p: MemoryImportResponse['profile']) => !!p && (p.action === 'set' || p.action === 'merged' || p.action === 'replaced')

/** BL-352e: the preview's line about the profile in the file (undefined = the file has none) */
export function importProfileText(p: MemoryImportResponse['profile'], dryRun = true): { text: string; tone: 'add' | 'warn' | 'same' } | undefined {
  if (!p) return undefined
  const lines = tn(p.lines, '{n} line', '{n} lines')
  switch (p.action) {
    case 'set':
      return { text: dryRun ? t('Your profile is empty — it gets the one in the file ({lines}).', { lines }) : t('Your profile now has the one from the file ({lines}).', { lines }), tone: 'add' }
    case 'merged':
      return { text: dryRun ? t('Adds {lines} your profile doesn’t have yet; your own lines stay.', { lines }) : t('Added {lines} to your profile; your own lines stayed.', { lines }), tone: 'add' }
    case 'replaced':
      return { text: dryRun ? t('Replaces your profile with the one in the file ({lines}).', { lines }) : t('Your profile was replaced by the one from the file ({lines}).', { lines }), tone: 'warn' }
    case 'same':
      return { text: t('Your profile already says everything the file’s profile says.'), tone: 'same' }
    case 'skipped':
      return { text: t('Your profile stays as it is.'), tone: 'same' }
    case 'refused':
      return { text: p.code === 'secret' ? t('The file’s profile is left out: it looks like it contains a secret.') : t('The file’s profile is left out: your profile would be over {max} characters.', { max: p.max }), tone: 'warn' }
  }
}

/** the preview's headline and the import button's label */
export function importSummary(r: MemoryImportResponse): { title: string; action: string; parts: string[]; canImport: boolean } {
  const parts = [tn(r.found, '{n} found', '{n} found')]
  if (r.duplicates.length) parts.push(tn(r.duplicates.length, '{n} already remembered', '{n} already remembered'))
  if (r.skipped.length) parts.push(tn(r.skipped.length, '{n} left out', '{n} left out'))
  if (r.candidatesIgnored) parts.push(tn(r.candidatesIgnored, '{n} unaccepted suggestion skipped', '{n} unaccepted suggestions skipped'))
  const n = r.added.length
  const prof = profileChanges(r.profile)
  return {
    title: n ? tn(n, '{n} new memory to add', '{n} new memories to add') : prof ? t('Your profile will be updated') : t('Nothing new to add'),
    action: n && prof ? tn(n, 'Add {n} memory + profile', 'Add {n} memories + profile') : !n && prof ? t('Update profile') : tn(n, 'Add {n} memory', 'Add {n} memories'),
    parts,
    canImport: n > 0 || prof,
  }
}

// ---- BL-173: manage tags across all memories (rename / merge / remove) + a remembered tag filter ----

export type TagPlan =
  | { kind: 'same'; from: string; to: string; n: number }
  | { kind: 'empty'; from: string; to: string; n: number }
  | { kind: 'error'; from: string; to: string; n: number; error: string }
  | { kind: 'rename'; from: string; to: string; n: number }
  | { kind: 'merge'; from: string; to: string; n: number; into: number; both: number }

/** BL-173: what renaming `from` to what was typed would do: a plain rename, a merge into a tag in use, or an error */
export function tagRenamePlan(items: Pick<MemoryEntry, 'tags'>[], from: string, input: string): TagPlan {
  const to = normalizeTag(input)
  const n = items.filter((m) => m.tags?.includes(from)).length
  if (!to) return { kind: 'empty', from, to, n }
  if (to === from) return { kind: 'same', from, to, n }
  if (to.length > MEMORY_TAG_CHARS) return { kind: 'error', from, to, n, error: t('A tag can be at most {n} characters.', { n: MEMORY_TAG_CHARS }) }
  if (/[,，#]/.test(to)) return { kind: 'error', from, to, n, error: t('A tag can’t contain commas or #.') }
  const into = items.filter((m) => m.tags?.includes(to)).length
  if (!into) return { kind: 'rename', from, to, n }
  return { kind: 'merge', from, to, n, into, both: items.filter((m) => m.tags?.includes(to) && m.tags?.includes(from)).length }
}

/** BL-173: the line under the rename box */
export function tagPlanText(p: TagPlan): string {
  if (p.kind === 'error') return p.error
  if (p.kind === 'empty') return t('Type the new name. To take the tag off everything, use Remove.')
  if (p.kind === 'same') return t('That is already its name.')
  if (p.kind === 'rename') return tn(p.n, 'Renames #{from} to #{to} on {n} memory.', 'Renames #{from} to #{to} on {n} memories.', { from: p.from, to: p.to })
  const base = tn(p.into, '#{to} is already on {n} memory: the two tags become one.', '#{to} is already on {n} memories: the two tags become one.', { to: p.to })
  return p.both ? base + ' ' + tn(p.both, '{n} memory has both and keeps one.', '{n} memories have both and keep one.') : base
}

/** BL-173: the note after a tag change (with Undo next to it) */
export function tagChangeNote(kind: 'rename' | 'merge' | 'remove', from: string, to: string, changed: number): string {
  if (kind === 'remove') return tn(changed, 'Removed #{from} from {n} memory.', 'Removed #{from} from {n} memories.', { from })
  if (kind === 'merge') return tn(changed, 'Merged #{from} into #{to} on {n} memory.', 'Merged #{from} into #{to} on {n} memories.', { from, to })
  return tn(changed, 'Renamed #{from} to #{to} on {n} memory.', 'Renamed #{from} to #{to} on {n} memories.', { from, to })
}

/** BL-173: the tag filter is kept between visits to the page (this computer only) */
const TAG_FILTER_PREF = 'agent.memory.tagFilter'
export function memoryTagFilterPref(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): string | undefined {
  try {
    const v = storage?.getItem(TAG_FILTER_PREF)
    return v ? normalizeTag(v) || undefined : undefined
  } catch {
    return undefined
  }
}
export function setMemoryTagFilterPref(tag: string | undefined, storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = globalThis.localStorage): void {
  try {
    if (tag) storage?.setItem(TAG_FILTER_PREF, tag)
    else storage?.removeItem(TAG_FILTER_PREF)
  } catch {}
}

// ── BL-175: "Clear…" — forget many memories at once, with a choice of which ──

export type MemoryClearWhich = 'all' | 'user' | 'project' | 'shown'
export interface MemoryClearChoice {
  which: MemoryClearWhich
  label: string
  hint: string
  /** memories it covers (pinned ones included) */
  n: number
}

const clearBase = (all: MemoryEntry[], shown: MemoryEntry[], which: MemoryClearWhich): MemoryEntry[] =>
  which === 'all' ? all : which === 'user' ? all.filter((m) => m.scope === 'user') : which === 'project' ? all.filter((m) => m.scope === 'project' && m.active) : shown

/**
 * The choices offered: every memory, only the Everywhere ones, only this project's (when a folder is open), and only the
 * ones shown now (when a search / filter / tag narrows the list). Choices that cover nothing, or exactly the same
 * memories as "every memory", are left out (except "every memory" itself).
 */
export function memoryClearChoices(all: MemoryEntry[], shown: MemoryEntry[], o: { cwd?: string; narrowed?: boolean } = {}): MemoryClearChoice[] {
  const name = folderName(o.cwd)
  const out: MemoryClearChoice[] = []
  const add = (which: MemoryClearWhich, label: string, hint: string) => {
    const n = clearBase(all, shown, which).length
    if (which === 'all' || (n && n < all.length)) out.push({ which, label, hint, n })
  }
  if (o.narrowed) add('shown', t('Only the ones shown now'), t('What the search, filter or tag shows on this page.'))
  add('all', t('Every memory'), t('Everywhere and every project’s. Suggestions, instructions and experience stay.'))
  add('user', t('Only Everywhere'), t('The ones every chat gets; project memories stay.'))
  if (o.cwd) add('project', name ? t('Only this project · {name}', { name }) : t('Only this project'), t('The ones only chats in this folder get.'))
  return out
}

// ── BL-177: Clear… can also pick by age ("not used or changed for 90 days") and "never used" ──

/** Age choices in days (0 = any time) */
export const MEMORY_CLEAR_AGES = [0, 30, 90, 180, 365] as const
export interface MemoryClearFilter {
  /** only memories not used or changed for at least this many days */
  olderThanDays?: number
  /** only memories Recall never returned */
  unused?: boolean
  now?: number
}
const DAY = 86_400_000

/** When a memory was last used or changed: newest of lastUsedAt / updatedAt / createdAt (ms; 0 when none parse). */
export function memoryLastTouched(m: Pick<MemoryEntry, 'lastUsedAt' | 'updatedAt' | 'createdAt'>): number {
  const ts = [m.lastUsedAt, m.updatedAt, m.createdAt].map((v) => (v ? Date.parse(v) : NaN)).filter((v) => !Number.isNaN(v))
  return ts.length ? Math.max(...ts) : 0
}

const matchesFilter = (m: MemoryEntry, f: MemoryClearFilter | undefined): boolean => {
  if (!f) return true
  if (f.unused && m.uses && m.uses > 0) return false
  if (f.olderThanDays && f.olderThanDays > 0) return memoryLastTouched(m) <= (f.now ?? Date.now()) - f.olderThanDays * DAY
  return true
}
const filtered = (f: MemoryClearFilter | undefined) => !!f && (!!f.unused || (!!f.olderThanDays && f.olderThanDays > 0))

/** Chip label for an age choice: "Any time", "30+ days", "90+ days", "6+ months", "1+ year" */
export function memoryClearAgeLabel(days: number): string {
  if (!days) return t('Any time')
  if (days % 365 === 0) return tn(days / 365, '{n}+ year', '{n}+ years')
  if (days >= 60 && days % 30 === 0) return tn(days / 30, '{n}+ month', '{n}+ months')
  return tn(days, '{n}+ day', '{n}+ days')
}

/** How many memories of a choice each age would take (the "never used" switch applies; pinned ones counted). */
export function memoryClearAgeCounts(all: MemoryEntry[], shown: MemoryEntry[], which: MemoryClearWhich, f: MemoryClearFilter = {}): Record<number, number> {
  const base = clearBase(all, shown, which)
  return Object.fromEntries(MEMORY_CLEAR_AGES.map((d) => [d, base.filter((m) => matchesFilter(m, { ...f, olderThanDays: d })).length]))
}

/**
 * What "Forget" removes for a choice; `keepPinned` leaves pinned memories alone. With a filter (age / never used)
 * only matching memories go; `skipped` counts the rest of the choice, which stay.
 */
export function memoryClearTargets(
  all: MemoryEntry[],
  shown: MemoryEntry[],
  which: MemoryClearWhich,
  keepPinned: boolean,
  f?: MemoryClearFilter,
): { items: MemoryEntry[]; pinned: number; skipped: number } {
  const base = clearBase(all, shown, which)
  const hit = base.filter((m) => matchesFilter(m, f))
  const pinned = hit.filter((m) => m.pinned).length
  return { items: keepPinned ? hit.filter((m) => !m.pinned) : hit, pinned, skipped: base.length - hit.length }
}

/** "used 3 months ago" · "never used · saved 1 year ago" — for the Clear… preview lines */
export function memoryIdleLabel(m: MemoryEntry, now = Date.now()): string {
  const span = (ms: number) => {
    const d = Math.max(0, Math.floor((now - ms) / DAY))
    if (d < 1) return t('today')
    if (d < 14) return tn(d, '{n} day ago', '{n} days ago')
    if (d < 60) return tn(Math.floor(d / 7), '{n} week ago', '{n} weeks ago')
    if (d < 365) return tn(Math.floor(d / 30), '{n} month ago', '{n} months ago')
    return tn(Math.floor(d / 365), '{n} year ago', '{n} years ago')
  }
  const last = memoryLastTouched(m)
  if (!last) return m.uses ? t('used') : t('never used')
  if (m.uses && m.uses > 0) return m.lastUsedAt && Date.parse(m.lastUsedAt) >= last ? t('used {when}', { when: span(last) }) : t('changed {when}', { when: span(last) })
  return t('never used · saved {when}', { when: span(last) })
}

/** sentence gap: none between Chinese sentences */
const sp = () => (getLocale() === 'zh-CN' ? '' : ' ')

/**
 * One line under the choices: what happens, and what stays. `skipped` / `f` (BL-177): memories of the choice the age or
 * "never used" filter leaves alone.
 */
export function memoryClearSummary(n: number, pinned: number, keepPinned: boolean, skipped = 0, f?: MemoryClearFilter): string {
  const age = !!f?.olderThanDays && f.olderThanDays > 0
  const unused = !!f?.unused
  const rest = () =>
    !filtered(f) || !skipped
      ? ''
      : age && unused
        ? tn(skipped, '{n} newer or used memory stays.', '{n} newer or used memories stay.')
        : age
          ? tn(skipped, '{n} used or changed more recently stays.', '{n} used or changed more recently stay.')
          : tn(skipped, '{n} that was used stays.', '{n} that were used stay.')
  if (!n) {
    if (pinned && keepPinned)
      return filtered(f) && skipped
        ? tn(pinned, 'Only {n} pinned memory matches, and it stays.', 'Only pinned memories match ({n}), and they stay.')
        : tn(pinned, 'Only {n} pinned memory is here, and it stays.', 'Only pinned memories are here ({n}), and they stay.')
    if (filtered(f) && skipped) return age && unused ? t('No memory here is that old and never used.') : age ? t('No memory here has gone unused that long.') : t('Every memory here has been used.')
    return t('Nothing to forget here.')
  }
  const head = tn(n, 'Forgets {n} memory.', 'Forgets {n} memories.')
  const pin = pinned ? `${sp()}${keepPinned ? tn(pinned, '{n} pinned memory stays.', '{n} pinned memories stay.') : tn(pinned, 'Pinned ones too ({n}).', 'Pinned ones too ({n}).')}` : ''
  const r = rest()
  return `${head}${pin}${r ? sp() + r : ''}`
}

/** Note after Undo of a bulk forget (`failed` = could not come back) */
export function memoryRestoreNote(r: { restored: number; duplicates: number; failed: string[] }): string {
  const back = r.restored + r.duplicates
  const head = back === 1 ? t('Back again.') : tn(back, '{n} memory is back.', '{n} memories are back.')
  return r.failed.length ? `${head}${sp()}${tn(r.failed.length, '{n} could not come back: {why}', '{n} could not come back: {why}', { why: r.failed.slice(0, 2).join('; ') })}` : head
}

// ---------- BL-201: memories that change while a chat works ----------

export type MemoryRefreshedTone = 'on' | 'edit' | 'off'
export interface MemoryRefreshedLine {
  id: string
  text: string
  scope: 'user' | 'project'
  change: MemoryRefreshedItem['change']
  tone: MemoryRefreshedTone
  /** "Now remembers it" … */
  label: string
  /** "Everywhere" / "This project" */
  scopeLabel: string
  /** what has happened to it since (the chat row follows the store) */
  since?: 'gone' | 'back' | 'changed'
  sinceLabel?: string
  /** Undo for a forget while it is still the last change that can be taken back */
  canUndo: boolean
}
const MEM_REFRESH_LABEL: Record<MemoryRefreshedItem['change'], string> = {
  added: 'Now remembers it',
  edited: 'Uses the edited memory',
  forgotten: 'Forgot it (you deleted it)',
  removed: 'Stopped using it (no longer applies here)',
}
const cutText = (s: string) => s.replace(/…$/, '').trim().slice(0, 100)
/** the last memory change that can be taken back is the forget of this memory (matched by its text) */
export function undoForgetsThis(text: string, undo?: Pick<MemoryUndoSummary, 'kind' | 'preview' | 'expiresAt'> | null, now = Date.now()): boolean {
  if (!undo || undo.kind !== 'forget' || Date.parse(undo.expiresAt) <= now) return false
  const want = cutText(text)
  return !!want && undo.preview.some((p) => {
    const have = cutText(p)
    return have.length >= want.length ? have.startsWith(want) : want.startsWith(have)
  })
}
/** the chat row after memories changed mid-turn; follows the store (forgotten since / back / edited again) */
export function memoryRefreshedLines(items: readonly MemoryRefreshedItem[], live?: Pick<MemoryResponse, 'memories'>, undo?: Pick<MemoryUndoSummary, 'kind' | 'preview' | 'expiresAt'> | null, now = Date.now()): MemoryRefreshedLine[] {
  return items.map((r) => {
    const tone: MemoryRefreshedTone = r.change === 'added' ? 'on' : r.change === 'edited' ? 'edit' : 'off'
    const there = live?.memories.find((m) => m.id === r.id)
    let since: MemoryRefreshedLine['since']
    if (live) {
      if (tone !== 'off' && !there) since = 'gone'
      else if (r.change === 'forgotten' && there) since = 'back'
      else if (tone !== 'off' && there && cutText(there.text) !== cutText(r.text) && !there.text.startsWith(r.text.replace(/…$/, ''))) since = 'changed'
    }
    const sinceLabel = since === 'gone' ? t('Forgotten since') : since === 'back' ? t('Back (undone)') : since === 'changed' ? t('Edited again since') : undefined
    return {
      id: r.id,
      text: since === 'changed' && there ? there.text : r.text,
      scope: r.scope,
      change: r.change,
      tone,
      label: t(MEM_REFRESH_LABEL[r.change]),
      scopeLabel: r.scope === 'project' ? t('This project') : t('Everywhere'),
      ...(since ? { since, sinceLabel } : {}),
      canUndo: r.change === 'forgotten' && !since && undoForgetsThis(r.text, undo, now),
    }
  })
}
/** the row's heading */
export const memoryRefreshedHead = (n: number) => tn(n, 'Memory changed while the agent worked', 'Memories changed while the agent worked')
/** the row's foot line */
export const memoryRefreshedFoot = () => t('The agent switched to your memories as they are now from its next step; it didn’t wait for the next message.')
/** changes whenever a chat's "memory changed while working" rows change (so the app re-reads the memories) */
export function memoryRefreshKey(items: ReadonlyArray<{ kind: string; id: string; items?: unknown }>): string {
  const parts: string[] = []
  for (const it of items)
    if (it.kind === 'memory-refreshed') parts.push(`${it.id}=${((it.items ?? []) as MemoryRefreshedItem[]).map((x) => `${x.id}:${x.change}`).join(',')}`)
  return parts.join(';')
}
