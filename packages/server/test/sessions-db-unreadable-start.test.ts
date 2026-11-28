// A damaged ~/.ode/sessions.db used to make the server throw at start ("file is not a database"), so the desktop app
// only showed "agent server exited (1)" every time it was opened. Now the server starts with an empty chat list, the
// old file is kept under a new name, and /api/config says where it went.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'

describe('the server starts when sessions.db is not readable', () => {
  it('opens with an empty chat list and names the file it kept', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-db-start-'))
    const db = path.join(home, '.ode', 'sessions.db')
    fs.mkdirSync(path.dirname(db), { recursive: true })
    fs.writeFileSync(db, Buffer.alloc(8192, 3))
    const a = createApp({ home, token: 't', skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, scheduleRunner: 'none', heartbeatMs: 50, modelOptions: { mockScript: [{ text: 'hi' }] } } as any)
    try {
      const h = { authorization: 'Bearer t' }
      const cfg = (await (await a.app.request('/api/config', { headers: h })).json()) as any
      expect(cfg.sessionsSetAside.movedTo).toMatch(/sessions\.db\.unreadable-/)
      expect(fs.readFileSync(cfg.sessionsSetAside.movedTo)).toEqual(Buffer.alloc(8192, 3))
      const list = await a.app.request('/api/sessions', { headers: h })
      expect(list.status).toBe(200)
      expect(await list.json()).toEqual([])
    } finally {
      await a.close()
    }
  })
})
