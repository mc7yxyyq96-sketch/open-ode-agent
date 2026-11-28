import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-173: POST /api/memory/tags/rename|remove|restore
const servers: RunningServer[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: Error) => e.message)

describe('memory tag management over the API (BL-173)', () => {
  it('renames, merges, removes and undoes', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-tags-home-')))
    dirs.push(home)
    const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const a = (await c.addMemory({ text: 'Prefer pnpm' })).memory
    const b = (await c.addMemory({ text: 'Vitest only' })).memory
    await c.updateMemory(a.id, { tags: ['tooling'] })
    await c.updateMemory(b.id, { tags: ['tests', 'tooling'] })
    const orig = (await c.memory()).memories

    const r = await c.renameMemoryTag('tooling', 'tests')
    expect(r).toMatchObject({ changed: 2, merged: 1, to: 'tests' })
    const tags = (await c.memory()).memories.map((m) => m.tags)
    expect(tags.sort()).toEqual([['tests'], ['tests']])
    expect(await c.restoreMemoryTags(r.before)).toEqual({ restored: 2 })
    expect((await c.memory()).memories).toEqual(orig)

    const rm = await c.removeMemoryTag('tooling')
    expect(rm.changed).toBe(2)
    expect((await c.memory()).memories.some((m) => m.tags?.includes('tooling'))).toBe(false)
    await c.restoreMemoryTags(rm.before)
    expect((await c.memory()).memories).toEqual(orig)

    expect(await fail(c.renameMemoryTag('nope', 'x'))).toContain('#nope')
    expect(await fail(c.renameMemoryTag('tests', 'a,b'))).toContain('commas')
    expect(await fail(c.restoreMemoryTags('x' as any))).toContain('before')
  })
})
