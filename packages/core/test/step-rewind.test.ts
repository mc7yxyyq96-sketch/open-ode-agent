import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  applyStepRewind,
  createSession,
  listRestorePoints,
  MemorySessionStore,
  planRewind,
  planStepRewind,
  rewindableSteps,
  ScriptedMockModel,
  SqliteSessionStore,
  undoRewind,
  type MockScript,
  type SessionStore,
} from '../src'

// INV-2b 「时光倒流」 slice 2: rewind the code to just before one tool call; the message and the conversation stay
let dir: string
const f = (n: string) => path.join(dir, n)
const read = (n: string) => (fs.existsSync(f(n)) ? fs.readFileSync(f(n), 'utf8') : undefined)
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-step-'))
  fs.writeFileSync(f('a.txt'), 'one\n')
  fs.writeFileSync(f('b.txt'), 'bee\n')
})

const edit = (file: string, from: string, to: string) => ({ toolCalls: [{ name: 'Edit', input: { file_path: file, old_string: from, new_string: to } }] })
/** message 0: edit a, edit b, a shell command, edit a again, write c; message 1: edit b again */
const script: MockScript = {
  turns: [
    [
      { toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }, { name: 'Read', input: { file_path: 'b.txt' } }] },
      edit('a.txt', 'one', 'two'),
      edit('b.txt', 'bee', 'BEE'),
      { toolCalls: [{ name: 'Bash', input: { command: 'echo side > side.txt' } }] },
      edit('a.txt', 'two', 'three'),
      { toolCalls: [{ name: 'Write', input: { file_path: 'c.txt', content: 'sea\n' } }] },
      { text: 'done' },
    ],
    [edit('b.txt', 'BEE', 'BEE 2'), { text: 'more' }],
  ],
}

async function run(store: SessionStore = new MemorySessionStore()) {
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], mode: 'auto', store })
  for await (const _ of s.send('make changes')) void _
  for await (const _ of s.send('and b again')) void _
  return { s, store, cps: store.checkpoints!, steps: rewindableSteps(store.checkpoints!, s.id) }
}
const state = () => [read('a.txt'), read('b.txt'), read('c.txt')]

describe('INV-2b step rewind', () => {
  it('records every edit call as a step with its own before / after', async () => {
    const { steps } = await run()
    expect(state()).toEqual(['three\n', 'BEE 2\n', 'sea\n'])
    expect(steps.map((x) => [x.index, x.label, x.position, x.total])).toEqual([
      [0, 'Edit a.txt', 1, 4],
      [0, 'Edit b.txt', 2, 4],
      [0, 'Edit a.txt', 3, 4],
      [0, 'Write c.txt', 4, 4],
      [2, 'Edit b.txt', 1, 1],
    ].map(([i, l, p, t]) => [i === 2 ? expect.any(Number) : i, l, p, t]))
  })

  it('goes back to just before one call: later edits undone, earlier kept, conversation kept, shell listed', async () => {
    const { s, store, cps, steps } = await run()
    const n = s.messages().length
    const plan = planStepRewind({ store, checkpoints: cps, sessionId: s.id, step: steps[1]!.toolCallId })
    expect(plan.step).toMatchObject({ label: 'Edit b.txt', position: 2, total: 4 })
    expect(plan.messagesRemoved).toBe(0)
    expect(plan.files.map((x) => [path.basename(x.path), x.action])).toEqual([['a.txt', 'restore'], ['b.txt', 'restore'], ['c.txt', 'delete']])
    expect(plan.irreversible.map((a) => a.summary)).toEqual(['echo side > side.txt'])
    const r = s.rewind(0, { code: true, conversation: false, step: steps[1]!.toolCallId })
    expect(r.step?.label).toBe('Edit b.txt')
    // a keeps the first edit (step 1), b and c go back to before step 2
    expect(state()).toEqual(['two\n', 'bee\n', undefined])
    expect(s.messages()).toHaveLength(n)
    expect(store.get(s.id)!.meta.rewindNote).toMatch(/just before your step "Edit b.txt" \(step 2 of 4/)
    expect(listRestorePoints(cps, s.id)).toMatchObject([{ kind: 'step', toolCallId: steps[1]!.toolCallId, prompt: 'Edit b.txt' }])
    // only step 1 is left to rewind to; the whole message still goes back to the start
    expect(rewindableSteps(cps, s.id).map((x) => x.label)).toEqual(['Edit a.txt'])
    expect(planRewind({ store, checkpoints: cps, sessionId: s.id, index: 0 }).files.map((x) => path.basename(x.path))).toEqual(['a.txt'])
    // and the step rewind can be undone
    undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(state()).toEqual(['three\n', 'BEE 2\n', 'sea\n'])
  })

  it('keeps a file you changed since, unless asked', async () => {
    const { s, store, cps, steps } = await run()
    fs.writeFileSync(f('b.txt'), 'mine\n')
    const r = applyStepRewind({ store, checkpoints: cps, sessionId: s.id, step: steps[0]!.toolCallId })
    expect(r.kept).toEqual([f('b.txt')])
    expect(state()).toEqual(['one\n', 'mine\n', undefined])
    // b keeps its history: still rewindable, now with overwrite
    const again = rewindableSteps(cps, s.id).find((x) => x.label === 'Edit b.txt')!
    expect(applyStepRewind({ store, checkpoints: cps, sessionId: s.id, step: again.toolCallId, overwriteChanged: true }).restored).toEqual([f('b.txt')])
    expect(read('b.txt')).toBe('bee\n')
  })

  it('refuses unknown steps; SQLite keeps the in-between states across a restart', async () => {
    const file = path.join(dir, 'sessions.db')
    const { s, store, steps } = await run(new SqliteSessionStore(file))
    expect(() => planStepRewind({ store, checkpoints: store.checkpoints!, sessionId: s.id, step: 'nope' })).toThrow(/no recorded edit step/)
    ;(store as SqliteSessionStore).close()
    const again = new SqliteSessionStore(file)
    // "two" exists only between step 1 and step 3: its blob must survive pruning
    applyStepRewind({ store: again, checkpoints: again.checkpoints!, sessionId: s.id, step: steps[2]!.toolCallId })
    // later messages' edits go too (back to that moment): b loses message 1's edit
    expect(state()).toEqual(['two\n', 'BEE\n', undefined])
    again.close()
  })
})
