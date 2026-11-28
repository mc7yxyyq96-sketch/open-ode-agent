// AR-a 自动归档: wire types (protocol.ts is at its cap). Nothing here ever deletes a chat.
import type { ArchiveKeepReason, ArchivePlanItem, AutoArchiveSettings, AutoArchiveSweep } from '@ode/core'

export type { ArchiveKeepReason, ArchivePlanItem, AutoArchiveSettings }

/** the last sweep, without its id list (`undoable` = how many of its chats are still archived by it) */
export type AutoArchiveSweepView = Omit<AutoArchiveSweep, 'ids'> & { undoable: number }

/** GET /api/auto-archive (and the reply of every change) */
export interface AutoArchiveResponse {
  settings: AutoArchiveSettings
  /** limits for the days field */
  limits: { min: number; max: number; default: number }
  lastSweep?: AutoArchiveSweepView
  /** the next daily sweep (only while on) */
  nextSweepAt?: string
  /** archived chats now: all of them / those 自动归档 moved */
  archived: number
  autoArchived: number
  /** chats you said to never auto-archive */
  keptByYou: number
  /** set when this reply came from a sweep (turning it on, 立即整理) */
  swept?: { archived: number; kept: number; ms: number }
  /** set by restore / undo: the chats that came back */
  restored?: number
}

/** GET /api/auto-archive/preview?days=N — what a sweep would do now (lists capped at `limit`) */
export interface AutoArchivePreview {
  days: number
  cutoff: string
  scanned: number
  /** totals (the lists below may be cut) */
  archiveCount: number
  keptCount: number
  archive: ArchivePlanItem[]
  kept: ArchivePlanItem[]
  /** kept chats per reason */
  reasons: Partial<Record<ArchiveKeepReason, number>>
  ms: number
}

/** PUT /api/auto-archive */
export interface AutoArchiveBody {
  enabled?: boolean
  days?: number
}
