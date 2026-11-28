/**
 * INV-2a 「时光倒流」 slice 1: restore points. Before a rewind writes or deletes a file it keeps the file as it is right
 * then (content-addressed, deduplicated blobs shared with the checkpoints), so every rewind can be undone; files you
 * changed after the agent's last edit are kept unless you ask (`overwriteChanged`). A restore point is a checkpoint
 * record at a negative index (`-1, -2, …`, newest = lowest), so its blobs are counted like any other and survive
 * pruning; step checkpoints (index ≥ 0), review and fork ignore it. At most `RESTORE_POINTS_MAX` per chat.
 * Undo puts back only files still exactly as the rewind left them; anything changed since is kept and reported.
 * INV-2c: a point can also hold the conversation it cut, and undoing leaves a point that redoes.
 * Clean-room; ideas from Claude Code /rewind (which overwrites and cannot be undone) and Cursor checkpoints.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Checkpoint, CheckpointStore, FileSnapshot, RestorePointInfo } from './checkpoints'
import { addRewindNote, currentHash, rewindTargets } from './checkpoints'
import { applyChat, type ChatSnapshot } from './chat-snapshot'
import type { ShellChange } from './agent-shell'
import { rewindShell, shellNote } from './shell-rewind'
import { shellOf } from './agent-shell'
import type { SessionStore } from './store'

export const RESTORE_POINTS_MAX = 10

export interface RestorePointView extends Omit<RestorePointInfo, 'chat' | 'shell' | 'records' | 'recordsSig'> {
  /** INV-2d: the point also puts the agent shell back */
  shell?: true
  /** INV-2c: messages the point puts back (0 = it cuts the conversation again) */
  chatMessages?: number
  id: number
  at: string
  /** absolute paths it can put back */
  files: string[]
}

const points = (cps: CheckpointStore, sessionId: string) => cps.list(sessionId).filter((c) => c.index < 0 && c.restore)

/** save a restore point; returns its id (a negative index). The oldest beyond the cap are dropped. */
export function saveRestorePoint(cps: CheckpointStore, sessionId: string, files: Record<string, FileSnapshot>, info: RestorePointInfo, now = Date.now()): number {
  const all = cps.list(sessionId).filter((c) => c.index < 0)
  const id = Math.min(0, ...all.map((c) => c.index)) - 1
  cps.save(sessionId, { index: id, createdAt: new Date(now).toISOString(), files, actions: [], restore: info })
  const live = points(cps, sessionId).sort((a, b) => a.index - b.index)
  for (const old of live.slice(RESTORE_POINTS_MAX)) cps.remove(sessionId, old.index)
  return id
}

/** INV-2f: the step records from message `from` on (what a rewind changes in the bookkeeping) */
export const recordsFrom = (cps: CheckpointStore, sessionId: string, from: number): Checkpoint[] => cps.list(sessionId).filter((c) => c.index >= from && c.index >= 0)
const recordsSig = (cps: CheckpointStore, sessionId: string, from: number) => createHash('sha256').update(JSON.stringify(recordsFrom(cps, sessionId, from))).digest('hex').slice(0, 16)
/** INV-2f: once a rewind is done, note how it left the records (applying the point swaps them back only if unchanged) */
export function sealRecords(cps: CheckpointStore, sessionId: string, id: number): void {
  const rp = cps.list(sessionId).find((c) => c.index === id)
  if (rp?.restore?.records) cps.save(sessionId, { ...rp, restore: { ...rp.restore, recordsSig: recordsSig(cps, sessionId, rp.restore.toIndex) } })
}

/** a chat's restore points, newest first */
export function listRestorePoints(cps: CheckpointStore, sessionId: string): RestorePointView[] {
  return points(cps, sessionId)
    .sort((a, b) => a.index - b.index)
    .map((c) => {
      const { chat, shell, records: _r, recordsSig: _g, ...info } = c.restore!
      return { ...info, id: c.index, at: c.createdAt, files: Object.keys(c.files).sort(), ...(chat ? { chatMessages: chat.messages.length } : {}), ...(shell ? { shell: true as const } : {}) }
    })
}

