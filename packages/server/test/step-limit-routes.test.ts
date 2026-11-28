import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { stepLimitRoutes } from '../src/step-limit-routes'
import type { LiveSession } from '../src/live-session'

describe('step-limit routes', () => {
  it('reads and saves the chat cap and the bot cap, and marks a running chat to rebuild', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-step-route-'))
    const idle = { busy: false, session: { id: 'old' }, stepLimitStale: false } as unknown as LiveSession
    const running = { busy: true, session: { id: 'run' }, stepLimitStale: false } as unknown as LiveSession
    const live = new Map<string, LiveSession>([
      ['a', idle],
      ['b', running],
    ])
    const app = new Hono()
    stepLimitRoutes(app, { home, live })
    const first = await app.request('/api/step-limit')
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ maxSteps: 0, choices: [0, 100, 300, 1000] })
    const bad = await app.request('/api/step-limit', { method: 'PUT', body: JSON.stringify({ maxSteps: 50 }) })
    expect(bad.status).toBe(400)
    const saved = await app.request('/api/step-limit', { method: 'PUT', body: JSON.stringify({ maxSteps: 300 }) })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ maxSteps: 300 })
    expect(idle.session).toBeUndefined()
    expect(running.session).toBeTruthy()
    expect(running.stepLimitStale).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toMatchObject({ maxSteps: 300 })
  })

  it('BL-277a: reads and saves sub-agents at once (0 = automatic) and refuses 11', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-step-route-sub-'))
    const idle = { busy: false, session: { id: 'old' }, stepLimitStale: false } as unknown as LiveSession
    const app = new Hono()
    stepLimitRoutes(app, { home, live: new Map([['a', idle]]) })
    expect(await (await app.request('/api/step-limit')).json()).toMatchObject({ subagentParallel: 0, subagentChoices: [0, 1, 2, 3, 5, 10] })
    expect((await app.request('/api/step-limit', { method: 'PUT', body: JSON.stringify({ subagentParallel: 11 }) })).status).toBe(400)
    const saved = await app.request('/api/step-limit', { method: 'PUT', body: JSON.stringify({ subagentParallel: 5 }) })
    expect(await saved.json()).toMatchObject({ subagentParallel: 5, maxSteps: 0 })
    expect(idle.session).toBeUndefined()
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toEqual({ subagentParallel: 5 })
    await app.request('/api/step-limit', { method: 'PUT', body: JSON.stringify({ subagentParallel: 0 }) })
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toEqual({})
  })
})
