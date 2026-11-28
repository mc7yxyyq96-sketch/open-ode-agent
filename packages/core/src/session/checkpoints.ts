import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ModelMessage } from 'ai'
import type { SessionStore } from './store'
import { recordsFrom, saveRestorePoint, sealRecords } from './restore-point'
import { applyStepRewind } from './step-rewind'
import { cutChat, type ChatSnapshot } from './chat-snapshot'
import type { ShellChange, ShellSnapshot } from './agent-shell'
import { planShell, rewindShell, shellNote, shellTarget } from './shell-rewind'

/** Files bigger than this are not snapshotted (the rewind dialog lists them as not restorable). */
export const CHECKPOINT_MAX_FILE_BYTES = 5 * 1024 * 1024

/** State of one file around the edits made for one user message. Hashes point into the blob store. */
export interface FileSnapshot {
  /** content before the first edit in this checkpoint; null = the file did not exist */
  before: string | null
  /** content after the last edit in this checkpoint; null = the file is gone; unset = not recorded yet */
  after?: string | null
  /** too large to snapshot: cannot be restored */
  tooLarge?: boolean
}

/** A side effect that cannot be undone (shell commands, MCP tools that act on the world). */
export interface CheckpointAction {
  tool: string
  summary: string
  /** INV-2b: how many edit steps of this checkpoint came before it (orders it against the steps) */
  seq?: number
  /** INV-2d: a state-only command (`cd` / `export` / `unset`): the agent shell before and after it (a rewind reverses it) */
  shell?: { before: ShellSnapshot; after: ShellSnapshot }
}

/** INV-2b: one file-changing tool call inside a checkpoint (a step you can rewind to) */
export interface EditStep {
  /** the tool call id */
  id: string
  tool: string
  at: string
  /** absolute path → the file just before / just after this call */
  files: Record<string, FileSnapshot>
}

/** What the agent changed while working on the user message at `index` (stored message index). */
export interface Checkpoint {
  index: number
  createdAt: string
  /** absolute path → snapshot */
  files: Record<string, FileSnapshot>
  actions: CheckpointAction[]
  /** INV-2b: the edit tool calls in order (checkpoints recorded before INV-2b have none) */
  steps?: EditStep[]
  /** INV-2a: a restore point (negative `index`): `before` = each file just before a rewind, `after` = what the rewind left */
  restore?: RestorePointInfo
}

/** INV-2a: what a restore point was saved for */
export interface RestorePointInfo {
  /** INV-2b: 'step' = a rewind to before one tool call (`toolCallId`; `prompt` is the step's label); INV-2c: 'undo' = undoing it (applying an 'undo' point = redo) */
  kind: 'rewind' | 'step' | 'undo' | 'edit'
  /** INV-2c: for 'undo' points, what redo re-applies (FE-a: 'edit' = a hand edit saved from the file panel) */
  undoes?: 'rewind' | 'step' | 'edit'
  /** INV-2c: the conversation to put back (messages cut by the rewind, or re-cut by a redo) */
  chat?: ChatSnapshot
  toolCallId?: string
  /** the user message the rewind went back to, and its start */
  toIndex: number
  prompt: string
  conversation: boolean
  /** INV-2d: the agent shell just before the rewind (undo puts its folder and non-secret variables back) */
  shell?: ShellSnapshot
  /** INV-2f: the step records (checkpoints from `toIndex` on) as they were before; applying the point puts them back
   * when they still are exactly as the rewind left them (`recordsSig`), so the step buttons come back after an undo */
  records?: Checkpoint[]
  recordsSig?: string
}

/** Content-addressed blobs plus one checkpoint record per user message that changed something. */
export interface CheckpointStore {
  /** store content, returns its sha256 (deduplicated) */
  putBlob(data: Buffer): string
  getBlob(hash: string): Buffer | undefined
  /** checkpoints of a session, oldest first */
  list(sessionId: string): Checkpoint[]
  /** insert or replace the checkpoint for (sessionId, cp.index) */
  save(sessionId: string, cp: Checkpoint): void
  /** drop checkpoints with index >= `index` (never restore points: their index is negative); returns how many were dropped */
  dropFrom(sessionId: string, index: number): number
  /** INV-2a: drop one checkpoint (a restore point once it is undone or too old) */
  remove(sessionId: string, index: number): void
}

