// SA-03 / SA-04: Usage → Long tasks. User settings file only (`longCommands`, `bots.resumeAfterRestart`).
import fs from 'node:fs'
import path from 'node:path'
import { loadSettings, longCommandView, readSettingsText, saveLongCommandSettings, writeSettingsJson } from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import type { LongTasksBody, LongTasksView } from './protocol-long-tasks'

const KEYS = ['chatMs', 'botMs', 'wake', 'resumeAfterRestart'] as const

export function longTasksView(home: string): LongTasksView {
  const s = loadSettings(home, home)
  return { ...longCommandView(s.longCommands), resumeAfterRestart: s.bots?.resumeAfterRestart ?? false }
}

/** SA-04: `bots.resumeAfterRestart` in ~/.ode/settings.json (other keys kept) */
export function saveBotResume(home: string, on: boolean): void {
  const file = path.join(home, '.ode', 'settings.json')
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  const cur = s.bots && typeof s.bots === 'object' && !Array.isArray(s.bots) ? (s.bots as Record<string, unknown>) : {}
  s.bots = { ...cur, resumeAfterRestart: on }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
}

/** Idle chats pick a change up on their next message; a running chat on the one after (like the step limit). */
export function longTaskRoutes(app: Hono, d: { home: string; live: Map<string, LiveSession> }): void {
  app.get('/api/long-tasks', (c) => c.json(longTasksView(d.home)))
  app.put('/api/long-tasks', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
    const extra = Object.keys(b).filter((k) => !(KEYS as readonly string[]).includes(k))
    if (extra.length) return c.json({ error: `unsupported setting: ${extra.join(', ')} (only ${KEYS.join(', ')})` }, 400)
    const body = b as LongTasksBody
    try {
      if (body.resumeAfterRestart !== undefined && typeof body.resumeAfterRestart !== 'boolean') throw new Error('resumeAfterRestart must be true or false')
      const patch = { ...(body.chatMs !== undefined ? { chatMs: body.chatMs } : {}), ...(body.botMs !== undefined ? { botMs: body.botMs } : {}), ...(body.wake !== undefined ? { wake: body.wake } : {}) }
      if (Object.keys(patch).length) saveLongCommandSettings(d.home, patch)
      if (body.resumeAfterRestart !== undefined) saveBotResume(d.home, body.resumeAfterRestart)
    } catch (e: any) {
      return c.json({ error: e?.message ?? String(e) }, 400)
    }
    for (const l of d.live.values()) {
      if (!l.busy) l.session = undefined
      else l.stepLimitStale = true
    }
    // a chat that was waiting on wake-off jobs may continue now
    if (body.wake) for (const l of d.live.values()) l.autoContinue?.poke()
    return c.json(longTasksView(d.home))
  })
}
