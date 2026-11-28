import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, historyToItems } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-home-'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const script = {
  turns: [
    [{ toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] }, { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'one', new_string: 'two' } }] }, { text: 'edited' }],
    [{ text: 'second answer' }],
  ],
}

async function boot(extra: Record<string, unknown> = {}) {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any, ...extra }, heartbeatMs: 50 })
  servers.push(s)
  return { c: new AgentClient(s.url, s.token), s }
}
function until(c: AgentClient, id: string, type: string) {
  return new Promise<WireEvent[]>((resolve) => {
    const events: WireEvent[] = []
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      if (e.type === type) {
        sub.close()
        resolve(events)
      }
    })
  })
}
async function turn(c: AgentClient, id: string, text: string) {
  const d = until(c, id, 'done')
  await c.send(id, text)
  return d
}

describe('fork over the API', () => {
  it('forks before a message, lists the fork, and both branches continue independently', async () => {
    const { c } = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    await turn(c, id, 'make it two')
    await turn(c, id, 'and explain')
    const src = await c.getSession(id)
    expect(src.messages).toHaveLength(8)

    const r = await c.fork(id, { index: 6 })
    expect(r).toMatchObject({ prompt: 'and explain', copied: 6, checkpoints: 1 })
    const fid = r.session.meta.id
    expect(fid).not.toBe(id)
    expect(r.session.meta.forkedFrom).toMatchObject({ id, index: 6 })
    expect(r.session.mode).toBe('auto')
    expect(r.session.busy).toBe(false)
    expect(historyToItems(r.session.messages as any).items.filter((i) => i.kind === 'user')).toHaveLength(1)

    const list = await c.listSessions()
    expect(list.map((s) => s.id)).toContain(fid)
    expect(list.find((s) => s.id === fid)!.forkedFrom?.id).toBe(id)

    await turn(c, fid, 'a different question')
    expect((await c.getSession(fid)).messages).toHaveLength(8)
    expect((await c.getSession(id)).messages).toHaveLength(8)

    // the fork can rewind the edit it inherited, without touching the source
    const rw = await c.rewind(fid, { index: 0 })
    expect(rw.restored).toEqual([path.join(dir, 'a.txt')])
    expect((await c.getSession(id)).messages).toHaveLength(8)

    // full copy, custom title, and errors
    const all = await c.fork(id, { title: '  Try B  ' })
    expect(all.copied).toBe(8)
    expect(all.prompt).toBe('')
    expect(all.session.meta.title).toBe('Try B')
    await expect(c.fork(id, { index: 1 })).rejects.toThrow(/not a user message/)
    await expect(c.fork(id, { index: 99 })).rejects.toThrow(/bad fork index/)
    await expect(c.fork('missing')).rejects.toThrow(/not found/)
  }, 20_000)

  it('while a turn runs: earlier messages can be forked, the whole conversation cannot', async () => {
    const { c } = await boot({ mockChunkDelayMs: 40 })
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    await turn(c, id, 'make it two')
    const d = until(c, id, 'done')
    await c.send(id, 'and explain')
    await expect(c.fork(id)).rejects.toThrow(/stop the running turn/)
    expect((await c.fork(id, { index: 0 })).copied).toBe(0)
    await d
  }, 20_000)

  it('works after a server restart', async () => {
    const first = await boot()
    const id = (await first.c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    await turn(first.c, id, 'make it two')
    await first.s.close()
    servers.splice(servers.indexOf(first.s), 1)
    const { c } = await boot()
    const r = await c.fork(id)
    expect(r.copied).toBe(6)
    expect((await c.getSession(r.session.meta.id)).messages).toHaveLength(6)
  }, 20_000)
})