export const blobHash = (data: Buffer) => createHash('sha256').update(data).digest('hex')

export class MemoryCheckpointStore implements CheckpointStore {
  private blobs = new Map<string, Buffer>()
  private cps = new Map<string, Checkpoint[]>()
  putBlob(data: Buffer) {
    const h = blobHash(data)
    if (!this.blobs.has(h)) this.blobs.set(h, Buffer.from(data))
    return h
  }
  getBlob(hash: string) {
    return this.blobs.get(hash)
  }
  list(sessionId: string) {
    return structuredClone(this.cps.get(sessionId) ?? [])
  }
  save(sessionId: string, cp: Checkpoint) {
    const list = (this.cps.get(sessionId) ?? []).filter((c) => c.index !== cp.index)
    list.push(structuredClone(cp))
    list.sort((a, b) => a.index - b.index)
    this.cps.set(sessionId, list)
  }
  remove(sessionId: string, index: number) {
    this.cps.set(sessionId, (this.cps.get(sessionId) ?? []).filter((c) => c.index !== index))
  }
  dropFrom(sessionId: string, index: number) {
    const list = this.cps.get(sessionId) ?? []
    const keep = list.filter((c) => c.index < index || (index >= 0 && c.index < 0))
    this.cps.set(sessionId, keep)
    return list.length - keep.length
  }
  /** INV-2g: chats that have records */
  checkpointSessions() {
    return [...this.cps.keys()].filter((id) => this.cps.get(id)?.length)
  }
  /** blob count (tests) */
  get blobCount() {
    return this.blobs.size
  }
}

export interface CheckpointErrorInfo {
  at: string
  phase: 'beforeEdit' | 'afterEdit' | 'action'
  index: number
  step?: string
  path?: string
  error: string
}

/** Read a file for snapshotting: hash, null when missing, 'too-large' when over the limit, 'unreadable' on I/O failure. */
function snapshotFile(store: CheckpointStore, file: string, maxBytes: number, onError?: (err: unknown) => void): string | null | 'too-large' | 'unreadable' {
  let st: fs.Stats
  try {
    st = fs.statSync(file)
  } catch (e: any) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null
    onError?.(e)
    return 'unreadable'
  }
  if (!st.isFile()) return null
  if (st.size > maxBytes) return 'too-large'
  try {
    return store.putBlob(fs.readFileSync(file))
  } catch (e: any) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null
    onError?.(e)
    return 'unreadable'
  }
}

/** INV-2a: the file as it is now, stored (null = missing) */
function snapshotNow(store: CheckpointStore, file: string): string | null | 'too-large' | 'unreadable' {
  return snapshotFile(store, file, CHECKPOINT_MAX_FILE_BYTES)
}

export const currentHash = (file: string): string | null => {
  try {
    return blobHash(fs.readFileSync(file))
  } catch {
    return null
  }
}

/**
 * Records file snapshots and irreversible actions while a session runs. The loop calls `beforeEdit`
 * right before an edit tool runs, `afterEdit` after it, and `action` for every executed exec tool.
 */
export class CheckpointRecorder {
  readonly errors: CheckpointErrorInfo[] = []
  private failedBefore = new Map<string, Set<string>>()

  constructor(
    private store: CheckpointStore,
    private sessionId: string,
    private maxBytes = CHECKPOINT_MAX_FILE_BYTES,
    private onError?: (info: CheckpointErrorInfo) => void,
  ) {}

  private noteError(phase: CheckpointErrorInfo['phase'], index: number, err: unknown, step?: string, filePath?: string) {
    const info: CheckpointErrorInfo = {
      at: new Date().toISOString(),
      phase,
      index,
      ...(step ? { step } : {}),
      ...(filePath ? { path: filePath } : {}),
      error: err instanceof Error ? err.message : String(err),
    }
    this.errors.push(info)
    if (this.errors.length > 50) this.errors.splice(0, this.errors.length - 50)
    try {
      this.onError?.(info)
    } catch {}
  }

