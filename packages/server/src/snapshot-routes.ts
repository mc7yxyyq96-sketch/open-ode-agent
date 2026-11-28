import { type CheckpointStore, loadSettings, pruneSnapshots, SNAPSHOT_BUDGET_DEFAULT, type SessionStore, type SnapshotBudget, snapshotStorage, syncRestorePointRefs } from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import type { SnapshotPruneBody, SnapshotPruneResponse, SnapshotStorageResponse } from './protocol'

/** INV-2g: rewind snapshot storage and pruning (records only; blobs still referenced and files on disk are never touched) */
export function snapshotRoutes(app: Hono, d: { store: SessionStore; busy: () => string[] }): void {
  const { store } = d
  app.get('/api/snapshots', (c) => {
    if (!store.checkpoints) return c.json({ usage: { totalBytes: 0, blobs: 0, chats: {} }, budget: SNAPSHOT_BUDGET_DEFAULT } satisfies SnapshotStorageResponse)
    return c.json({ usage: snapshotStorage(store.checkpoints), budget: SNAPSHOT_BUDGET_DEFAULT } satisfies SnapshotStorageResponse)
  })
  app.post('/api/snapshots/prune', async (c) => {
    if (!store.checkpoints) return c.json({ error: 'this session store keeps no checkpoints' }, 400)
    const b = (await c.req.json().catch(() => ({}))) as SnapshotPruneBody
    // caps from the body can only be lower than the defaults (a request never keeps more than the app would)
    const budget: Partial<SnapshotBudget> = {}
    for (const k of Object.keys(SNAPSHOT_BUDGET_DEFAULT) as Array<keyof SnapshotBudget>) {
      const v = Number(b.budget?.[k])
      if (Number.isFinite(v) && v >= 0) budget[k] = Math.min(v, SNAPSHOT_BUDGET_DEFAULT[k])
    }
    return c.json(pruneSnapshots(store.checkpoints, { budget, skip: d.busy() }) satisfies SnapshotPruneResponse)
  })
}

/** INV-2g: with `rewind.gitRefs` on (user settings), a new restore point is also kept as refs/agent/rewind/<chat>/<n> (off: nothing) */
export function restorePointGitRef(d: { store: SessionStore; cps: CheckpointStore; home?: string }, l: LiveSession, pointId: number | undefined): { gitRef?: string } {
  const cwd = d.store.get(l.id)?.meta.cwd ?? l.cwd
  let on: boolean | undefined
  try {
    on = loadSettings(cwd, d.home).rewind?.gitRefs
  } catch {
    on = false
  }
  const g = syncRestorePointRefs({ on, cwd, cps: d.cps, sessionId: l.id, ...(pointId !== undefined ? { pointId } : {}) })
  return g.ref ? { gitRef: g.ref } : {}
}
