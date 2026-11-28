/**
 * BL-174: the last memory change made from the terminal, so `agent memory undo` can take it back.
 *
 * One entry is kept in `~/.ode/memory-undo.json` (0600): the memories a `forget` removed, or every memory's tags
 * before a tag rename / merge / remove. It is good for 24 hours; a newer change replaces it, and undoing removes it.
 * The memories themselves already sit in plain text in memory.json, and restoring goes through `restoreMemory`
 * (secrets are still refused), so this file holds nothing memory.json didn't.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openText, sealText } from '../enterprise/at-rest'
import { restoreMemories, restoreMemoryTags, revertMemoryEdit, type MemoryItem, type MemoryTagsSnapshot } from './index'

export const MEMORY_UNDO_HOURS = 24

/** BL-178: where the change was made (older entries have none = the terminal) */
export type MemoryUndoVia = 'terminal' | 'app'
export const MEMORY_UNDO_VIAS: readonly MemoryUndoVia[] = ['terminal', 'app']

export type MemoryUndoEntry = (
  | { kind: 'forget'; at: string; items: MemoryItem[] }
  | { kind: 'tags'; at: string; action: 'rename' | 'merge' | 'remove'; from: string; to: string; before: MemoryTagsSnapshot[] }
  /** BL-176: `agent memory edit` — the memory as it was before */
  | { kind: 'edit'; at: string; before: MemoryItem }
) & { via?: MemoryUndoVia }

export interface MemoryUndoResult {
  entry: MemoryUndoEntry
  /** forget: memories put back; tags: memories whose tags were put back; edit: 1 */
  restored: number
  /** forget: already there again (same id or text), so not added twice */
  duplicates: number
  /** forget: not put back (memory full, or the text is refused now) */
  failed: string[]
}

export const memoryUndoFile = (home = os.homedir()) => path.join(home, '.ode', 'memory-undo.json')

