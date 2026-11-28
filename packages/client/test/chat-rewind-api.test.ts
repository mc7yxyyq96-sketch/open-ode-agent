import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, applyEvent, emptyState, historyToItems, withHistory, type ChatState } from '../src'

// INV-2c 「时光倒流」 slice 3 over the API: step + conversation rewinds, chat undo / redo, the notice and a reloaded chat
let dir: string
let home: string
const servers: RunningServer[] = []
const f = (n: string) => path.join(dir, n)
const read = (n: string) => (fs.existsSync(f(n)) ? fs.readFileSync(f(n), 'utf8') : undefined)
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-home-'))
  fs.writeFileSync(f('a.txt'), 'one\n')
  fs.writeFileSync(f('b.txt'), 'bee\n')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const edit = (file: string, from: string, to: string) => ({ name: 'Edit', input: { file_path: file, old_string: from, new_string: to } })
const script = {
  turns: [
    [{ toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }, { name: 'Read', input: { file_path: 'b.txt' } }] }, { toolCalls: [edit('a.txt', 'one', 'two')] }, { toolCalls: [edit('b.txt', 'bee', 'BEE')] }, { text: 'edited' }],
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

describe('INV-2c chat rewinds over the API', () => {
  it('step + conversation: preview, mid-turn cut, undo brings the chat back, redo cuts it again', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const d = until(c, id, 'done')
    await c.send(id, 'edit both')
    await d
    const all = (await c.getSession(id)).messages
    const { steps } = await c.rewindSteps(id)
    const b = steps.find((x) => x.label === 'Edit b.txt')!
    // code only stays the default; with the conversation the preview says where the chat is cut
    expect((await c.stepRewindPreview(id, b.toolCallId)).messagesRemoved).toBe(0)
    const p = await c.stepRewindPreview(id, b.toolCallId, true)
    expect(p).toMatchObject({ chat: { widened: false }, messagesRemoved: all.length - p.chat!.at })
    const ev = until(c, id, 'session.rewound')
    const r = await c.rewind(id, { index: b.index, step: b.toolCallId, conversation: true })
    expect(r).toMatchObject({ conversation: true, chat: { at: p.chat!.at } })
    expect([read('a.txt'), read('b.txt')]).toEqual(['two\n', 'bee\n'])
    const rewound = (await ev) as any
    expect(rewound).toMatchObject({ conversation: true, at: p.chat!.at })
    let st: ChatState = applyEvent(emptyState(), { type: 'turn.start', text: 'edit both', index: 0 } as any)
    st = applyEvent(st, rewound)
    // a mid-turn cut does not drop the user message from the items; the client reloads the chat
    expect(st.items[0]).toMatchObject({ kind: 'user' })
    expect(st.items.at(-1)).toMatchObject({ rewind: { chat: true, undo: r.restorePoint } })
    const cut = (await c.getSession(id)).messages
    expect(cut).toHaveLength(p.chat!.at)
    st = withHistory(st, historyToItems(cut as any).items)
    expect(st.items.at(-1)).toMatchObject({ kind: 'notice', rewind: { undo: r.restorePoint } })

    const ev2 = until(c, id, 'session.rewind_undone')
    const u = await c.undoRewind(id, r.restorePoint)
    expect(u).toMatchObject({ kind: 'step', chat: 'restored', restored: [f('b.txt')] })
    expect((await c.getSession(id)).messages).toEqual(all)
    st = applyEvent(st, (await ev2) as any)
    expect(st.items.at(-1)).toMatchObject({ rewind: { undone: { chat: 'restored' }, redo: u.redo } })
    expect((st.items.at(-1) as any).text).toContain('conversation restored')

    const rd = await c.undoRewind(id, u.redo)
    expect(rd).toMatchObject({ kind: 'undo', chat: 'cut' })
    expect((await c.getSession(id)).messages).toHaveLength(p.chat!.at)
    expect(read('b.txt')).toBe('bee\n')
  }, 20_000)
})
