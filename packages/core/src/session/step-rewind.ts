/**
 * INV-2b 「时光倒流」 slice 2: a step = one file-changing tool call. The recorder keeps, per checkpoint, each edit call's
 * files just before / after it (`Checkpoint.steps`, same deduplicated blobs), so the code can go back to just before
 * any single call — the message, the conversation and the edits before that call stay. Same safety as a message
 * rewind (INV-2a): files changed since the agent's last edit are kept unless asked, and a restore point makes it undoable.
 */
import path from 'node:path'
import type { Checkpoint, EditStep, CheckpointStore, FileSnapshot, RewindFile, RewindPlan, RewindResult, StepInfo } from './checkpoints'
import { addRewindNote, applyRewind, fileActions, restoreFiles, userText } from './checkpoints'
import { cutChat, type ChatSnapshot } from './chat-snapshot'
import { planShell, rewindShell, shellNote, shellTarget } from './shell-rewind'
import { recordsFrom, saveRestorePoint, sealRecords } from './restore-point'
import type { SessionStore } from './store'

export interface StepRewindInput {
  store: SessionStore
  checkpoints: CheckpointStore
  sessionId: string
  /** the tool call id */
  step: string
}

export interface StepRewindPlan extends RewindPlan {
  step: StepInfo
  /** INV-2c: also cutting the conversation: where (stored index), and whether calls made together with this one (same
   * model reply) go too (`widened`: the code goes back to before the first of them) */
  chat?: { at: number; widened: boolean }
}

/**
 * INV-2c: where the conversation is cut for a step, so no tool call is left without its result: before the model reply
 * that made the call (its sibling calls go too). A reply that is the message's first answer cuts the message itself.
 */
export function stepChatCut(o: StepRewindInput): { at: number; first: string; whole: boolean; index: number } {
  const s = o.store.get(o.sessionId)
  const loc = locateStep(o.checkpoints, o.sessionId, o.step)
  if (!s || !loc) throw new Error(`no recorded edit step ${o.step}`)
  const { cp } = loc
  for (let i = cp.index + 1; i < s.messages.length; i++) {
    const m = s.messages[i]!
    if (m.role === 'user') break
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue
    const ids = (m.content as any[]).filter((p) => p.type === 'tool-call').map((p) => p.toolCallId as string)
    if (!ids.includes(o.step)) continue
    const first = cp.steps!.find((st) => ids.includes(st.id))!.id
    return { at: i === cp.index + 1 ? cp.index : i, first, whole: i === cp.index + 1, index: cp.index }
  }
  throw new Error('this step is not in this conversation (a helper agent made it): rewind the code only')
}

/** `Edit greet.js` / `MultiEdit a.ts, b.ts +1` */
export function editStepLabel(st: EditStep): string {
  const names = Object.keys(st.files).map((p) => path.basename(p))
  return `${st.tool || 'Edit'} ${names.slice(0, 2).join(', ')}${names.length > 2 ? ` +${names.length - 2}` : ''}`.trim()
}

/** INV-2e: the checkpoint holding tool call `step` and its position there */
export function locateStep(cps: CheckpointStore, sessionId: string, step: string) {
  const all = cps.list(sessionId).filter((c) => c.index >= 0)
  for (const cp of all) {
    const position = cp.steps?.findIndex((s) => s.id === step) ?? -1
    if (position >= 0) return { all, cp, position }
  }
  return undefined
}

/** every edit step of a session that can still be rewound to: tool call id → info (desktop shows the button on those) */
export function rewindableSteps(cps: CheckpointStore, sessionId: string): Array<StepInfo & { index: number }> {
  return cps
    .list(sessionId)
    .filter((c) => c.index >= 0)
    .flatMap((cp) => (cp.steps ?? []).filter((s) => Object.keys(s.files).length).map((s, i, a) => ({ index: cp.index, ...info(s, i, a.length) })))
}
const info = (st: EditStep, i: number, total: number): StepInfo => ({ toolCallId: st.id, tool: st.tool, label: editStepLabel(st), position: i + 1, total })

