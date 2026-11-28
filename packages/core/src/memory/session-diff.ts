/**
 * BL-330b: what each chat changed in memory. A turn takes a cheap snapshot of memory.json when it starts and compares
 * it with memory.json when it ends; added / removed / edited memories are merged into that chat's entry in
 * `~/.ode/memory-sessions.json` (0600). Automatic project notes replace older "next step" / "last changes" notes and
 * drop the oldest at the cap: without this log those removals were invisible. Everything here is already in plain text
 * in memory.json (the texts went through the secret check when they were saved), so this file holds nothing new.
 *
 * Changes made in the app / phone / terminal while the turn runs land in the same entry ("changed while this chat ran").
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { keepUnreadableJson, readDataJson } from '../data-file-keep'
import { sealText } from '../enterprise/at-rest'
import { loadMemoryFile, type MemoryItem } from './index'

export const MEMORY_SESSIONS_MAX = 20
export const MEMORY_SESSION_ITEMS_MAX = 20
export const MEMORY_SESSION_TEXT_MAX = 300

export type MemorySnapshotItem = Pick<MemoryItem, 'id' | 'text' | 'scope' | 'project' | 'tags' | 'pinned'>
export type MemorySnapshot = Map<string, MemorySnapshotItem>

export interface MemorySessionChangeItem {
  id: string
  text: string
  scope: MemoryItem['scope']
  project?: string
  /** automatic project note (BL-330a) */
  auto?: boolean
  /** edited: the text before */
  before?: string
}
export interface MemorySessionChange {
  sessionId: string
  /** the chat's project folder (absolute) */
  project?: string
  firstAt: string
  at: string
  turns: number
  added: MemorySessionChangeItem[]
  removed: MemorySessionChangeItem[]
  edited: MemorySessionChangeItem[]
}

export const memorySessionsFile = (home = os.homedir()) => path.join(home, '.ode', 'memory-sessions.json')

const clip = (s: string) => (s.length > MEMORY_SESSION_TEXT_MAX ? s.slice(0, MEMORY_SESSION_TEXT_MAX - 1) + '…' : s)

/** memory.json now, reduced to what a diff needs */
export function memorySnapshot(home = os.homedir()): MemorySnapshot {
  return new Map(loadMemoryFile(home).memories.map((m) => [m.id, { id: m.id, text: m.text, scope: m.scope, project: m.project, tags: m.tags, pinned: m.pinned }]))
}

const changeItem = (m: MemorySnapshotItem, before?: string): MemorySessionChangeItem => ({
  id: m.id,
  text: clip(m.text),
  scope: m.scope,
  ...(m.project ? { project: m.project } : {}),
  ...(m.tags?.includes('auto-project') ? { auto: true } : {}),
  ...(before !== undefined ? { before: clip(before) } : {}),
})

/** added / removed / edited (text changed) between two snapshots; pin and tag changes are not counted */
export function diffMemorySnapshots(before: MemorySnapshot, after: MemorySnapshot) {
  const added: MemorySessionChangeItem[] = []
  const removed: MemorySessionChangeItem[] = []
  const edited: MemorySessionChangeItem[] = []
  for (const [id, m] of after) {
    const old = before.get(id)
    if (!old) added.push(changeItem(m))
    else if (old.text !== m.text) edited.push(changeItem(m, old.text))
  }
  for (const [id, m] of before) if (!after.has(id)) removed.push(changeItem(m))
  return { added, removed, edited }
}

const isItem = (x: any): x is MemorySessionChangeItem => !!x && typeof x.id === 'string' && typeof x.text === 'string' && (x.scope === 'user' || x.scope === 'project')
const isEntry = (x: any): x is MemorySessionChange =>
  !!x && typeof x.sessionId === 'string' && typeof x.at === 'string' && !Number.isNaN(Date.parse(x.at)) && ['added', 'removed', 'edited'].every((k) => Array.isArray(x[k]))

