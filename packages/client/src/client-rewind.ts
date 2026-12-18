// rewind and restore points / undo. Kept off client.ts (size cap).
import type { ChildMessageBody, ChildMessageResponse, ChildStopResponse, RestorePointsResponse, RewindDiffResponse, TimelineResponse, SnapshotPruneBody, SnapshotPruneResponse, SnapshotStorageResponse, RewindBody, RewindPreview, RewindResponse, RewindStepsResponse, StepRewindPreview, UndoRewindResponse } from '@ode/server'
import type { FileEditResponse, FileSaveBody, FileSaveResponse } from '@ode/server'
import type { ChildControlBody, ChildControlResponse } from '@ode/server'
import { LongTaskClientMethods } from './client-long-tasks'

export abstract class RewindClientMethods extends LongTaskClientMethods {
  /** what rewinding to the user message at stored index `index` would restore and drop */
  rewindPreview(id: string, index: number) {
    return this.req<RewindPreview>('GET', `/api/sessions/${id}/rewind?index=${index}`)
  }
  /** rewind code, conversation or both to the user message at `b.index` (refused while busy); files changed since the agent's last edit are kept unless `overwriteChanged` */
  rewind(id: string, b: RewindBody) {
    return this.req<RewindResponse>('POST', `/api/sessions/${id}/rewind`, b)
  }
  /** the chat's restore points, newest first (one per rewind that touched files) */
  restorePoints(id: string) {
    return this.req<RestorePointsResponse>('GET', `/api/sessions/${id}/restore-points`)
  }
  /** undo a rewind (default the newest): files still as the rewind left them go back, others are kept (refused while busy) */
  undoRewind(id: string, restorePoint?: number) {
    return this.req<UndoRewindResponse>('POST', `/api/sessions/${id}/rewind/undo`, restorePoint === undefined ? {} : { id: restorePoint })
  }
  /** a file of this chat's folder for the editable panel (text + the version hash a save names), or why it can't be edited */
  fileForEdit(id: string, file: string) {
    return this.req<FileEditResponse>('GET', `/api/sessions/${id}/file/edit?path=${encodeURIComponent(file)}`)
  }
  /** save a hand edit; 'conflict' when the file changed on disk since `baseHash` (nothing written). Undo with `undoRewind(id, r.restorePoint)` */
  saveFile(id: string, b: FileSaveBody) {
    return this.req<FileSaveResponse>('POST', `/api/sessions/${id}/file/save`, b)
  }
  /** the edit steps (tool calls) this chat can go back to */
  rewindSteps(id: string) {
    return this.req<RewindStepsResponse>('GET', `/api/sessions/${id}/rewind/steps`)
  }
  /** what going back to just before tool call `step` would do; apply with `rewind(id, { index, step })` */
  stepRewindPreview(id: string, step: string, conversation = false) {
    return this.req<StepRewindPreview>('GET', `/api/sessions/${id}/rewind/step?step=${encodeURIComponent(step)}${conversation ? '&conversation=1' : ''}`)
  }
  /** every message / step you can go back to and the restore points (undo and redo ones too) */
  timeline(id: string) {
    return this.req<TimelineResponse>('GET', `/api/sessions/${id}/timeline`)
  }
  /** one file's diff preview (now → after going back to message `index`, step `step` or restore point `point`); capped and redacted */
  rewindDiff(id: string, file: string, at: { index?: number; step?: string; point?: number }) {
    const q = at.step ? `step=${encodeURIComponent(at.step)}` : at.point !== undefined ? `point=${at.point}` : `index=${at.index ?? ''}`
    return this.req<RewindDiffResponse>('GET', `/api/sessions/${id}/rewind/diff?path=${encodeURIComponent(file)}&${q}`)
  }
  /** rewind snapshot storage (per chat / total) and the caps */
  snapshotStorage() {
    return this.req<SnapshotStorageResponse>('GET', '/api/snapshots')
  }
  /** apply the caps now (lower caps in `budget` for this run only); removes records only, reports freed bytes */
  pruneSnapshots(budget?: SnapshotPruneBody['budget']) {
    return this.req<SnapshotPruneResponse>('POST', '/api/snapshots/prune', budget ? { budget } : {})
  }
  /** Operate an active team member only, without waking a finished worker. */
  controlAgent(id: string, childId: string, b: ChildControlBody) {
    return this.req<ChildControlResponse>('POST', `/api/sessions/${id}/agents/${childId}/control`, b)
  }
  /** message a sub-agent — steers it while it runs, wakes it up (same session) after it ended */
  messageAgent(id: string, childId: string, b: ChildMessageBody) {
    return this.req<ChildMessageResponse>('POST', `/api/sessions/${id}/agents/${childId}/message`, b)
  }
  /** stop just this sub-agent (the parent turn goes on) */
  stopAgent(id: string, childId: string) {
    return this.req<ChildStopResponse>('POST', `/api/sessions/${id}/agents/${childId}/stop`)
  }
}
