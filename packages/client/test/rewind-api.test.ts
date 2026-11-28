import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, ApiError, applyEvent, emptyState, historyToItems, type ChatState } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-home-'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const script = {
  turns: [
    [{ toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] }, { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'one', new_string: 'two' } }] }, { text: 'edited' }],
    [{ toolCalls: [{ name: 'Write', input: { file_path: 'new.txt', content: 'fresh\n' } }, { name: 'Bash', input: { command: 'echo hi' } }] }, { text: 'wrote' }],
  ],
}

async function boot(extra: Record<string, unknown> = {}) {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any, ...extra }, heartbeatMs: 50 })
  servers.push(s)
  return { c: new AgentClient(s.url, s.token), s }
}
function until(c: AgentClient, id: string, type: string, events: WireEvent[] = []) {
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

describe('rewind over the API', () => {
  it('previews, rewinds code and conversation, and streams session.rewound', async () => {
    const { c } = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const all: WireEvent[] = []
    for (const t of ['make it two', 'add a file']) {
      const d = until(c, id, 'done', all)
      await c.send(id, t)
      await d
    }
    const starts = all.filter((e) => e.type === 'turn.start') as any[]
    expect(starts.map((e) => e.index)).toEqual([0, 6])
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('two\n')

    const p = await c.rewindPreview(id, 6)
    expect(p).toMatchObject({ index: 6, prompt: 'add a file', irreversible: [{ tool: 'Bash', summary: 'echo hi', index: 6 }] })
    expect(p.files).toEqual([{ path: path.join(dir, 'new.txt'), action: 'delete' }])
    expect((await c.rewindPreview(id, 0)).files.map((f) => f.action)).toEqual(['restore', 'delete'])

    await expect(c.rewindPreview(id, 1)).rejects.toThrow(/not a user message/)
    await expect(c.rewind(id, { index: 3 })).rejects.toBeInstanceOf(ApiError)

    const ev = until(c, id, 'session.rewound')
    const r = await c.rewind(id, { index: 6 })
    expect(r).toMatchObject({ code: true, conversation: true, prompt: 'add a file', restored: [path.join(dir, 'new.txt')] })
    expect(fs.existsSync(path.join(dir, 'new.txt'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('two\n')
    const rewound = (await ev).at(-1) as any
    expect(rewound).toMatchObject({ type: 'session.rewound', index: 6, conversation: true, prompt: 'add a file' })

    // the reducer drops the rewound turn from the transcript
    const det = await c.getSession(id)
    expect(det.messages).toHaveLength(6)
    let st: ChatState = { ...emptyState(), items: historyToItems(det.messages as any).items }
    expect(st.items.filter((i) => i.kind === 'user').map((i: any) => i.index)).toEqual([0])

    // code only for the first message: files go back, chat stays
    const r2 = await c.rewind(id, { index: 0, conversation: false })
    expect(r2.restored).toEqual([path.join(dir, 'a.txt')])
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('one\n')
    expect((await c.getSession(id)).messages).toHaveLength(6)
    st = applyEvent(st, { type: 'session.rewound', index: 0, code: true, conversation: false, prompt: 'make it two', restored: r2.restored, seq: 99 })
    expect(st.items.at(-1)).toMatchObject({ kind: 'notice', text: 'Code rewound to before “make it two” · 1 file restored · conversation kept' })
    expect(st.items.filter((i) => i.kind === 'user')).toHaveLength(1)
  }, 20_000)

  it('refuses while a turn runs', async () => {
    const { c } = await boot({ mockChunkDelayMs: 40 })
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const d = until(c, id, 'done')
    await c.send(id, 'make it two')
    await expect(c.rewind(id, { index: 0 })).rejects.toThrow(/stop the running turn/)
    await d
  }, 20_000)

  it('works on a session reopened after a server restart', async () => {
    const first = await boot()
    const id = (await first.c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const d = until(first.c, id, 'done')
    await first.c.send(id, 'make it two')
    await d
    await first.s.close()
    servers.splice(servers.indexOf(first.s), 1)
    const { c } = await boot()
    const r = await c.rewind(id, { index: 0 })
    expect(r.restored).toEqual([path.join(dir, 'a.txt')])
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('one\n')
    expect((await c.getSession(id)).messages).toEqual([])
  }, 20_000)
})
