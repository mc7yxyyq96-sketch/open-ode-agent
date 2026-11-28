import path from 'node:path'
import { chatTimeline, fileDiffPreview, planStepRewind, rewindableSteps, rewindTarget, type SessionStore } from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import { fileEditRoutes } from './file-edit-routes' // FE-a
import type { RewindDiffResponse, RewindStepsResponse, StepRewindPreview, TimelineResponse } from './protocol'

/** INV-2b: the edit steps a chat can rewind to, and what going back to before one would do (`conversation=1`: INV-2c, also cut the chat there; applied via POST /rewind with `step`) */
export function stepRewindRoutes(app: Hono, d: { store: SessionStore; getLive: (id: string) => LiveSession | undefined; home?: string }): void {
  const { store, getLive } = d
  fileEditRoutes(app, d) // FE-a: hand edits from the file panel, each one a restore point (kept out of rewind-routes.ts, at its cap)
  app.get('/api/sessions/:id/rewind/steps', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    if (!store.checkpoints) return c.json({ steps: [] } satisfies RewindStepsResponse)
    return c.json({ steps: rewindableSteps(store.checkpoints, l.id) } satisfies RewindStepsResponse)
  })
  app.get('/api/sessions/:id/rewind/step', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    try {
      if (!store.checkpoints) throw new Error('this session store keeps no checkpoints')
      return c.json(planStepRewind({ store, checkpoints: store.checkpoints, sessionId: l.id, step: c.req.query('step') ?? '', conversation: c.req.query('conversation') === '1' }) satisfies StepRewindPreview)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
  })
  // INV-2f: the timeline (messages, steps, restore points) and one file's diff preview (now → after going back)
  app.get('/api/sessions/:id/timeline', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    if (!store.checkpoints) return c.json({ messages: [], points: [] } satisfies TimelineResponse)
    return c.json(chatTimeline(store, store.checkpoints, l.id) satisfies TimelineResponse)
  })
  app.get('/api/sessions/:id/rewind/diff', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const q = c.req.query()
    if (!store.checkpoints || !q.path) return c.json({ error: 'path is required' }, 400)
    const cwd = store.get(l.id)?.meta.cwd ?? l.cwd
    const file = path.resolve(cwd, q.path)
    const at = q.step ? { step: q.step } : q.point !== undefined ? { point: Number(q.point) } : { index: Number(q.index) }
    return c.json(fileDiffPreview(store.checkpoints, file, rewindTarget(store.checkpoints, l.id, at, file), q.path) satisfies RewindDiffResponse)
  })
}
