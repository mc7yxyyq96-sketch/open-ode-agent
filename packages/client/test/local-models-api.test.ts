import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient, ApiError } from '../src'

let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'local-models-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

async function boot() {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [] as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}

describe('BL-282 /api/local-models', () => {
  it('reads defaults, saves changes to the user settings file, resets with null and rejects junk', async () => {
    const c = await boot()
    const first = await c.localModels()
    expect(first.saved).toEqual({})
    expect(first.effective).toEqual({ fastVision: true, fastCompaction: true, leanTools: true, contextWindow: 32_768 })
    expect(first.maxPixels).toBe(2560 * 1440)
    expect(first.contextChoices).toContain(65_536)

    const next = await c.setLocalModels({ fastVision: false, contextWindow: 65_536, maxPixels: 1920 * 1080 })
    expect(next.effective).toMatchObject({ fastVision: false, contextWindow: 65_536 })
    expect(next.maxPixels).toBe(1920 * 1080)
    const file = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))
    expect(file.localModels).toEqual({ fastVision: false, contextWindow: 65_536 })
    expect(file.vision.maxPixels).toBe(1920 * 1080)

    const reset = await c.setLocalModels({ fastVision: null, maxPixels: null })
    expect(reset.saved).toEqual({ contextWindow: 65_536 })
    expect(reset.maxPixels).toBe(2560 * 1440)
    expect(reset.savedMaxPixels).toBeUndefined()

    await expect(c.setLocalModels({ bogus: true } as any)).rejects.toBeInstanceOf(ApiError)
    await expect(c.setLocalModels({ maxPixels: 12 })).rejects.toBeInstanceOf(ApiError)
  })
})
