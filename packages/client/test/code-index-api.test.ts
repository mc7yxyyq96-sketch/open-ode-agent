import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildRepoMap, clearRepoMapCache, configureRepoMapCache, flushRepoMapCache } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-070c: GET /api/code-index, POST /api/code-index/rebuild, DELETE /api/code-index

const servers: RunningServer[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  await flushRepoMapCache()
  configureRepoMapCache({ dir: null })
  clearRepoMapCache()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = (p: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
  dirs.push(d)
  return d
}
async function boot(home: string) {
  const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function repo(dir: string) {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src/a.ts'), "import { b } from './b'\nexport function a() { return b() }\n")
  fs.writeFileSync(path.join(dir, 'src/b.ts'), 'export function b() { return 1 }\n')
  fs.writeFileSync(path.join(dir, 'tool.py'), 'def run():\n    return 1\n')
}

describe('code index over the API (BL-070c)', () => {
  it('status → rebuild → clear one folder → clear all', async () => {
    const home = tmp('ci-api-home-')
    const dir = tmp('ci-api-repo-')
    const other = tmp('ci-api-other-')
    const cache = tmp('ci-api-cache-')
    configureRepoMapCache({ dir: cache })
    repo(dir)
    repo(other)
    const c = await boot(home)
    const s0 = await c.codeIndex(dir)
    expect(s0.root).toBe(dir)
    expect(s0.memory.loaded).toBe(false)
    expect(s0.disk.on).toBe(true)
    expect(s0.disk.exists).toBe(false)

    const s1 = await c.rebuildCodeIndex(dir)
    expect(s1.memory.loaded).toBe(true)
    expect(s1.memory.build).toMatchObject({ files: 3, parsed: 3, languages: { ts: 2, py: 1 } })
    expect(s1.disk.exists).toBe(true)
    expect(s1.cache.folders).toBe(1)

    await buildRepoMap(other)
    await flushRepoMapCache()
    expect((await c.codeIndex(dir)).cache.folders).toBe(2)

    const r = await c.clearCodeIndex(dir)
    expect(r.files).toBe(1)
    expect(r.status?.memory.loaded).toBe(false)
    expect(r.status?.cache.folders).toBe(1)
    expect(fs.existsSync(path.join(dir, 'src/a.ts'))).toBe(true)

    const all = await c.clearCodeIndex('all')
    expect(all).toEqual({ files: 1, bytes: expect.any(Number) })
    expect((await c.codeIndex(other)).memory.loaded).toBe(false)
  })

  it('refuses relative and missing folders', async () => {
    const c = await boot(tmp('ci-api-home-'))
    await expect(c.codeIndex('relative/dir')).rejects.toThrow(/absolute/)
    await expect(c.rebuildCodeIndex(path.join(os.tmpdir(), 'no-such-ci-dir-xyz'))).rejects.toThrow(/not a directory/)
    await expect(c.clearCodeIndex('')).rejects.toThrow(/absolute/)
  })
})

