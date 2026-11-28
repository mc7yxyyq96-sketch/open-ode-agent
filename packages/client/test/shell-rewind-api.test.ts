import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, applyEvent, emptyState, type ChatState } from '../src'

// INV-2d 「时光倒流」 slice 4 over the API: the agent shell's folder / variables in the preview, the rewind, the notice and undo
let dir: string
let home: string
const servers: RunningServer[] = []
const SECRET = 'tok_0a1b2c3d4e5f6a7b8c9d'
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sh-proj-')))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-home-'))
  fs.mkdirSync(path.join(dir, 'sub'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const bash = (command: string) => ({ toolCalls: [{ name: 'Bash', input: { command } }] })
const script = {
  turns: [
    [bash('cd sub && export NODE_ENV=test'), { text: 'in sub' }],
    [bash(`cd .. && export NODE_ENV=prod DEPLOY_TOKEN=${SECRET}`), { toolCalls: [{ name: 'Write', input: { file_path: 'out.txt', content: 'x\n' } }] }, { text: 'back' }],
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

describe('INV-2d agent shell over the API', () => {
  it('previews, rewinds, streams and undoes the shell change; no secret value ever crosses the wire', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    await turn(c, id, 'go to sub')
    await turn(c, id, 'go back')
    const users = (await c.getSession(id)).messages.flatMap((m, i) => (m.role === 'user' ? [i] : []))
    const p = await c.rewindPreview(id, users[1]!)
    const want = { cwd: { from: '', to: 'sub' }, env: [{ name: 'DEPLOY_TOKEN', secret: true }, { name: 'NODE_ENV', from: 'prod', to: 'test' }] }
    expect(p.shell).toEqual(want)
    const ev = until(c, id, 'session.rewound')
    const r = await c.rewind(id, { index: users[1]!, conversation: false })
    expect(r.shell).toEqual(want)
    const rewound = (await ev) as any
    expect(rewound.shell).toEqual(want)
    let st: ChatState = applyEvent(emptyState(), rewound)
    const n = st.items.at(-1) as any
    expect(n.rewind.shell).toEqual(want)
    expect(n.text).toContain('agent shell back in sub, 2 variables')
    const ev2 = until(c, id, 'session.rewind_undone')
    const u = await c.undoRewind(id)
    expect(u.shell).toEqual({ cwd: { from: 'sub', to: '' }, env: [{ name: 'DEPLOY_TOKEN', secret: true }, { name: 'NODE_ENV', from: 'test', to: 'prod' }] })
    st = applyEvent(st, (await ev2) as any)
    expect((st.items.at(-1) as any).rewind.undone.shell).toEqual(u.shell)
    expect((await c.restorePoints(id)).points[0]).toMatchObject({ kind: 'undo', shell: true })
    // the shell state the server keeps for the chat has the secret only as a hash
    const meta = (await c.getSession(id)).meta as any
    expect(meta.shell.env.DEPLOY_TOKEN).toMatchObject({ secret: true })
    expect(JSON.stringify([p, r, rewound, u, meta, (await c.restorePoints(id)).points])).not.toContain(SECRET)
  }, 20_000)
})