  private load(index: number): Checkpoint {
    return this.store.list(this.sessionId).find((c) => c.index === index) ?? { index, createdAt: new Date().toISOString(), files: {}, actions: [] }
  }
  /** `step` (INV-2b): the tool call id, so the call can be rewound on its own */
  beforeEdit(index: number, paths: string[], step?: string, tool = '') {
    const failKey = `${index}:${step ?? ''}`
    const markFail = (p: string) => {
      let set = this.failedBefore.get(failKey)
      if (!set) this.failedBefore.set(failKey, (set = new Set()))
      set.add(p)
    }
    let cp: Checkpoint
    try {
      cp = this.load(index)
    } catch (e) {
      markFail('*')
      this.noteError('beforeEdit', index, e, step)
      return
    }
    let changed = false
    const hadStep = step ? !!cp.steps?.some((x) => x.id === step) : false
    let st = step ? cp.steps?.find((x) => x.id === step) : undefined
    if (step && !st) st = { id: step, tool, at: new Date().toISOString(), files: {} }
    for (const p of paths) {
      if (cp.files[p] && (!st || st.files[p])) continue
      const h = snapshotFile(this.store, p, this.maxBytes, (e) => this.noteError('beforeEdit', index, e, step, p))
      if (h === 'unreadable') {
        markFail(p)
        continue
      }
      const snap: FileSnapshot = h === 'too-large' ? { before: null, tooLarge: true } : { before: h }
      if (!cp.files[p]) cp.files[p] = snap
      if (st && !st.files[p]) st.files[p] = { ...snap }
      changed = true
    }
    if (step && st && !hadStep && Object.keys(st.files).length > 0) {
      cp.steps = [...(cp.steps ?? []), st]
      changed = true
    }
    if (!changed) return
    try {
      this.store.save(this.sessionId, cp)
    } catch (e) {
      markFail('*')
      this.noteError('beforeEdit', index, e, step)
    }
  }
  afterEdit(index: number, paths: string[], step?: string) {
    const failKey = `${index}:${step ?? ''}`
    const failed = this.failedBefore.get(failKey)
    this.failedBefore.delete(failKey)
    if (failed?.has('*')) return
    let cp: Checkpoint
    try {
      cp = this.load(index)
    } catch (e) {
      this.noteError('afterEdit', index, e, step)
      return
    }
    const st = step ? cp.steps?.find((x) => x.id === step) : undefined
    if (step && !st) return
    let changed = false
    for (const p of paths) {
      if (failed?.has(p)) continue
      const f = cp.files[p]
      if (!f || f.tooLarge) continue
      const h = snapshotFile(this.store, p, this.maxBytes, (e) => this.noteError('afterEdit', index, e, step, p))
      if (h === 'unreadable') continue
      if (h === 'too-large') cp.files[p] = { ...f, tooLarge: true }
      else f.after = h
      const sf = st?.files[p]
      if (sf && !sf.tooLarge) st!.files[p] = h === 'too-large' ? { ...sf, tooLarge: true } : { ...sf, after: h }
      changed = true
    }
    if (!changed) return
    try {
      this.store.save(this.sessionId, cp)
    } catch (e) {
      this.noteError('afterEdit', index, e, step)
    }
  }
  action(index: number, a: CheckpointAction) {
    try {
      const cp = this.load(index)
      cp.actions.push({ ...a, seq: cp.steps?.length ?? 0 })
      this.store.save(this.sessionId, cp)
    } catch (e) {
      this.noteError('action', index, e)
    }
  }
  /** INV-2d: the agent shell changed: noted on that command's action (recorded just before it ran); `shown` = the command without secret values */
  shell(index: number, command: string, shown: string, before: ShellSnapshot, after: ShellSnapshot) {
    const cp = this.load(index)
    const a = [...cp.actions].reverse().find((x) => (x.summary === command || x.summary === command.slice(0, 200)) && !x.shell)
    if (a) Object.assign(a, { summary: shown, shell: { before, after } })
    else cp.actions.push({ tool: 'Bash', summary: shown, seq: cp.steps?.length ?? 0, shell: { before, after } })
    this.store.save(this.sessionId, cp)
  }
}

export type RewindFileAction = 'restore' | 'delete' | 'recreate' | 'unchanged' | 'unavailable'

