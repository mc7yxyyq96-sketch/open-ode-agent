/**
 * INV-2f 「时光倒流」 slice 6: the chat's timeline — every user message you can go back to (with the files its turn
 * changed, its edit steps and what it did to the agent shell) plus the restore points (undo and redo points included),
 * newest last for messages and newest first for points. Read-only; the dialogs do the rewinding.
 */
import path from 'node:path'
import { shellChange, type ShellChange } from './agent-shell'
import { rewindTargets, userText, type CheckpointStore, type StepInfo } from './checkpoints'
import { listRestorePoints, type RestorePointView } from './restore-point'
import { editStepLabel } from './step-rewind'
import type { SessionStore } from './store'

export interface TimelineMessage {
  index: number
  prompt: string
  /** when its turn first changed something (unset: nothing recorded) */
  at?: string
  /** files the turn changed (relative to the chat folder) */
  files: string[]
  steps: Array<StepInfo & { files: string[] }>
  /** what the turn's state-only commands did to the agent shell (INV-2d) */
  shell?: ShellChange
  /** commands / tools a rewind does not undo */
  commands: number
}

export interface Timeline {
  messages: TimelineMessage[]
  points: Array<RestorePointView & { files: string[] }>
}

export function chatTimeline(store: SessionStore, cps: CheckpointStore, sessionId: string): Timeline {
  const s = store.get(sessionId)
  if (!s) throw new Error(`Unknown session ${sessionId}`)
  const rel = (p: string) => path.relative(s.meta.cwd, p) || p
  const all = cps.list(sessionId).filter((c) => c.index >= 0)
  const messages = rewindTargets(s.messages).map((index): TimelineMessage => {
    const cp = all.find((c) => c.index === index)
    const steps = (cp?.steps ?? []).filter((st) => Object.keys(st.files).length)
    const sh = cp?.actions.filter((a) => a.shell) ?? []
    const shell = sh.length ? shellChange(sh[0]!.shell!.before, sh.at(-1)!.shell!.after) : undefined
    return {
      index,
      prompt: userText(s.messages[index]).slice(0, 200),
      ...(cp ? { at: cp.createdAt } : {}),
      files: Object.keys(cp?.files ?? {}).map(rel).sort(),
      steps: steps.map((st, i) => ({ toolCallId: st.id, tool: st.tool, label: editStepLabel(st), position: i + 1, total: steps.length, files: Object.keys(st.files).map(rel) })),
      ...(shell ? { shell } : {}),
      commands: cp?.actions.filter((a) => !a.shell).length ?? 0,
    }
  })
  return { messages, points: listRestorePoints(cps, sessionId).map((p) => ({ ...p, files: p.files.map(rel) })) }
}
