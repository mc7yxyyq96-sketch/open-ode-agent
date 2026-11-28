// Packaged desktop builds (ODE_AGENT_NO_MOCK=1) never list the scripted Mock provider, even with a mock script set
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
async function ids(env: Record<string, string>) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'no-mock-home-'))
  fs.writeFileSync(path.join(home, 'm.json'), '[]')
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: path.join(home, 'm.json'), ...env }, heartbeatMs: 50, usageLog: false })
  servers.push(s)
  return (await new AgentClient(s.url, s.token).config()).providers.map((p) => `${p.id}:${p.available}`)
}

describe('Mock provider in packaged builds', () => {
  it('is listed for dev / test runs with a script', async () => {
    expect(await ids({})).toContain('mock:true')
  })
  it('is gone when the desktop says the build is packaged', async () => {
    expect((await ids({ ODE_AGENT_NO_MOCK: '1' })).some((x) => x.startsWith('mock:'))).toBe(false)
  })
})
