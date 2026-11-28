import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

// INV-2f 「时光倒流」 slice 6 over the API: the timeline and a file's diff preview (redacted)
let dir: string
let home: string
const servers: RunningServer[] = []
const SECRET = 'tok_0a1b2c3d4e5f6a7b8c9d'
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tl-proj-')))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-home-'))
  fs.mkdirSync(path.join(dir, 'sub'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const bash = (command: string) => ({ toolCalls: [{ name: 'Bash', input: { command } }] })
const script = {
  turns: [
    [bash('cd sub && export NODE_ENV=test'), { toolCalls: [{ name: 'Write', input: { file_path: 'conf.ini', content: `token=${SECRET}\nport=3000\n` } }] }, { text: 'one' }],
    [{ toolCalls: [{ name: 'Write', input: { file_path: 'b.txt', content: 'two\n' } }] }, { text: 'more' }],
  ],
}
async function boot() {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, type: string) {
  return new Promise<WireEvent>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      if (e.type === type) {
        sub.close()
        resolve(e)
      }
    })
  })
}
async function turn(c: AgentClient, id: string, text: string) {
  const d = until(c, id, 'done')
  await c.send(id, text)
  await d
}

describe('INV-2f timeline over the API', () => {
  it('lists messages, steps, shell changes and restore points; previews a diff with the secret hidden', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    await turn(c, id, 'first')
    await turn(c, id, 'second')
    let tl = await c.timeline(id)
    expect(tl.messages.map((m) => m.prompt)).toEqual(['first', 'second'])
    expect(tl.messages[0]).toMatchObject({ files: ['conf.ini'], shell: { cwd: { to: 'sub' } } })
    expect(tl.messages[0]!.steps.map((s) => s.label)).toEqual(['Write conf.ini'])
    const d = await c.rewindDiff(id, 'conf.ini', { index: tl.messages[0]!.index })
    expect(d).toMatchObject({ kind: 'text', dels: 2, adds: 0, redacted: 1 })
    expect(d.diff).toContain('-token=[REDACTED]')
    expect(JSON.stringify([tl, d])).not.toContain(SECRET)
    await c.rewind(id, { index: tl.messages[1]!.index, conversation: false })
    tl = await c.timeline(id)
    expect(tl.points).toMatchObject([{ kind: 'rewind', files: ['b.txt'] }])
    const p = await c.rewindDiff(id, 'b.txt', { point: tl.points[0]!.id })
    expect(p).toMatchObject({ kind: 'text', adds: 1, bytes: { now: null } })
    // a file no rewind takes back is never read
    expect(await c.rewindDiff(id, '/etc/hostname', { index: 0 })).toMatchObject({ kind: 'unavailable', bytes: { now: null } })
  }, 20_000)
})