/** the file states a step rewind goes back to: steps from the target on, then later messages' checkpoints */
export function stepScope(all: Checkpoint[], cp: Checkpoint, position: number) {
  const events: Array<Record<string, FileSnapshot>> = [...cp.steps!.slice(position).map((s) => s.files), ...all.filter((c) => c.index > cp.index).map((c) => c.files)]
  const first = new Map<string, FileSnapshot>()
  const last = new Map<string, FileSnapshot>()
  const tooLarge = new Set<string>()
  for (const files of events)
    for (const [p, f] of Object.entries(files)) {
      if (!first.has(p)) first.set(p, f)
      last.set(p, f)
      if (f.tooLarge) tooLarge.add(p)
    }
  return { first, last, tooLarge }
}

/** What rewinding the code to just before tool call `step` would do, without touching anything. */
export function planStepRewind(o: StepRewindInput & { conversation?: boolean }): StepRewindPlan {
  if (o.conversation) {
    const cut = stepChatCut(o)
    const p = planStepRewind({ ...o, step: cut.first, conversation: false })
    return { ...p, messagesRemoved: o.store.get(o.sessionId)!.messages.length - cut.at, chat: { at: cut.at, widened: cut.first !== o.step } }
  }
  const s = o.store.get(o.sessionId)
  if (!s) throw new Error(`Unknown session ${o.sessionId}`)
  const at = locateStep(o.checkpoints, o.sessionId, o.step)
  if (!at) throw new Error(`no recorded edit step ${o.step}`)
  const { all, cp, position } = at
  const { first, last, tooLarge } = stepScope(all, cp, position)
  const files: RewindFile[] = fileActions(first, last, tooLarge)
  const irreversible = [
    ...cp.actions.filter((a) => !a.shell && (a.seq === undefined || a.seq > position)).map(({ seq: _s, ...a }) => ({ ...a, index: cp.index })),
    ...all.filter((c) => c.index > cp.index).flatMap((c) => c.actions.filter((a) => !a.shell).map(({ seq: _s, ...a }) => ({ ...a, index: c.index }))),
  ]
  const steps = cp.steps!.filter((x) => Object.keys(x.files).length)
  const pos = Math.max(0, steps.findIndex((x) => x.id === o.step))
  const shell = planShell(o.store, o.sessionId, shellTarget(o.checkpoints, o.sessionId, cp.index, position))
  return { index: cp.index, prompt: userText(s.messages[cp.index]), files, irreversible, messagesRemoved: 0, step: info(cp.steps![position]!, pos, steps.length), ...(shell ? { shell } : {}) }
}

/**
 * Rewind the code to just before tool call `step`: files that call or any later one changed go back; the conversation
 * stays (the model gets a note). Restored files leave the later step records (they start again from here); kept ones
 * keep their history. Undo with `undoRewind`.
 */