export interface RewindFile {
  path: string
  action: RewindFileAction
  /** the file changed after the agent's last edit (by you or a shell command); restoring discards that */
  changedOutside?: boolean
}

export interface RewindPlan {
  index: number
  /** text of the user message being rewound to (refilled into the composer) */
  prompt: string
  files: RewindFile[]
  /** commands and other side effects since that message that a rewind cannot undo */
  irreversible: Array<CheckpointAction & { index: number }>
  /** stored messages a conversation rewind removes */
  messagesRemoved: number
  /** INV-2d: what a code rewind changes in the agent shell (folder, variables; no secret values) */
  shell?: ShellChange
}

export interface RewindOptions {
  code: boolean
  conversation: boolean
  /** INV-2a: also overwrite files changed after the agent's last edit (default: kept as they are; deleted ones are recreated) */
  overwriteChanged?: boolean
  /** INV-2b: rewind the code to just before this tool call (its id) instead of the whole message; code only */
  step?: string
}

export interface RewindResult extends RewindPlan, Omit<RewindOptions, 'step'> {
  /** files written or deleted */
  restored: string[]
  /** files that could not be restored, with the reason */
  failed: Array<{ path: string; error: string }>
  /** INV-2a: files changed after the agent's last edit that were left as they are (overwriteChanged was off) */
  kept: string[]
  /** INV-2a: the restore point holding every file as it was just before this rewind (undo with `undoRewind`) */
  restorePoint?: number
  /** INV-2b: set for a rewind to before one tool call */
  step?: StepInfo
  /** INV-2c: a step + conversation rewind cut the chat mid-turn at stored message `at` (`widened`: sibling calls of the same reply went too) */
  chat?: { at: number; widened: boolean }
}

/** INV-2b: a step as the rewind dialog / notice shows it */
export interface StepInfo {
  toolCallId: string
  tool: string
  /** e.g. `Edit greet.js` */
  label: string
  /** 1-based position among the message's edit steps, and how many there are */
  position: number
  total: number
}

interface RewindInput {
  store: SessionStore
  checkpoints: CheckpointStore
  sessionId: string
  index: number
}

/** A rewind note travels with the next user message so the model knows the files moved under it. */
export const REWIND_NOTE_TAG = 'system-reminder'

export function userText(m: ModelMessage | undefined): string {
  if (!m || m.role !== 'user') return ''
  const c: any = m.content
  if (typeof c === 'string') return c
  return (c as any[])
    .filter((p) => p.type === 'text' && !String(p.text).startsWith(`<${REWIND_NOTE_TAG}>`))
    .map((p) => p.text)
    .join('')
}

/** Indexes of stored user messages a session can be rewound to. */
export function rewindTargets(messages: ModelMessage[]): number[] {
  return messages.flatMap((m, i) => (m.role === 'user' ? [i] : []))
}

