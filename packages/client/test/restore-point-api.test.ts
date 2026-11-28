import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, applyEvent, emptyState, type ChatState } from '../src'

// INV-2a 「时光倒流」 slice 1 over the API: a rewind keeps what you edited, leaves a restore point, and can be undone
let dir: string
let home: string
const servers: RunningServer[] = []
const f = (n: string) => path.join(dir, n)
const read = (n: string) => (fs.existsSync(f(n)) ? fs.readFileSync(f(n), 'utf8') : undefined)
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-home-'))
  fs.writeFileSync(f('a.txt'), 'one\n')
  fs.writeFileSync(f('b.txt'), 'bee\n')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const script = {
  turns: [
    [
      { toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }, { name: 'Read', input: { file_path: 'b.txt' } }] },
      { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'one', new_string: 'two' } }, { name: 'Edit', input: { file_path: 'b.txt', old_string: 'bee', new_string: 'BEE' } }] },
      { text: 'edited' },
    ],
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

describe('INV-2a restore points over the API', () => {
  it('keeps your edit, streams the restore point, undoes the rewind, and the notice tracks it', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const d = until(c, id, 'done')
    await c.send(id, 'loud')
    await d
    expect([read('a.txt'), read('b.txt')]).toEqual(['two\n', 'BEE\n'])
    await expect(c.undoRewind(id)).rejects.toThrow(/nothing to undo/)
    // you edit b.txt by hand; the rewind leaves it alone
    fs.writeFileSync(f('b.txt'), 'mine\n')
    const ev = until(c, id, 'session.rewound')
    const r = await c.rewind(id, { index: 0, conversation: false })
    expect(r.kept).toEqual([f('b.txt')])
    expect(r.restored).toEqual([f('a.txt')])
    expect([read('a.txt'), read('b.txt')]).toEqual(['one\n', 'mine\n'])
    const rewound = (await ev) as any
    expect(rewound).toMatchObject({ kept: [f('b.txt')], restorePoint: -1 })
    let st: ChatState = applyEvent(emptyState(), rewound)
    expect(st.items.at(-1)).toMatchObject({ kind: 'notice', rewind: { undo: -1, kept: [f('b.txt')], restored: 1 } })
    expect((st.items.at(-1) as any).text).toContain('1 kept as you changed them')
    expect((await c.restorePoints(id)).points).toMatchObject([{ id: -1, toIndex: 0, prompt: 'loud', files: [f('a.txt')] }])

    const ev2 = until(c, id, 'session.rewind_undone')
    const u = await c.undoRewind(id)
    expect(u).toMatchObject({ id: -1, restored: [f('a.txt')], kept: [], failed: [] })
    expect([read('a.txt'), read('b.txt')]).toEqual(['two\n', 'mine\n'])
    st = applyEvent(st, (await ev2) as any)
    const n = st.items.at(-1) as any
    expect(n.rewind.undo).toBeUndefined()
    expect(n.rewind.undone).toEqual({ restored: 1, kept: [] })
    expect(n.text).toContain('Rewind undone · 1 file put back')
    // INV-2c: the undo can be redone, and the redo undone again
    expect(n.rewind.redo).toBe(-2)
    expect((await c.restorePoints(id)).points).toMatchObject([{ id: -2, kind: 'undo', undoes: 'rewind' }])
    const ev3 = until(c, id, 'session.rewind_undone')
    const rd = await c.undoRewind(id, -2)
    expect(rd).toMatchObject({ kind: 'undo', restored: [f('a.txt')] })
    expect([read('a.txt'), read('b.txt')]).toEqual(['one\n', 'mine\n'])
    st = applyEvent(st, (await ev3) as any)
    const m = st.items.at(-1) as any
    expect(m.rewind).toMatchObject({ redone: true, undo: rd.redo })
    expect(m.rewind.redo).toBeUndefined()
    expect(m.text).toMatch(/· Rewind redone$/)
  }, 20_000)

  it('overwrites your edit only when asked, after saving it, so undo brings it back', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const d = until(c, id, 'done')
    await c.send(id, 'loud')
    await d
    fs.writeFileSync(f('b.txt'), 'mine\n')
    const r = await c.rewind(id, { index: 0, conversation: false, overwriteChanged: true })
    expect(r.kept).toEqual([])
    expect([read('a.txt'), read('b.txt')]).toEqual(['one\n', 'bee\n'])
    await c.undoRewind(id, r.restorePoint)
    expect([read('a.txt'), read('b.txt')]).toEqual(['two\n', 'mine\n'])
  }, 20_000)
})
