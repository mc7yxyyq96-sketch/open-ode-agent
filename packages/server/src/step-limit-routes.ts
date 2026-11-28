import { loadSettings, saveStepLimits, saveSubagentParallel, stepLimitView, subagentParallelView } from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import { longTaskRoutes } from './long-task-routes'

/**
 * Settings → step limit (+ BL-277a sub-agents at once). User file only. Idle chats pick it up on their next message;
 * a running chat on the one after.
 */
export function stepLimitRoutes(app: Hono, d: { home: string; live: Map<string, LiveSession> }): void {
  const view = () => {
    const s = loadSettings(d.home, d.home)
    return { ...stepLimitView(s), ...subagentParallelView(s.subagentParallel) }
  }
  longTaskRoutes(app, d) // SA-03: the other "how long may a task run" settings
  app.get('/api/step-limit', (c) => c.json(view()))
  app.put('/api/step-limit', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
    const extra = Object.keys(b).filter((k) => k !== 'maxSteps' && k !== 'subagentParallel')
    if (extra.length) return c.json({ error: `unsupported setting: ${extra.join(', ')} (only maxSteps and subagentParallel)` }, 400)
    try {
      if (b.subagentParallel !== undefined) saveSubagentParallel(d.home, b.subagentParallel as number)
      if (b.maxSteps !== undefined) saveStepLimits(d.home, { maxSteps: b.maxSteps as number })
    } catch (e: any) {
      return c.json({ error: e?.message ?? String(e) }, 400)
    }
    for (const l of d.live.values()) {
      if (!l.busy) l.session = undefined
      else l.stepLimitStale = true
    }
    return c.json(view())
  })
}