/** For each file: what putting it back to its `first` snapshot would do (`last` = the agent's last write; INV-2b shares this). */
export function fileActions(first: Map<string, FileSnapshot>, last: Map<string, FileSnapshot>, tooLarge: Set<string>): RewindFile[] {
  const files: RewindFile[] = []
  for (const [p, f] of first) {
    if (f.tooLarge || tooLarge.has(p)) {
      files.push({ path: p, action: 'unavailable' })
      continue
    }
    const now = currentHash(p)
    const lastAfter = last.get(p)?.after
    const changedOutside = lastAfter !== undefined && lastAfter !== now
    const action: RewindFileAction = now === f.before ? 'unchanged' : f.before === null ? 'delete' : now === null ? 'recreate' : 'restore'
    // nothing to do for files already back to (or never moved from) their earlier state
    if (action !== 'unchanged') files.push({ path: p, action, ...(changedOutside ? { changedOutside } : {}) })
  }
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

/** What rewinding to the user message at `index` would do, without touching anything. */
export function planRewind({ store, checkpoints, sessionId, index }: RewindInput): RewindPlan {
  const s = store.get(sessionId)
  if (!s) throw new Error(`Unknown session ${sessionId}`)
  const target = s.messages[index]
  if (!Number.isInteger(index) || !target || target.role !== 'user') throw new Error(`message ${index} is not a user message`)
  const later = checkpoints.list(sessionId).filter((c) => c.index >= index && c.index >= 0)
  const first = new Map<string, FileSnapshot>()
  const last = new Map<string, FileSnapshot>()
  for (const cp of later)
    for (const [p, f] of Object.entries(cp.files)) {
      if (!first.has(p)) first.set(p, f)
      last.set(p, f)
    }
  const files = fileActions(first, last, new Set(later.flatMap((c) => Object.keys(c.files).filter((p) => c.files[p]!.tooLarge))))
  return {
    index,
    prompt: userText(target),
    files,
    irreversible: later.flatMap((c) => c.actions.filter((a) => !a.shell).map(({ seq: _s, ...a }) => ({ ...a, index: c.index }))),
    messagesRemoved: s.messages.length - index,
    ...withShell(planShell(store, sessionId, shellTarget(checkpoints, sessionId, index))),
  }
}

/**
 * Rewind to the user message at `index`: `code` puts every file the agent edited since then back the way
 * it was before that message; `conversation` drops that message and everything after it. Shell commands
 * are not undone (they are listed in the plan); INV-2d: a code rewind puts the agent shell's folder / variables back.
 */
export function applyRewind(o: RewindInput & RewindOptions): RewindResult {
  if (o.step) return applyStepRewind({ ...o, step: o.step })
  if (!o.code && !o.conversation) throw new Error('nothing to rewind: pick code, conversation or both')
  const plan = planRewind(o)
  const restored: string[] = []
  const failed: RewindResult['failed'] = []
  const kept: string[] = []
  const saved: Record<string, FileSnapshot> = {}
  let restorePoint: number | undefined
  if (o.code) {
    const first = new Map<string, FileSnapshot>()
    for (const cp of o.checkpoints.list(o.sessionId).filter((c) => c.index >= o.index && c.index >= 0))
      for (const [p, f] of Object.entries(cp.files)) if (!first.has(p)) first.set(p, f)
    restoreFiles(o.checkpoints, plan.files, first, o.overwriteChanged === true, { restored, failed, kept, saved })
  }
  const sh = o.code ? rewindShell(o.store, o.sessionId, shellTarget(o.checkpoints, o.sessionId, o.index)) : {}
  const s = o.store.get(o.sessionId)!
  // INV-2c: the cut-off messages (and their notes) go in the restore point, so undo can bring them back; saved
  // before any checkpoint is dropped, so the overwritten files' blobs are referenced (not pruned)
  const chat: ChatSnapshot | undefined = o.conversation ? cutChat(o.store, o.sessionId, o.index) : undefined
  const records = recordsFrom(o.checkpoints, o.sessionId, o.index) // INV-2f
  if (Object.keys(saved).length || chat || sh.saved)
    restorePoint = saveRestorePoint(o.checkpoints, o.sessionId, saved, { kind: 'rewind', toIndex: o.index, prompt: plan.prompt.slice(0, 300), conversation: o.conversation, records, ...(chat ? { chat } : {}), ...(sh.saved ? { shell: sh.saved } : {}) })
  if (o.conversation) {
    o.store.updateMeta(o.sessionId, { rewindNote: undefined })
    const dropped = o.checkpoints.list(o.sessionId).filter((c) => c.index >= o.index && c.index >= 0)
    o.checkpoints.dropFrom(o.sessionId, o.index)
    // conversation only: the agent's edits stay on disk, so keep them undoable from the previous message
    // (INV-2a: so do the files a code rewind kept because you changed them)
    const prevUser = rewindTargets(s.messages.slice(0, o.index)).at(-1)
    const fold = (p: string) => !o.code || kept.includes(p)
    if (dropped.some((cp) => Object.keys(cp.files).some(fold) || (!o.code && cp.actions.length)) && prevUser !== undefined) {
      const into = o.checkpoints.list(o.sessionId).find((c) => c.index === prevUser) ?? { index: prevUser, createdAt: new Date().toISOString(), files: {}, actions: [] }
      for (const cp of dropped) {
        for (const [p, f] of Object.entries(cp.files)) if (fold(p)) into.files[p] = into.files[p] ? { ...into.files[p], after: f.after, ...(f.tooLarge ? { tooLarge: true } : {}) } : f
        if (!o.code) into.actions.push(...cp.actions)
      }
      o.checkpoints.save(o.sessionId, into)
    }
  } else if (o.code && restored.length) {
    // the conversation still shows the edits: tell the model on its next turn
    const cwd = o.store.get(o.sessionId)!.meta.cwd
    const list = restored.map((p) => path.relative(cwd, p) || p).join(', ')
    const prev = o.store.get(o.sessionId)!.meta.rewindNote
    const note = `The user rewound the code to how it was before message ${o.index} ("${plan.prompt.slice(0, 80)}"). These files were restored and may differ from what this conversation shows: ${list}. Read them again before editing.`
    o.store.updateMeta(o.sessionId, { rewindNote: prev ? `${prev}\n${note}` : note })
    // later edits now start from the restored state (INV-2a: the kept files keep their history)
    if (!kept.length) o.checkpoints.dropFrom(o.sessionId, o.index)
    else
      for (const cp of o.checkpoints.list(o.sessionId).filter((c) => c.index >= o.index && c.index >= 0)) {
        const files = Object.fromEntries(Object.entries(cp.files).filter(([p]) => kept.includes(p)))
        if (Object.keys(files).length) o.checkpoints.save(o.sessionId, { ...cp, files, actions: [] })
        else o.checkpoints.remove(o.sessionId, cp.index)
      }
  }
  if (sh.change) addRewindNote(o.store, o.sessionId, shellNote(sh.change))
  if (restorePoint !== undefined) sealRecords(o.checkpoints, o.sessionId, restorePoint)
  const { shell: _p, ...rest } = plan
  return { ...rest, code: o.code, conversation: o.conversation, restored, failed, kept, ...withShell(sh.change), ...(restorePoint !== undefined ? { restorePoint } : {}) }
}

const withShell = (c?: ShellChange) => (c ? { shell: c } : {})
/** add a line to the note the model gets with the next user message */
export function addRewindNote(store: SessionStore, id: string, note: string) {
  const prev = store.get(id)?.meta.rewindNote
  store.updateMeta(id, { rewindNote: prev ? `${prev}\n${note}` : note })
}

/** Put each planned file back to its `first` snapshot; files changed since are kept unless `overwrite` (INV-2a); what is overwritten goes in `out.saved`. */
export function restoreFiles(
  cps: CheckpointStore,
  files: RewindFile[],
  first: Map<string, FileSnapshot>,
  overwrite: boolean,
  out: { restored: string[]; failed: RewindResult['failed']; kept: string[]; saved: Record<string, FileSnapshot> },
): void {
  const { restored, failed, kept, saved } = out
  for (const f of files) {
    if (f.action === 'unchanged') continue
    if (f.action === 'unavailable') {
      failed.push({ path: f.path, error: 'too large to snapshot' })
      continue
    }
    // INV-2a: someone changed it after the agent's last edit — never thrown away unless asked
    // (a file deleted since is recreated: nothing on disk is lost, and undo deletes it again)
    if (f.changedOutside && f.action !== 'recreate' && !overwrite) {
      kept.push(f.path)
      continue
    }
    const snap = first.get(f.path)!
    try {
      // INV-2a: keep what is there now (deduplicated blob) before touching it, so the rewind can be undone
      const now = snapshotNow(cps, f.path)
      if (now === 'too-large') throw new Error('changed to over 5 MB since; not overwritten')
      if (now === 'unreadable') throw new Error('could not read current file before restore')
      saved[f.path] = { before: now, after: snap.before }
      if (snap.before === null) fs.rmSync(f.path, { force: true })
      else {
        const data = cps.getBlob(snap.before)
        if (!data) throw new Error('snapshot missing')
        fs.mkdirSync(path.dirname(f.path), { recursive: true })
        fs.writeFileSync(f.path, data)
      }
      restored.push(f.path)
    } catch (e: any) {
      if (saved[f.path] && currentHash(f.path) === saved[f.path]!.before) delete saved[f.path]
      failed.push({ path: f.path, error: e?.message ?? String(e) })
    }
  }
}
