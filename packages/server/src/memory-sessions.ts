import { loadMemorySessionChanges, memorySessionChangesFor, type SessionStore } from '@ode/core'
import type { MemorySessionChangeEntry } from './protocol-memory-sessions'

/** BL-330b: per-chat memory diffs for GET /api/memory, with the chat's title (a deleted chat keeps its entry, without a link) */
export function memorySessionsView(home: string, store: SessionStore, cwd: string | undefined): MemorySessionChangeEntry[] {
  const list = memorySessionChangesFor(loadMemorySessionChanges(home), cwd)
  if (!list.length) return []
  let metas = new Map<string, string | undefined>()
  try {
    metas = new Map(store.list().map((m) => [m.id, m.title]))
  } catch {
    /* titles are optional */
  }
  return list.map((e) => ({ ...e, exists: metas.has(e.sessionId), ...(metas.get(e.sessionId) ? { title: metas.get(e.sessionId) } : {}) }))
}
