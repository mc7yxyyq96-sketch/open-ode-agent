import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearRepoMapCache, codeIndexWarming, configureRepoMapCache, flushRepoMapCache } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-MODE-6: POST /api/code-index/warm (a coding chat opened a project) + the coding model preset in /api/config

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
async function boot(home: string, env: NodeJS.ProcessEnv = {}) {
  const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline', ...env }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function repo(dir: string) {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src/a.ts'), "import { b } from './b'\nexport function a() { return b() }\n")
  fs.writeFileSync(path.join(dir, 'src/b.ts'), 'export function b() { return 1 }\n')
}

describe('code index warm-up over the API (BL-MODE-6)', () => {
  it('started → ready; the status shows warming while it runs', async () => {
    const home = tmp('warm-api-home-')
    const dir = tmp('warm-api-repo-')
    configureRepoMapCache({ dir: null })
    repo(dir)
    const c = await boot(home)
    const w = await c.warmCodeIndex(dir)
    expect(w).toEqual({ root: dir, state: 'started' })
    expect((await c.warmCodeIndex(dir)).state).toMatch(/running|ready/)
    await codeIndexWarming(dir)
    const again = await c.warmCodeIndex(dir)
    expect(again).toMatchObject({ state: 'ready', files: 2 })
    const st = await c.codeIndex(dir)
    expect(st.warming).toBe(false)
    expect(st.memory.loaded).toBe(true)
  })

  it('home folder is skipped, ODE_CODE_INDEX_WARM=0 turns it off, bad folders are 400', async () => {
    const home = tmp('warm-api-home-')
    repo(home)
    const c = await boot(home)
    expect(await c.warmCodeIndex(home)).toEqual({ root: home, state: 'skipped', reason: 'home' })
    await expect(c.warmCodeIndex('relative/path')).rejects.toThrow(/absolute/)
    await expect(c.warmCodeIndex(path.join(home, 'missing'))).rejects.toThrow(/not a directory/)
    const dir = tmp('warm-api-off-')
    repo(dir)
    const off = await boot(tmp('warm-api-home2-'), { ODE_CODE_INDEX_WARM: '0' })
    expect((await off.warmCodeIndex(dir)).state).toBe('off')
    expect((await off.codeIndex(dir)).memory.loaded).toBe(false)
  })

  it('config names a coding model per provider (deepseek → v4-pro, the default stays flash)', async () => {
    const c = await boot(tmp('warm-api-home-'))
    const cfg = await c.config()
    const ds = cfg.providers.find((p) => p.id === 'deepseek')!
    expect(ds.defaultModel).toBe('deepseek-flash')
    expect(ds.codingModel).toBe('deepseek-v4-pro')
    expect(cfg.providers.find((p) => p.id === 'anthropic')!.codingModel).toBe('claude-sonnet-5-5')
    expect(cfg.providers.find((p) => p.id === 'mock')!.codingModel).toBe('scripted')
  })
})