/** the logged chats, newest first (a broken or missing file is an empty list) */
export function loadMemorySessionChanges(home = os.homedir()): MemorySessionChange[] {
  try {
    const raw = readDataJson(memorySessionsFile(home))
    const list: unknown[] = Array.isArray(raw?.sessions) ? raw.sessions : []
    return list
      .filter(isEntry)
      .map((e) => ({
        sessionId: e.sessionId,
        ...(typeof e.project === 'string' ? { project: e.project } : {}),
        firstAt: typeof e.firstAt === 'string' ? e.firstAt : e.at,
        at: e.at,
        turns: typeof e.turns === 'number' && e.turns > 0 ? e.turns : 1,
        added: e.added.filter(isItem),
        removed: e.removed.filter(isItem),
        edited: e.edited.filter(isItem),
      }))
      .sort((a, b) => b.at.localeCompare(a.at))
  } catch {
    return []
  }
}

/**
 * Merge one turn's diff into the chat's entry. Within a chat, a memory added and then removed again cancels out;
 * an edit of a memory this chat added stays "added" with the new text; edits keep the first "before".
 * Returns the entry (undefined when the turn changed nothing and the chat had no entry).
 */
export function recordMemorySessionChange(
  home: string,
  o: { sessionId: string; project?: string; at?: string; diff: ReturnType<typeof diffMemorySnapshots> },
): MemorySessionChange | undefined {
  const { added, removed, edited } = o.diff
  if (!added.length && !removed.length && !edited.length) return undefined
  const at = o.at ?? new Date().toISOString()
  const all = loadMemorySessionChanges(home)
  const prev = all.find((e) => e.sessionId === o.sessionId)
  const e: MemorySessionChange = prev
    ? { ...prev, at, turns: prev.turns + 1, added: [...prev.added], removed: [...prev.removed], edited: [...prev.edited] }
    : { sessionId: o.sessionId, ...(o.project ? { project: path.resolve(o.project) } : {}), firstAt: at, at, turns: 1, added: [], removed: [], edited: [] }
  for (const r of removed) {
    const wasAdded = e.added.findIndex((a) => a.id === r.id)
    if (wasAdded >= 0) {
      e.added.splice(wasAdded, 1)
      continue
    }
    const wasEdited = e.edited.findIndex((x) => x.id === r.id)
    if (wasEdited >= 0) {
      // removed after an edit in this chat: show the text it had when the chat started
      const [x] = e.edited.splice(wasEdited, 1)
      e.removed.push({ ...r, text: x!.before ?? r.text, before: undefined })
      continue
    }
    if (!e.removed.some((x) => x.id === r.id)) e.removed.push(r)
  }
  for (const a of added) {
    const back = e.removed.findIndex((x) => x.id === a.id)
    if (back >= 0) e.removed.splice(back, 1) // forgotten and restored (Undo) within the chat
    else if (!e.added.some((x) => x.id === a.id)) e.added.push(a)
  }
  for (const x of edited) {
    const mine = e.added.find((a) => a.id === x.id)
    if (mine) {
      mine.text = x.text
      continue
    }
    const seen = e.edited.find((y) => y.id === x.id)
    if (seen) {
      seen.text = x.text
      if (seen.before === seen.text) e.edited.splice(e.edited.indexOf(seen), 1)
    } else e.edited.push(x)
  }
  for (const k of ['added', 'removed', 'edited'] as const) {
    for (const i of e[k]) if (i.before === undefined) delete i.before
    if (e[k].length > MEMORY_SESSION_ITEMS_MAX) e[k] = e[k].slice(-MEMORY_SESSION_ITEMS_MAX)
  }
  const empty = !e.added.length && !e.removed.length && !e.edited.length
  const rest = all.filter((x) => x.sessionId !== o.sessionId)
  const next = (empty ? rest : [e, ...rest]).sort((a, b) => b.at.localeCompare(a.at)).slice(0, MEMORY_SESSIONS_MAX)
  const file = memorySessionsFile(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  keepUnreadableJson(file)
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, sealText(JSON.stringify({ version: 1, sessions: next }, null, 2)) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
  return empty ? undefined : e
}

/** entries that matter in `cwd`: user-wide changes everywhere, project changes only in (or under) their folder */
export function memorySessionChangesFor(list: MemorySessionChange[], cwd?: string): MemorySessionChange[] {
  if (!cwd) return list
  const inside = (p?: string) => !p || cwd === p || cwd.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
  const keep = (i: MemorySessionChangeItem) => i.scope === 'user' || inside(i.project)
  return list
    .map((e) => ({ ...e, added: e.added.filter(keep), removed: e.removed.filter(keep), edited: e.edited.filter(keep) }))
    .filter((e) => e.added.length || e.removed.length || e.edited.length)
}
