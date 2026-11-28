import { applyRewind, listRestorePoints, planRewind, type SessionStore, undoRewind } from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import { restorePointGitRef, snapshotRoutes } from './snapshot-routes'
import { stepRewindRoutes } from './step-rewind-routes'
import type { RestorePointsResponse, RewindBody, RewindPreview, RewindResponse, UndoRewindBody, UndoRewindResponse } from './protocol'

/** checkpoints (BL-024): what a rewind would do, doing it; INV-2a: its restore points and undoing it (split out of session-routes.ts) */
export function rewindRoutes(app: Hono, d: { store: SessionStore; getLive: (id: string) => LiveSession | undefined; live?: Map<string, LiveSession>; home?: string }): void {
  const { store, getLive } = d
  const cps = () => {
    if (!store.checkpoints) throw new Error('this session store keeps no checkpoints')
    return store.checkpoints
  }
  stepRewindRoutes(app, d)
  snapshotRoutes(app, { store, busy: () => [...(d.live?.values() ?? [])].filter((l) => l.busy).map((l) => l.id) }) // INV-2g
  const rewindArgs = (l: LiveSession, index: number) => ({ store, checkpoints: cps(), sessionId: l.id, index })
  app.get('/api/sessions/:id/rewind', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    try {
      return c.json(planRewind(rewindArgs(l, Number(c.req.query('index')))) satisfies RewindPreview)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
  })
  app.post('/api/sessions/:id/rewind', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as Partial<RewindBody>
    if (l.busy) return c.json({ error: 'stop the running turn before rewinding' }, 409)
    // INV-2a: files changed since the agent's last edit are kept unless the body says so
    const step = typeof b.step === 'string' && b.step ? { step: b.step } : {} // INV-2b: back to before one tool call (INV-2c: + chat if asked)
    const opts = { code: b.code !== false || !!step.step, conversation: step.step ? b.conversation === true : b.conversation !== false, overwriteChanged: b.overwriteChanged === true, ...step }
    try {
      const index = Number(b.index)
      const r: RewindResponse = l.session ? l.session.rewind(index, opts) : applyRewind({ ...rewindArgs(l, index), ...opts })
      const extra = { ...(r.kept.length ? { kept: r.kept } : {}), ...(r.restorePoint !== undefined ? { restorePoint: r.restorePoint } : {}), ...(r.step ? { step: r.step } : {}), ...(r.chat ? { at: r.chat.at } : {}), ...(r.shell ? { shell: r.shell } : {}) }
      l.emit({ type: 'session.rewound', index: r.index, code: r.code, conversation: r.conversation, prompt: r.prompt, restored: r.restored, ...extra })
      return c.json({ ...r, ...restorePointGitRef({ store, cps: cps(), home: d.home }, l, r.restorePoint) } satisfies RewindResponse)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
  })
  // INV-2a: every rewind that touched files leaves a restore point (newest first)
  app.get('/api/sessions/:id/restore-points', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    try {
      return c.json({ points: listRestorePoints(cps(), l.id) } satisfies RestorePointsResponse)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
  })
  app.post('/api/sessions/:id/rewind/undo', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as Partial<UndoRewindBody>
    if (l.busy) return c.json({ error: 'stop the running turn before undoing a rewind' }, 409)
    try {
      const r: UndoRewindResponse = undoRewind({ store, checkpoints: cps(), sessionId: l.id, ...(typeof b.id === 'number' ? { id: b.id } : {}) })
      const { id, restored, kept, conversation, kind, chat, redo, shell } = r
      l.emit({ type: 'session.rewind_undone', id, restored, kept, conversation, kind, ...(chat ? { chat } : {}), ...(redo !== undefined ? { redo } : {}), ...(shell ? { shell } : {}) })
      return c.json({ ...r, ...restorePointGitRef({ store, cps: cps(), home: d.home }, l, r.redo) } satisfies UndoRewindResponse)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
  })
}
