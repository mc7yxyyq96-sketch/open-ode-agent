// BL-270c / BL-270e: GET / PUT /api/auto-review — the switch and optional reviewer model
// for ordinary chats (user file only, off / unset by default).
import { loadSettings, parseAutoReviewModelField, saveAutoReviewSettings, userSettingsFile } from '@ode/core'
import { Hono } from 'hono'
import type { AutoReviewResponse } from './protocol-auto-review'
import { chatReviewed } from './session-auto-review'

export function autoReviewRoutes(app: Hono, d: { home: string }): void {
  const view = (): AutoReviewResponse => {
    const s = loadSettings(d.home, d.home)
    const reviewed = chatReviewed(d.home)
    return { autoReview: s.autoReview === true, ...(s.autoReviewModel ? { autoReviewModel: s.autoReviewModel } : {}), ...(reviewed ? { reviewed } : {}), settingsFile: userSettingsFile(d.home) }
  }
  app.get('/api/auto-review', (c) => c.json(view()))
  app.put('/api/auto-review', async (c) => {
    const raw = await c.req.json().catch(() => ({})) as { autoReview?: unknown; autoReviewModel?: unknown }
    const hasSwitch = Object.prototype.hasOwnProperty.call(raw, 'autoReview')
    const hasModel = Object.prototype.hasOwnProperty.call(raw, 'autoReviewModel')
    if (!hasSwitch && !hasModel) return c.json({ error: 'autoReview or autoReviewModel is required' }, 400)
    if (hasSwitch && typeof raw.autoReview !== 'boolean') return c.json({ error: 'autoReview must be true or false' }, 400)
    if (hasModel && !parseAutoReviewModelField(raw.autoReviewModel).ok) return c.json({ error: 'autoReviewModel must be a provider/model or null' }, 400)
    try {
      saveAutoReviewSettings(d.home, { ...(hasSwitch ? { autoReview: raw.autoReview as boolean } : {}), ...(hasModel ? { autoReviewModel: raw.autoReviewModel as string | null } : {}) })
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
    return c.json(view())
  })
}
