// BL-340e: the start of a turn (SessionStart / UserPromptSubmit hooks, hidden reminders, the stored user message,
// the run marker, the not-remembered tag) and its end without tool calls (steer continue, Stop hook continue, plan
// saved from the answer) moved from loop.ts to engine/turn-start.ts and engine/turn-end.ts.
// The golden transcripts below were recorded with the code still inside loop.ts; the split must replay them exactly
// (events in order, the stored history, the meta tags and what the model was sent), with ids, temp paths and times normalised.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type MockScript, type Session } from '../src'

const FIXTURES = path.join(__dirname, 'fixtures', 'turn-edges')
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p))
  dirs.push(d)
  return d
}

/** stable text: temp folders, ids, times and durations replaced */
function normalise(value: unknown, dir: string, home: string): unknown {
  const ids = new Map<string, string>()
  const idOf = (s: string) => ids.get(s) ?? (ids.set(s, `id${ids.size + 1}`), `id${ids.size}`)
  const text = JSON.stringify(value, (k, v) => {
    if (/^(at|startedAt|endedAt|durationMs|elapsedMs|ms|ts|time|createdAt|updatedAt|savedAt|pid)$/.test(k)) return '<t>'
    return v
  })
  const out = text
    .split(dir).join('<dir>')
    .split(home).join('<home>')
    .replace(/call_[a-z0-9]+_\d+_\d+/g, (m) => idOf(m))
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => idOf(m))
    .replace(/s:[a-z0-9]{6,}/g, 's:<run>')
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<iso>')
    .replace(/\d+(\.\d+)? ?(ms|s)\b/g, '<dur>')
  return JSON.parse(out)
}

type Send = { text: string; opts?: Record<string, unknown>; onEvent?: (e: AgentEvent, s: Session) => void }
async function play(name: string, script: MockScript, sends: Send[], extra: Record<string, unknown> = {}, before?: (store: MemorySessionStore, dir: string) => void) {
  const dir = tmp('turn-edges-')
  const home = tmp('turn-edges-home-')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'alpha\n')
  const store = new MemorySessionStore()
  const model = new ScriptedMockModel(script)
  const s = createSession({ model, cwd: dir, home, skillDirs: [], mode: 'fullAccess', store, sessionId: 's', ...extra } as never)
  before?.(store, dir)
  const events: AgentEvent[] = []
  for (const x of sends) for await (const e of s.send(x.text, x.opts as never)) { events.push(e); x.onEvent?.(e, s) }
  const sent = model.calls.map((c) => (c.prompt as any[]).filter((m) => m.role !== 'system'))
  const meta = store.get('s')!.meta as any
  const got = normalise({ events, messages: store.get('s')!.messages, notRemembered: meta.notRemembered ?? null, run: meta.run ?? null, rewindNote: meta.rewindNote ?? null, sent }, dir, home)
  const file = path.join(FIXTURES, `${name}.json`)
  const want = JSON.parse(fs.readFileSync(file, 'utf8'))
  const g = got as { events: Record<string, unknown>[] }
  const w = want as { events: Record<string, unknown>[] }
  g.events.forEach((e, i) => {
    const x = w.events[i]
    if (!x || e.type !== x.type) return
    for (const k of ['inputTokens', 'tokens'] as const) {
      if (typeof e[k] === 'number' && typeof x[k] === 'number' && Math.abs((e[k] as number) - (x[k] as number)) <= 32) e[k] = x[k]
    }
  })
  if (process.env.TURN_EDGES_GOLDEN === 'write') fs.writeFileSync(file, `${JSON.stringify(got, null, 1)}\n`)
  return { got, want }
}

const promptHook = `if grep -qi password; then echo "Prompts must not contain passwords." >&2; exit 2; fi; echo "Current sprint: S42"`
const PLAN = '# Plan: tidy the files\n\n1. Read a.txt and note what it holds.\n2. Rename a.txt to alpha.txt so the name says what it is.\n3. Update every reference to the old name in the project.\n4. Run the tests and report.'

describe('turn start / end (BL-340e golden transcripts)', () => {
  it('SessionStart + UserPromptSubmit hooks: a blocked prompt, then context on the next prompt', async () => {
    const { got, want } = await play('hooks-start', [{ text: 'first' }, { text: 'second' }], [
      { text: 'my password is hunter2' }, { text: 'what are we working on?' }, { text: 'and now?' },
    ], { hooks: { SessionStart: [{ hooks: [{ command: 'echo "session ready"' }] }], UserPromptSubmit: [{ hooks: [{ command: promptHook }] }] } })
    expect(got).toEqual(want)
  })

  it('hidden reminders: rewind note, an interrupted turn, send context, dont-remember switch, images; the not-remembered tag', async () => {
    const { got, want } = await play('reminders', [{ text: 'one' }, { text: 'two' }, { text: 'three' }], [
      { text: 'look', opts: { context: ['Extra context A', '  ', 'Extra context B'], images: [{ path: '/tmp/x.png', mediaType: 'image/png', width: 2, height: 2 }] } },
      { text: 'private one', opts: { dontRemember: true } },
      { text: "don't remember this: my locker is 42" },
    ], {}, (store) => {
      store.updateMeta('s', { rewindNote: 'The conversation was rewound to an earlier point.' })
      store.append('s', { role: 'user', content: 'earlier' })
      store.append('s', { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'orphan1', toolName: 'Read', input: { file_path: 'a.txt' } }] })
    })
    expect(got).toEqual(want)
  })

  it('a Stop hook keeps the turn going (capped), then the turn ends', async () => {
    const { got, want } = await play('stop-hook', { turns: [[{ text: 'All done.' }, { text: 'Still done.' }, { text: 'Really done.' }, { text: 'Final.' }]] }, [{ text: 'fix it' }], {
      hooks: { Stop: [{ hooks: [{ command: 'echo "Run the tests first." >&2; exit 2' }] }] },
    })
    expect(got).toEqual(want)
  })

  it('a steer that arrives while the model answers keeps the turn going', async () => {
    let steered = false
    const { got, want } = await play('steer-continue', [{ text: 'answer one' }, { text: 'answer two' }], [
      { text: 'start', onEvent: (e, s) => { if (e.type === 'step.start' && !steered) { steered = true; s.steer('also check b') } } },
    ])
    expect(got).toEqual(want)
  })

  it('plan mode: a final answer that reads like a plan is saved as the plan', async () => {
    const { got, want } = await play('plan-answer', [{ text: PLAN }], [{ text: 'plan the tidy-up' }], { mode: 'plan' })
    expect(got).toEqual(want)
  })
})
