/**
 * INV-2g 「时光倒流」 slice 7: storage caps for the rewind snapshots. Checkpoints, step records and restore points share
 * content-addressed blobs; this keeps them under a per-chat and a global budget and drops restore points past an age cap.
 * Only checkpoint *records* are removed (oldest first: restore points before message checkpoints, the newest message of
 * a chat always stays); a blob goes only when no record points at it any more (the store's own prune), and files on
 * disk are never touched. Returns what was removed and how many bytes were freed.
 */
import type { Checkpoint, CheckpointStore } from './checkpoints'

export interface SnapshotBudget {
  /** bytes of distinct blobs one chat may point at */
  perChatBytes: number
  /** bytes of all blobs together */
  totalBytes: number
  /** restore points older than this are dropped (days) */
  restorePointMaxDays: number
}

export const SNAPSHOT_BUDGET_DEFAULT: SnapshotBudget = { perChatBytes: 200 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024, restorePointMaxDays: 30 }

export interface SnapshotUsage {
  /** all blobs */
  totalBytes: number
  blobs: number
  /** chat id → bytes of the distinct blobs its records point at (shared blobs count in every chat) */
  chats: Record<string, number>
}

/** optional store extras: exact sizes (SQLite); without them usage is computed from the records */
export interface SnapshotSizedStore extends CheckpointStore {
  snapshotUsage?(): SnapshotUsage
  /** chats that have checkpoint records */
  checkpointSessions?(): string[]
}

export interface SnapshotPruneReport {
  before: SnapshotUsage
  after: SnapshotUsage
  freedBytes: number
  removed: Array<{ sessionId: string; index: number; kind: 'restore-point' | 'message'; reason: 'age' | 'chat' | 'total'; at: string }>
  budget: SnapshotBudget
}

/** every blob hash a record points at (files, steps, saved step records of a restore point) */
export function checkpointHashes(cp: Checkpoint): Set<string> {
  const out = new Set<string>()
  for (const c of [cp, ...(cp.restore?.records ?? [])])
    for (const f of [...Object.values(c.files), ...(c.steps ?? []).flatMap((st) => Object.values(st.files))])
      for (const h of [f.before, f.after]) if (h) out.add(h)
  return out
}

/** usage from the records (stores without `snapshotUsage`) */
function usageOf(cps: SnapshotSizedStore, sessions: string[]): SnapshotUsage {
  if (cps.snapshotUsage) return cps.snapshotUsage()
  const size = new Map<string, number>()
  const chats: Record<string, number> = {}
  for (const id of sessions) {
    const hs = new Set<string>()
    for (const cp of cps.list(id)) for (const h of checkpointHashes(cp)) hs.add(h)
    let n = 0
    for (const h of hs) {
      const s = size.get(h) ?? cps.getBlob(h)?.length ?? 0
      size.set(h, s)
      n += s
    }
    if (hs.size) chats[id] = n
  }
  return { totalBytes: [...size.values()].reduce((a, b) => a + b, 0), blobs: size.size, chats }
}

export function snapshotStorage(cps: SnapshotSizedStore, sessions?: string[]): SnapshotUsage {
  return usageOf(cps, sessions ?? cps.checkpointSessions?.() ?? [])
}

/** what may go, oldest first: restore points, then message checkpoints except the newest one of the chat */
function candidates(cps: CheckpointStore, sessionId: string): Checkpoint[] {
  const all = cps.list(sessionId)
  const msgs = all.filter((c) => c.index >= 0)
  const newest = msgs.length ? Math.max(...msgs.map((c) => c.index)) : undefined
  const byAge = (a: Checkpoint, b: Checkpoint) => a.createdAt.localeCompare(b.createdAt) || a.index - b.index
  return [...all.filter((c) => c.index < 0).sort(byAge), ...msgs.filter((c) => c.index !== newest).sort(byAge)]
}

/**
 * Bring the snapshots under the budget. `sessions` defaults to every chat with records; `skip` = chats in a running
 * turn (left alone). Never removes a blob something still points at and never touches files on disk.
 */
export function pruneSnapshots(cps: SnapshotSizedStore, o: { budget?: Partial<SnapshotBudget>; sessions?: string[]; skip?: Iterable<string>; now?: number } = {}): SnapshotPruneReport {
  const budget = { ...SNAPSHOT_BUDGET_DEFAULT, ...o.budget }
  const skip = new Set(o.skip ?? [])
  const sessions = (o.sessions ?? cps.checkpointSessions?.() ?? []).filter((id) => !skip.has(id))
  const before = usageOf(cps, sessions)
  const removed: SnapshotPruneReport['removed'] = []
  const drop = (sessionId: string, c: Checkpoint, reason: 'age' | 'chat' | 'total') => {
    cps.remove(sessionId, c.index)
    removed.push({ sessionId, index: c.index, kind: c.index < 0 ? 'restore-point' : 'message', reason, at: c.createdAt })
  }
  const cutoff = new Date((o.now ?? Date.now()) - budget.restorePointMaxDays * 86_400_000).toISOString()
  for (const id of sessions) for (const c of cps.list(id)) if (c.index < 0 && c.createdAt < cutoff) drop(id, c, 'age')
  let usage = usageOf(cps, sessions)
  for (const id of sessions) {
    for (const c of candidates(cps, id)) {
      if ((usage.chats[id] ?? 0) <= budget.perChatBytes) break
      drop(id, c, 'chat')
      usage = usageOf(cps, sessions)
    }
  }
  while (usage.totalBytes > budget.totalBytes) {
    const next = sessions
      .flatMap((id) => candidates(cps, id).slice(0, 1).map((c) => ({ id, c })))
      .sort((a, b) => Number(b.c.index < 0) - Number(a.c.index < 0) || a.c.createdAt.localeCompare(b.c.createdAt))[0]
    if (!next) break
    drop(next.id, next.c, 'total')
    usage = usageOf(cps, sessions)
  }
  return { before, after: usage, freedBytes: Math.max(0, before.totalBytes - usage.totalBytes), removed, budget }
}

/** prune at startup without ever throwing (a closed or read-only store just skips) */
export function autoPruneSnapshots(cps: SnapshotSizedStore | undefined, o: Parameters<typeof pruneSnapshots>[1] = {}): SnapshotPruneReport | undefined {
  try {
    return cps ? pruneSnapshots(cps, o) : undefined
  } catch {
    return undefined
  }
}

/** "12.3 MB" */
export const formatSnapshotBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`
