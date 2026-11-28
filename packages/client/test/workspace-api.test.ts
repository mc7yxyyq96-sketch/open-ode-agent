import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient, ApiError } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

describe('GET /api/workspace', () => {
  it('returns a project profile with starters and validates cwd', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-api-'))
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'vitest run' } }))
    fs.writeFileSync(path.join(dir, 'index.test.ts'), '')
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-home-'))
    const s = await startServer({ home, env: {} })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const r = await c.workspace(dir)
    expect(r.cwd).toBe(path.resolve(dir))
    expect(r.profile.name).toBe('demo')
    expect(r.profile.commands.test).toBe('npm test')
    expect(r.starters.map((x) => x.id)).toContain('tests')
    expect(r.starters.length).toBeLessThanOrEqual(4)
    await expect(c.workspace('relative/path')).rejects.toBeInstanceOf(ApiError)
    await expect(c.workspace(path.join(dir, 'missing'))).rejects.toMatchObject({ status: 400 })
  })
})