export interface UndoRewindResult {
  id: number
  /** INV-2c: what was applied: undoing a rewind / step rewind, or ('undo') redoing it */
  kind: RestorePointInfo['kind']
  /** files put back the way they were just before the rewind (or, for a redo, as the rewind had left them) */
  restored: string[]
  /** changed again since: left as they are (nothing is thrown away) */
  kept: string[]
  failed: Array<{ path: string; error: string }>
  /** the rewind also removed messages */
  conversation: boolean
  /** INV-2c: the conversation came back ('restored'), was cut again by a redo ('cut'), or was left alone because a message was sent since ('changed') */
  chat?: 'restored' | 'cut' | 'changed'
  /** INV-2c: the point that reverses this one (redo after an undo, undo after a redo) */
  redo?: number
  /** INV-2d: what changed back in the agent shell */
  shell?: ShellChange
}

/**
 * Undo a rewind (or, given an 'undo' point, redo it): put back the conversation it cut (INV-2c, only while the chat
 * still ends where the rewind left it) and every file still exactly as the rewind left it; files changed since are
 * kept and stay in the point. A new point reverses what was just done (undo ⇄ redo). Default: the newest non-'undo'
 * point. Put-back files go into the newest step checkpoint, so the next rewind can take them back again.
 */
export function undoRewind(o: { store: SessionStore; checkpoints: CheckpointStore; sessionId: string; id?: number }): UndoRewindResult {
  const s0 = o.store.get(o.sessionId)
  if (!s0) throw new Error(`Unknown session ${o.sessionId}`)
  const all = points(o.checkpoints, o.sessionId).sort((a, b) => a.index - b.index)
  const rp: Checkpoint | undefined = o.id === undefined ? all.find((c) => c.restore!.kind !== 'undo') : all.find((c) => c.index === o.id)
  if (!rp?.restore) throw new Error(o.id === undefined ? 'nothing to undo: no rewind has been made in this chat' : `no restore point ${o.id}`)
  const info = rp.restore
  // INV-2c: the conversation first, so the files land in the right message's checkpoint
  let chatInverse: ChatSnapshot | undefined
  let chat: UndoRewindResult['chat']
  if (info.chat) {
    const r = applyChat(o.store, o.sessionId, info.chat)
    if (r === 'changed') chat = 'changed'
    else {
      chatInverse = r
      chat = info.chat.messages.length ? 'restored' : 'cut'
    }
  }
  const s = o.store.get(o.sessionId)!
  const restored: string[] = []
  const kept: string[] = []
  const failed: UndoRewindResult['failed'] = []
  const back: Record<string, FileSnapshot> = {}
  for (const [p, f] of Object.entries(rp.files)) {
    if (currentHash(p) !== (f.after ?? null)) {
      kept.push(p)
      continue
    }
    try {
      if (f.before === null) fs.rmSync(p, { force: true })
      else {
        const data = o.checkpoints.getBlob(f.before)
        if (!data) throw new Error('snapshot missing')
        fs.mkdirSync(path.dirname(p), { recursive: true })
        fs.writeFileSync(p, data)
      }
      restored.push(p)
      back[p] = { before: f.after ?? null, after: f.before }
    } catch (e: any) {
      failed.push({ path: p, error: e?.message ?? String(e) })
    }
  }
  // INV-2f: the step records come back as they were (so do the step buttons) when nothing moved since the rewind
  const swap = !!info.records && !kept.length && !failed.length && chat !== 'changed' && !!info.recordsSig && recordsSig(o.checkpoints, o.sessionId, info.toIndex) === info.recordsSig
  const prior = swap ? recordsFrom(o.checkpoints, o.sessionId, info.toIndex) : undefined
  if (swap) for (const r of info.records!) o.checkpoints.save(o.sessionId, r)
  // the undone edits can be rewound again from the newest step checkpoint (before = what the rewind had left)
  const at = rewindTargets(s.messages).at(-1)
  if (restored.length && at !== undefined && !swap) {
    const into = o.checkpoints.list(o.sessionId).find((c) => c.index === at) ?? { index: at, createdAt: new Date().toISOString(), files: {}, actions: [] }
    for (const [p, f] of Object.entries(back)) into.files[p] = into.files[p] ? { ...into.files[p], after: f.after } : f
    o.checkpoints.save(o.sessionId, into)
  }
  // INV-2d: the agent shell goes back too (folder, non-secret variables; a secret only while its value is in memory);
  // noted on the newest message's checkpoint like a command, so a later rewind past it takes it back again
  const sh = info.shell ? rewindShell(o.store, o.sessionId, info.shell) : {}
  if (sh.saved && at !== undefined) {
    const into = o.checkpoints.list(o.sessionId).find((c) => c.index === at) ?? { index: at, createdAt: new Date().toISOString(), files: {}, actions: [] }
    into.actions.push({ tool: 'Rewind', summary: `${info.kind === 'undo' ? 'redo' : 'undo'} rewind (agent shell)`, seq: into.steps?.length ?? 0, shell: { before: sh.saved, after: shellOf(o.store, o.sessionId) } })
    o.checkpoints.save(o.sessionId, into)
  }
  // INV-2c: what was just done can be reversed (undo ⇄ redo); saved before the old point goes, so blobs stay referenced
  const { chat: _c, shell: _s, records: _r, recordsSig: _g, ...rest } = info
  let redo: number | undefined
  if (restored.length || chatInverse || sh.saved) {
    const flip: RestorePointInfo = info.kind === 'undo' ? { ...rest, kind: info.undoes ?? 'rewind', undoes: undefined } : { ...rest, kind: 'undo', undoes: info.kind }
    redo = saveRestorePoint(o.checkpoints, o.sessionId, back, { ...flip, ...(prior ? { records: prior } : {}), ...(chatInverse ? { chat: chatInverse } : {}), ...(sh.saved ? { shell: sh.saved } : {}) })
  }
  // INV-2f: records the rewind had left that the put-back ones don't have go only now (their blobs are in the redo point)
  if (prior) for (const c of prior) if (!info.records!.some((r) => r.index === c.index)) o.checkpoints.remove(o.sessionId, c.index)
  if (redo !== undefined && prior) sealRecords(o.checkpoints, o.sessionId, redo)
  // nothing is thrown away: files kept or failed (and a conversation that could not go back) stay in the point
  const left = Object.fromEntries(Object.entries(rp.files).filter(([p]) => !restored.includes(p)))
  if (Object.keys(left).length || chat === 'changed') o.checkpoints.save(o.sessionId, { ...rp, files: left, restore: chat === 'changed' ? { ...rest, chat: info.chat } : rest })
  else o.checkpoints.remove(o.sessionId, rp.index)
  if (restored.length) {
    const list = restored.map((p) => path.relative(s.meta.cwd, p) || p).join(', ')
    const note = `The user ${info.kind === 'undo' ? 'redid' : 'undid'} ${info.kind === 'edit' || info.undoes === 'edit' ? 'a hand edit' : 'a rewind'}: these files changed back and may differ from what this conversation shows: ${list}. Read them again before editing.`
    o.store.updateMeta(o.sessionId, { rewindNote: s.meta.rewindNote ? `${s.meta.rewindNote}\n${note}` : note })
  }
  if (sh.change) addRewindNote(o.store, o.sessionId, shellNote(sh.change))
  return { id: rp.index, kind: info.kind, restored, kept, failed, conversation: info.conversation, ...(chat ? { chat } : {}), ...(sh.change ? { shell: sh.change } : {}), ...(redo !== undefined ? { redo } : {}) }
}
