import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-167: GET /api/memory/export?format=md and POST /api/memory/restore (Undo for Forget)
const servers: RunningServer[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = (p: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
  dirs.push(d)
  return d
}
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: Error) => e.message)

describe('memory Markdown export + restore over the API (BL-167)', () => {
  it('exports Markdown, tags over PATCH, forgets and restores', async () => {
    const home = tmp('mem-md-home-')
    const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const { memory } = await c.addMemory({ text: 'Prefer pnpm' })
    await c.updateMemory(memory.id, { tags: ['Tooling', 'release notes'] })
    await c.pinMemory(memory.id, true)
    const md = await c.exportMemoriesMarkdown()
    expect(md.count).toBe(1)
    expect(md.markdown).toContain('## Everywhere')
    expect(md.markdown).toContain('- Prefer pnpm 📌 #tooling #release-notes')
    const full = (await c.memory()).memories[0]!
    await c.deleteMemory(memory.id)
    expect((await c.memory()).memories).toHaveLength(0)
    const back = await c.restoreMemory({ ...full, active: true })
    expect(back.duplicate).toBe(false)
    expect((await c.memory()).memories).toEqual([full])
    expect((await c.restoreMemory(full)).duplicate).toBe(true)
    expect(await fail(c.restoreMemory({ ...full, id: 'mem_new1', text: 'x'.repeat(600) }))).toMatch(/at most/)
    expect((await c.memory()).memories).toHaveLength(1)
  })
})
