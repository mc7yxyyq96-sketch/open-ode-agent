import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-166: POST /api/memory/import — preview, import, duplicates, errors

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

describe('memory import over the API (BL-166)', () => {
  it('previews, imports into this project, then reports duplicates; errors are clear', async () => {
    const home = tmp('mem-import-home-')
    const dir = tmp('mem-import-proj-')
    const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const text = '# Notes\n- Prefer pnpm #tooling\n- Tests use vitest 📌\n- api key = sk-abcdef123456XYZ\n'
    const dry = await c.importMemories({ text, dryRun: true })
    expect(dry).toMatchObject({ format: 'text', dryRun: true, found: 3, total: 2, max: 200 })
    expect(dry.added.map((m) => m.text)).toEqual(['Prefer pnpm', 'Tests use vitest'])
    expect(dry.skipped.map((x) => x.code)).toEqual(['secret'])
    expect((await c.memory()).memories).toHaveLength(0)

    const real = await c.importMemories({ text, scope: 'project', cwd: dir })
    expect(real.dryRun).toBe(false)
    const mem = await c.memory(dir)
    expect(mem.memories.map((m) => [m.text, m.scope, m.project, !!m.pinned, m.active])).toEqual(
      expect.arrayContaining([
        ['Prefer pnpm', 'project', dir, false, true],
        ['Tests use vitest', 'project', dir, true, true],
      ]),
    )
    const again = await c.importMemories({ text, scope: 'project', cwd: dir })
    expect(again.added).toHaveLength(0)
    expect(again.duplicates).toHaveLength(2)

    expect(await fail(c.importMemories({ text: '' }))).toMatch(/empty/)
    expect(await fail(c.importMemories({ text: '{"memories": [' }))).toMatch(/can't be read/)
    expect(await fail(c.importMemories({ text, cwd: 'relative' }))).toMatch(/absolute/)
    expect(await fail(c.importMemories({ text, scope: 'project' }))).toMatch(/project folder/)
    expect(await fail(c.importMemories({ text: undefined as any }))).toMatch(/file contents/)
  })
})