/** Remember `entry` as the change `agent memory undo` takes back (replaces the one before). */
export function saveMemoryUndo(home: string, entry: MemoryUndoEntry): void {
  if (entry.kind === 'forget' ? !entry.items.length : entry.kind === 'tags' ? !entry.before.length : !entry.before) return
  const file = memoryUndoFile(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, sealText(JSON.stringify({ version: 1, ...entry }, null, 2)) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
}

export function clearMemoryUndo(home: string): void {
  fs.rmSync(memoryUndoFile(home), { force: true })
}

const validEntry = (x: any): x is MemoryUndoEntry =>
  !!x &&
  typeof x.at === 'string' &&
  !Number.isNaN(Date.parse(x.at)) &&
  ((x.kind === 'forget' && Array.isArray(x.items) && x.items.length > 0) ||
    (x.kind === 'tags' && ['rename', 'merge', 'remove'].includes(x.action) && typeof x.from === 'string' && typeof x.to === 'string' && Array.isArray(x.before) && x.before.length > 0) ||
    (x.kind === 'edit' && !!x.before && typeof x.before.id === 'string' && typeof x.before.text === 'string'))

/** The change that can still be undone, or undefined (none, unreadable, or older than 24 hours — then the file is removed). */
export function readMemoryUndo(home: string, now = new Date()): MemoryUndoEntry | undefined {
  let raw: any
  try {
    raw = JSON.parse(openText(fs.readFileSync(memoryUndoFile(home), 'utf8').trim()))
  } catch {
    return undefined
  }
  if (!validEntry(raw)) {
    clearMemoryUndo(home)
    return undefined
  }
  const age = now.getTime() - Date.parse(raw.at)
  if (age > MEMORY_UNDO_HOURS * 3_600_000 || age < -60_000) {
    clearMemoryUndo(home)
    return undefined
  }
  const { version: _v, via, ...entry } = raw as MemoryUndoEntry & { version?: number }
  return { ...entry, ...(MEMORY_UNDO_VIAS.includes(via as MemoryUndoVia) ? { via } : {}) } as MemoryUndoEntry
}

/** Take back the last change. Undefined when there is nothing to undo. The entry is used up either way. */
export function undoMemoryChange(home: string, now = new Date()): MemoryUndoResult | undefined {
  const entry = readMemoryUndo(home, now)
  if (!entry) return undefined
  clearMemoryUndo(home)
  if (entry.kind === 'tags') return { entry, restored: restoreMemoryTags(home, entry.before).restored, duplicates: 0, failed: [] }
  if (entry.kind === 'edit') {
    try {
      revertMemoryEdit(home, entry.before)
      return { entry, restored: 1, duplicates: 0, failed: [] }
    } catch (e) {
      return { entry, restored: 0, duplicates: 0, failed: [`${entry.before.text.slice(0, 60)}: ${(e as Error).message}`] }
    }
  }
  return { entry, ...restoreMemories(home, entry.items) }
}

/** Tags in `items` with how many memories have each, most used first (then by name). */
export function memoryTagTally(items: MemoryItem[]): Array<{ tag: string; count: number }> {
  const n = new Map<string, number>()
  for (const m of items) for (const t of m.tags ?? []) n.set(t, (n.get(t) ?? 0) + 1)
  return [...n].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}

/** What renaming `from` to `to` would do across `items` (no change made). `to` = '' means remove. */
export function memoryTagChangePlan(items: MemoryItem[], from: string, to: string): { from: string; to: string; action: 'rename' | 'merge' | 'remove' | 'same' | 'missing'; count: number; both: number } {
  const clean = (v: string) => v.trim().replace(/^#/, '').toLowerCase().replace(/\s+/g, '-')
  const a = clean(from)
  const b = clean(to)
  const has = items.filter((m) => m.tags?.includes(a))
  const both = b ? has.filter((m) => m.tags!.includes(b)).length : 0
  const action = !has.length ? 'missing' : !b ? 'remove' : a === b ? 'same' : items.some((m) => m.tags?.includes(b)) ? 'merge' : 'rename'
  return { from: a, to: b, action, count: has.length, both }
}

/**
 * BL-176: after the app's own Undo put memories back, drop the terminal undo entry when it is a forget whose
 * memories are all there again (so `agent memory undo` doesn't offer to bring back what is already back).
 * BL-178: the same for a tag change whose tags are all back as they were, and an edit that is back as it was.
 */
export function settleMemoryUndo(home: string, present: readonly MemoryItem[], now = new Date()): boolean {
  const e = readMemoryUndo(home, now)
  if (!e) return false
  const by = new Map(present.map((m) => [m.id, m]))
  const sameTags = (a: string[] | undefined, b: string[] | undefined) => JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
  const settled =
    e.kind === 'forget'
      ? e.items.every((m) => by.has(m.id))
      : e.kind === 'tags'
        ? e.before.every((s) => !by.has(s.id) || sameTags(by.get(s.id)!.tags, s.tags))
        : (() => {
            const m = by.get(e.before.id)
            return !!m && m.text === e.before.text && m.scope === e.before.scope && (m.project ?? '') === (e.before.project ?? '') && sameTags(m.tags, e.before.tags)
          })()
  if (!settled) return false
  clearMemoryUndo(home)
  return true
}

/** BL-178: what the last change was, in a shape an app or phone can show next to an Undo button (no file paths). */
export interface MemoryUndoSummary {
  kind: MemoryUndoEntry['kind']
  /** tags only */
  action?: 'rename' | 'merge' | 'remove'
  from?: string
  to?: string
  /** forget: memories that come back; tags: memories whose tags go back; edit: 1 */
  count: number
  /** up to 5 memory texts (cut to 120 characters): what comes back / the edit as it was */
  preview: string[]
  at: string
  /** when it can no longer be undone */
  expiresAt: string
  via: MemoryUndoVia
}

export function memoryUndoSummary(e: MemoryUndoEntry, texts: ReadonlyMap<string, string> = new Map()): MemoryUndoSummary {
  const cut = (t: string) => (t.length > 120 ? t.slice(0, 119) + '…' : t)
  const base = { at: e.at, expiresAt: new Date(Date.parse(e.at) + MEMORY_UNDO_HOURS * 3_600_000).toISOString(), via: e.via ?? 'terminal' } as const
  if (e.kind === 'forget') return { kind: 'forget', count: e.items.length, preview: e.items.slice(0, 5).map((m) => cut(m.text)), ...base }
  if (e.kind === 'edit') return { kind: 'edit', count: 1, preview: [cut(e.before.text)], ...base }
  return {
    kind: 'tags',
    action: e.action,
    from: e.from,
    to: e.to,
    count: e.before.length,
    preview: e.before
      .map((s) => texts.get(s.id))
      .filter((t): t is string => !!t)
      .slice(0, 5)
      .map(cut),
    ...base,
  }
}
