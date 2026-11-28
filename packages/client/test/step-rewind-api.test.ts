import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, applyEvent, emptyState } from '../src'

// INV-2b 「时光倒流」 slice 2 over the API: list the edit steps, preview one, rewind the code to just before it
let dir: string
let home: string
const servers: RunningServer[] = []
const f = (n: string) => path.join(dir, n)
const read = (n: string) => (fs.existsSync(f(n)) ? fs.readFileSync(f(n), 'utf8') : undefined)
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-home-'))
  fs.writeFileSync(f('a.txt'), 'one\n')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const script = {
  turns: [
    [
      { toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] },
      { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'one', new_string: 'two' } }] },
      { toolCalls: [{ name: 'Write', input: { file_path: 'b.txt', content: 'bee\n' } }] },
      { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'two', new_string: 'three' } }] },
      { text: 'edited' },
    ],
  ],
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

describe('INV-2b step rewind over the API', () => {
  it('lists steps, previews one, rewinds to before it, streams it and the notice says which step', async () => {
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const d = until(c, id, 'done')
    await c.send(id, 'go')
    await d
    const { steps } = await c.rewindSteps(id)
    expect(steps.map((x) => [x.index, x.label, x.position, x.total])).toEqual([[0, 'Edit a.txt', 1, 3], [0, 'Write b.txt', 2, 3], [0, 'Edit a.txt', 3, 3]])
    const p = await c.stepRewindPreview(id, steps[1]!.toolCallId)
    expect(p.step).toMatchObject({ label: 'Write b.txt', position: 2 })
    expect(p.files.map((x) => [path.basename(x.path), x.action])).toEqual([['a.txt', 'restore'], ['b.txt', 'delete']])
    await expect(c.stepRewindPreview(id, 'nope')).rejects.toThrow(/no recorded edit step/)

    const ev = until(c, id, 'session.rewound')
    const r = await c.rewind(id, { index: 0, step: steps[1]!.toolCallId })
    expect(r).toMatchObject({ code: true, conversation: false, step: { label: 'Write b.txt' } })
    expect([read('a.txt'), read('b.txt')]).toEqual(['two\n', undefined])
    expect((await c.getSession(id)).messages.length).toBeGreaterThan(1)
    const e = (await ev) as any
    expect(e.step).toMatchObject({ label: 'Write b.txt', position: 2, total: 3 })
    const st = applyEvent(emptyState(), e)
    expect(st.items.at(-1)).toMatchObject({ kind: 'notice', rewind: { step: { label: 'Write b.txt', position: 2, total: 3 }, undo: -1 } })
    expect((st.items.at(-1) as any).text).toContain('Code rewound to before step “Write b.txt” (2 of 3)')
    // only step 1 is left; undo brings the rest back
    expect((await c.rewindSteps(id)).steps.map((x) => x.label)).toEqual(['Edit a.txt'])
    await c.undoRewind(id)
    expect([read('a.txt'), read('b.txt')]).toEqual(['three\n', 'bee\n'])
  }, 20_000)
})