export function applyStepRewind(o: StepRewindInput & { overwriteChanged?: boolean; conversation?: boolean }): RewindResult {
  // INV-2c: with the conversation, cut before the reply that made the call (code: before the first call of that reply)
  const cut = o.conversation ? stepChatCut(o) : undefined
  const target = o.step
  if (cut?.whole) {
    const { step } = planStepRewind({ ...o, step: cut.first, conversation: false })
    const r = applyRewind({ store: o.store, checkpoints: o.checkpoints, sessionId: o.sessionId, index: cut.index, code: true, conversation: true, overwriteChanged: o.overwriteChanged === true })
    return { ...r, step }
  }
  if (cut) o = { ...o, step: cut.first }
  const plan = planStepRewind({ ...o, conversation: false })
  const { all, cp, position } = locateStep(o.checkpoints, o.sessionId, o.step)!
  const out = { restored: [] as string[], failed: [] as RewindResult['failed'], kept: [] as string[], saved: {} as Record<string, FileSnapshot> }
  restoreFiles(o.checkpoints, plan.files, stepScope(all, cp, position).first, o.overwriteChanged === true, out)
  const sh = rewindShell(o.store, o.sessionId, shellTarget(o.checkpoints, o.sessionId, cp.index, position)) // INV-2d
  // the restore point (with the cut-off messages, INV-2c) is saved before any record goes, so its blobs stay referenced
  const removed = cut ? o.store.get(o.sessionId)!.messages.length - cut.at : 0
  const chat: ChatSnapshot | undefined = cut ? cutChat(o.store, o.sessionId, cut.at) : undefined
  const records = recordsFrom(o.checkpoints, o.sessionId, cp.index) // INV-2f: so undo brings the step buttons back
  const restorePoint =
    Object.keys(out.saved).length || chat || sh.saved
      ? saveRestorePoint(o.checkpoints, o.sessionId, out.saved, { kind: 'step', toolCallId: o.step, toIndex: cp.index, prompt: plan.step.label, conversation: !!cut, records, ...(chat ? { chat } : {}), ...(sh.saved ? { shell: sh.saved } : {}) })
      : undefined
  const gone = new Set(out.restored)
  if (gone.size) {
    // the target message: steps from here on forget the restored files; its summary ends where the files are now
    const earlier = cp.steps!.slice(0, position)
    const steps = cp.steps!.map((st, i) => (i < position ? st : { ...st, files: Object.fromEntries(Object.entries(st.files).filter(([p]) => !gone.has(p))) }))
    const files = { ...cp.files }
    for (const p of gone) {
      if (!files[p]) continue
      const before = earlier.find((st) => st.files[p])
      if (before) files[p] = { ...files[p]!, after: out.saved[p]!.after }
      else delete files[p]
    }
    o.checkpoints.save(o.sessionId, { ...cp, files, steps: steps.filter((st, i) => i < position || Object.keys(st.files).length) })
    for (const c of all.filter((x) => x.index > cp.index)) {
      const files = Object.fromEntries(Object.entries(c.files).filter(([p]) => !gone.has(p)))
      const steps = c.steps?.map((st) => ({ ...st, files: Object.fromEntries(Object.entries(st.files).filter(([p]) => !gone.has(p))) })).filter((st) => Object.keys(st.files).length)
      if (!Object.keys(files).length && !c.actions.length) o.checkpoints.remove(o.sessionId, c.index)
      else o.checkpoints.save(o.sessionId, { ...c, files, ...(steps ? { steps } : {}) })
    }
    const s = o.store.get(o.sessionId)!
    const list = out.restored.map((p) => path.relative(s.meta.cwd, p) || p).join(', ')
    const note = `The user rewound the code to just before your step "${plan.step.label}" (step ${plan.step.position} of ${plan.step.total} for message ${cp.index}). These files were restored and may differ from what this conversation shows: ${list}. Read them again before editing.`
    o.store.updateMeta(o.sessionId, { rewindNote: s.meta.rewindNote ? `${s.meta.rewindNote}\n${note}` : note })
  }
  if (cut) {
    // later messages are gone from the chat: what is left of their records (kept files, commands) joins this message
    const into = o.checkpoints.list(o.sessionId).find((c) => c.index === cp.index)!
    for (const c of o.checkpoints.list(o.sessionId).filter((x) => x.index > cp.index)) {
      for (const [p, f] of Object.entries(c.files)) into.files[p] = into.files[p] ? { ...into.files[p]!, after: f.after, ...(f.tooLarge ? { tooLarge: true } : {}) } : f
      into.steps = [...(into.steps ?? []), ...(c.steps ?? [])]
      into.actions.push(...c.actions.map(({ seq: _s, ...a }) => a))
    }
    o.checkpoints.save(o.sessionId, into)
    o.checkpoints.dropFrom(o.sessionId, cp.index + 1)
    const note = `The user rewound the conversation to just before your step "${plan.step.label}": that call and everything after it are gone from this chat.`
    const m = o.store.get(o.sessionId)!.meta
    o.store.updateMeta(o.sessionId, { rewindNote: m.rewindNote ? `${m.rewindNote}\n${note}` : note })
  }
  if (sh.change) addRewindNote(o.store, o.sessionId, shellNote(sh.change))
  if (restorePoint !== undefined) sealRecords(o.checkpoints, o.sessionId, restorePoint)
  const { shell: _p, ...rest } = plan
  return { ...rest, ...(sh.change ? { shell: sh.change } : {}), messagesRemoved: removed, code: true, conversation: !!cut, restored: out.restored, failed: out.failed, kept: out.kept, ...(cut ? { chat: { at: cut.at, widened: cut.first !== target } } : {}), ...(restorePoint !== undefined ? { restorePoint } : {}) }
}
