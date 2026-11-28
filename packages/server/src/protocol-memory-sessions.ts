// BL-330b: per-chat memory diff on GET /api/memory (types only, re-exported by protocol.ts)
import type { MemorySessionChange, MemorySessionChangeItem } from '@ode/core'

/** one memory a chat added / removed / edited (`before` = the text before an edit; `auto` = automatic project note) */
export type MemorySessionChangeItemEntry = MemorySessionChangeItem
/** one chat's memory diff (merged over its turns); `title` / `exists` come from the chat list */
export interface MemorySessionChangeEntry extends MemorySessionChange {
  title?: string
  exists: boolean
}
