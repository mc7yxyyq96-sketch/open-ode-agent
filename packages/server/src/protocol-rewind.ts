// rewind (BL-024) and its restore points / undo (INV-2a); types only, re-exported by protocol-sessions.ts
import type { SnapshotBudget, SnapshotPruneReport, SnapshotUsage, FileDiffPreview, RestorePointView, Timeline, RewindPlan, RewindResult, StepInfo, StepRewindPlan, UndoRewindResult } from '@ode/core'
import type { EditOpen, EditWithPointResult } from '@ode/core' // FE-a

/** POST /api/sessions/:id/rewind */
export interface RewindBody {
  /** stored index of a user message */
  index: number
  /** restore files the agent edited since that message (default true) */
  code?: boolean
  /** drop that message and everything after it (default true) */
  conversation?: boolean
  /** INV-2a: also overwrite files changed since the agent's last edit (default false: they are kept as they are) */
  overwriteChanged?: boolean
  /** INV-2b: a tool call id — rewind the code to just before that call; with a step `conversation` defaults to false (INV-2c: true cuts the chat before the reply that made the call) */
  step?: string
}
export type RewindPreview = RewindPlan
export type RewindResponse = RewindResult & { /** INV-2g: the restore point is also this git ref (setting `rewind.gitRefs`) */ gitRef?: string }
/** INV-2a: POST /api/sessions/:id/rewind/undo (default: the newest restore point); GET /api/sessions/:id/restore-points */
export type UndoRewindBody = { id?: number }
export type UndoRewindResponse = UndoRewindResult & { /** INV-2g: the redo point as a git ref */ gitRef?: string }
export type RestorePointsResponse = { points: RestorePointView[] }
/** FE-a: GET /api/sessions/:id/file/edit?path= (the file for the editable panel, or why it can't be edited) */
export type FileEditResponse = EditOpen
/** FE-a: POST /api/sessions/:id/file/save — only these fields; `overwrite` = hash of the newer version on disk you compared and chose to replace */
export interface FileSaveBody {
  path: string
  text: string
  baseHash: string
  overwrite?: string
}
/** FE-a: saved (+ `restorePoint` to undo it with POST /api/sessions/:id/rewind/undo), 'conflict' (nothing written; `current` is on disk), or a refusal */
export type FileSaveResponse = EditWithPointResult
/** INV-2b: GET /api/sessions/:id/rewind/steps (edit steps you can go back to) and GET /api/sessions/:id/rewind/step?step=<tool call id> */
export type RewindStepsResponse = { steps: Array<StepInfo & { index: number }> }
export type StepRewindPreview = StepRewindPlan
/** INV-2f: GET /api/sessions/:id/timeline and GET /api/sessions/:id/rewind/diff?path=&index=|step=|point= */
export type TimelineResponse = Timeline
export type RewindDiffResponse = FileDiffPreview
/** INV-2g: GET /api/snapshots (rewind snapshot storage + the caps) and POST /api/snapshots/prune (body: lower caps for this run) */
export type SnapshotStorageResponse = { usage: SnapshotUsage; budget: SnapshotBudget }
export type SnapshotPruneBody = { budget?: Partial<SnapshotBudget> }
export type SnapshotPruneResponse = SnapshotPruneReport

// NS-b: talk-to-a-sub-agent wire types live next door
export * from './protocol-child-agents'
