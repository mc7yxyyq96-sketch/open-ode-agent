import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-175: POST /api/memory/forget { ids } and POST /api/memory/restore { memories }
const servers: RunningServer[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: Error) => e.message)

describe('bulk forget + restore over the API (BL-175)', () => {
  it('forgets the chosen memories and Undo brings them all back', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-clear-home-')))
    dirs.push(home)
    const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const a = (await c.addMemory({ text: 'Prefer pnpm' })).memory
    const b = (await c.addMemory({ text: 'Vitest only' })).memory
    await c.addMemory({ text: 'Prices in cents' })
    await c.pinMemory(a.id, true)
    const orig = (await c.memory()).memories

    const r = await c.forgetMemories([a.id, b.id])
    expect(r.removed).toBe(2)
    expect(r.forgotten.find((m) => m.id === a.id)?.pinned).toBe(true)
    expect((await c.memory()).memories.map((m) => m.text)).toEqual(['Prices in cents'])

    expect(await c.restoreMemories(r.forgotten.map((m) => ({ ...m, active: true })))).toEqual({ restored: 2, duplicates: 0, failed: [] })
    expect((await c.memory()).memories).toEqual(orig)
    expect(await c.restoreMemories(r.forgotten)).toMatchObject({ restored: 0, duplicates: 2 })

    expect((await c.forgetMemories(['mem_nope'])).removed).toBe(0)
    expect(await fail(c.forgetMemories([]))).toContain('ids')
    const raw = await fetch(`${s.url}/api/memory/restore`, { method: 'POST', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ memories: 'x' }) })
    expect(raw.status).toBe(400)
  })
})

// BL-176: forgets made in the app can be taken back with `agent memory undo` in a terminal; the app's own Undo clears that
describe('app forgets and the terminal undo journal (BL-176)', () => {
  it('writes the journal on forget and drops it after the app Undo', async () => {
    const { readMemoryUndo, undoMemoryChange, loadMemories } = await import('@ode/core')
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-clear-home-')))
    dirs.push(home)
    const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const a = (await c.addMemory({ text: 'Prefer pnpm' })).memory
    const b = (await c.addMemory({ text: 'Vitest only' })).memory
    const r = await c.forgetMemories([a.id, b.id])
    expect(readMemoryUndo(home)).toMatchObject({ kind: 'forget', items: [{ id: a.id }, { id: b.id }] })
    await c.restoreMemories(r.forgotten)
    expect(readMemoryUndo(home)).toBeUndefined()
    // single delete → terminal undo brings it back
    await c.deleteMemory(b.id)
    expect(undoMemoryChange(home)).toMatchObject({ restored: 1 })
    expect(loadMemories(home).map((m) => m.id).sort()).toEqual([a.id, b.id].sort())
  })
})
