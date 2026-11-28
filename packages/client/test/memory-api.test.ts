import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

// BL-082: Settings → Memory over the API, and the per-session memory switch

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
async function boot(home: string, script: unknown) {
  const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, type: string) {
  const events: WireEvent[] = []
  return new Promise<WireEvent[]>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      if (e.type === type) {
        sub.close()
        resolve(events)
      }
    })
  })
}
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: Error) => e.message)

describe('memory over the API (BL-082)', () => {
  it('lists, adds, edits, deletes and clears memories; saves the switch and custom instructions', async () => {
    const home = tmp('mem-api-home-')
    const dir = tmp('mem-api-')
    const other = tmp('mem-api-other-')
    const c = await boot(home, { turns: [] })
    const r0 = await c.memory(dir)
    expect(r0).toMatchObject({ enabled: true, memories: [], file: path.join(home, '.ode', 'memory.json'), max: { count: 200, chars: 500 } })
    expect(r0.instructions).toMatchObject({ text: '', chars: 0, path: path.join(home, '.ode', 'AGENTS.md') })

    const a = await c.addMemory({ text: 'Reply in Chinese' })
    expect(a.duplicate).toBe(false)
    expect(a.memory).toMatchObject({ scope: 'user', source: 'user' })
    expect((await c.addMemory({ text: 'reply in chinese' })).duplicate).toBe(true)
    const p = await c.addMemory({ text: 'Run pnpm test before committing', scope: 'project', cwd: dir })
    expect(p.memory.project).toBe(dir)
    expect(await fail(c.addMemory({ text: 'x', scope: 'project' }))).toMatch(/project folder/)
    expect(await fail(c.addMemory({ text: 'my password is hunter22' }))).toMatch(/never store secrets/)
    expect(await fail(c.addMemory({ text: 'x', cwd: 'rel' }))).toMatch(/absolute/)

    const here = await c.memory(dir)
    expect(here.memories.map((m) => [m.text, m.active])).toEqual([
      ['Run pnpm test before committing', true],
      ['Reply in Chinese', true],
    ])
    expect((await c.memory(other)).memories.find((m) => m.scope === 'project')?.active).toBe(false)

    expect((await c.updateMemory(a.memory.id, { text: 'Reply in 简体中文' })).memory.text).toBe('Reply in 简体中文')
    expect(await fail(c.updateMemory('mem_nope', { text: 'x' }))).toMatch(/No such memory/)
    await c.deleteMemory(a.memory.id)
    expect(await fail(c.deleteMemory(a.memory.id))).toMatch(/No such memory/)
    expect((await c.clearMemories({ cwd: dir })).removed).toBe(1)
    expect((await c.memory()).memories).toEqual([])

    expect(await c.setMemoryEnabled(false)).toEqual({ enabled: false, autoLearn: true, pastChats: true })
    expect((await c.memory()).enabled).toBe(false)
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toEqual({ memory: { enabled: false } })

    const ins = await c.setInstructions('Prefer small commits.')
    expect(ins).toMatchObject({ text: 'Prefer small commits.\n', chars: 'Prefer small commits.'.length })
    expect((await c.instructions()).text).toBe('Prefer small commits.\n')
    expect(await fail(c.setInstructions('key sk-proj-abcdefghijklmnopqrstuvwx1234'))).toMatch(/API key/)
    expect((await c.setInstructions('')).chars).toBe(0)
    expect(fs.existsSync(path.join(home, '.ode', 'AGENTS.md'))).toBe(false)
  })

  it('sessions get the Remember tool and memories by default; the per-session switch turns them off', async () => {
    const home = tmp('mem-api-home-')
    const dir = tmp('mem-api-')
    const script = {
      turns: [
        [{ toolCalls: [{ name: 'Remember', input: { memory: 'The user likes tabs', scope: 'user' } }] }, { text: 'Saved.' }],
        [{ text: 'ok' }],
      ],
    }
    const c = await boot(home, script)
    await c.addMemory({ text: 'Answer tersely' })
    const s = await c.createSession({ cwd: dir, provider: 'mock' })
    const id = s.meta.id
    expect(s.memory).toBe(true)
    expect(s.memoryOverride).toBeUndefined()
    const done = until(c, id, 'done')
    await c.send(id, 'remember I like tabs')
    const ev = await done
    const r = ev.find((e) => e.type === 'tool.result') as any
    expect(r.output).toMatch(/^Remembered/)
    expect(ev.some((e) => e.type === 'permission.request')).toBe(false)
    const list = await c.memory(dir)
    expect(list.memories[0]).toMatchObject({ text: 'The user likes tabs', source: 'agent', sessionId: id })

    // turn it off for this session only
    await c.updateSession(id, { memory: false })
    const d = await c.getSession(id)
    expect(d.memory).toBe(false)
    expect(d.memoryOverride).toBe(false)
    expect(d.meta.memory).toBe(false)
    expect(await fail(c.updateSession(id, { memory: 'yes' as any }))).toMatch(/memory must be/)
    await c.updateSession(id, { memory: null })
    expect((await c.getSession(id)).memory).toBe(true)
    expect((await c.getSession(id)).meta.memory).toBeUndefined()

    // global switch off: new sessions start without it, unless they ask
    await c.setMemoryEnabled(false)
    expect((await c.createSession({ cwd: dir, provider: 'mock' })).memory).toBe(false)
    const on = await c.createSession({ cwd: dir, provider: 'mock', memory: true })
    expect(on.memory).toBe(true)
    expect(on.meta.memory).toBe(true)
  })
})
