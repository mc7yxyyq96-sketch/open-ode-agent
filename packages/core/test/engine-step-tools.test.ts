// BL-340d: the tool phase of a model step (Task groups, parallel reads, one-by-one calls, edit diagnostics batch,
// loop guard, ended background jobs / helpers, the stored tool message) moved from loop.ts to engine/step-tools.ts.
// The golden transcripts below were recorded with the code still inside loop.ts; the split must replay them exactly
// (events in order and the stored history), with ids, temp paths and timings normalised.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type MockScript } from '../src'

const FIXTURES = path.join(__dirname, 'fixtures', 'step-tools')
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p))
  dirs.push(d)
  return d
}

/** stable text: temp folders, mock call ids, times and durations replaced */
function normalise(value: unknown, dir: string, home: string): unknown {
  const ids = new Map<string, string>()
  const idOf = (s: string) => ids.get(s) ?? (ids.set(s, `id${ids.size + 1}`), `id${ids.size}`)
  const text = JSON.stringify(value, (k, v) => {
    if (/^(at|startedAt|endedAt|durationMs|elapsedMs|ms|ts|time|createdAt|updatedAt|pid)$/.test(k)) return '<t>'
    return v
  })
  const out = text
    .split(dir).join('<dir>')
    .split(home).join('<home>')
    .replace(/call_[a-z0-9]+_\d+_\d+/g, (m) => idOf(m))
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => idOf(m))
    .replace(/\b(bg|job)[-_]?[a-z0-9]{4,}\b/g, (m) => idOf(m))
    .replace(/pid \d+/g, 'pid <n>')
    .replace(/\d+(\.\d+)? ?(ms|s)\b/g, '<dur>')
  return JSON.parse(out)
}

async function play(name: string, script: MockScript, prompts: string[], extra: Record<string, unknown> = {}, setup?: (dir: string) => void) {
  const dir = tmp('step-tools-')
  const home = tmp('step-tools-home-')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'alpha\n')
  fs.writeFileSync(path.join(dir, 'b.txt'), 'beta\n')
  setup?.(dir)
  const store = new MemorySessionStore()
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, home, skillDirs: [], mode: 'fullAccess', store, sessionId: 's', ...extra } as never)
  const events: AgentEvent[] = []
  for (const p of prompts) for await (const e of s.send(p)) events.push(e)
  const got = normalise({ events, messages: store.get('s')!.messages }, dir, home)
  const want = JSON.parse(fs.readFileSync(fileFor(name), 'utf8'))
  envTokenSlack(got, want)
  if (process.env.STEP_TOOLS_GOLDEN === 'write') fs.writeFileSync(fileFor(name), `${JSON.stringify(got, null, 1)}\n`)
  return { got, want }
}

const fileFor = (name: string) => path.join(FIXTURES, `${name}.json`)

/**
 * System prompt embeds platform (`darwin` vs `linux`), un-normalised `TMPDIR` length, and built-in tool names,
 * and started-job replies include PID digits; accept small mock `inputTokens`/`tokens` estimate drift only.
 */
function envTokenSlack(got: unknown, want: unknown) {
  const g = got as { events: Record<string, unknown>[]; messages: Array<Record<string, unknown>> }
  const w = want as { events: Record<string, unknown>[]; messages: Array<Record<string, unknown>> }
  const alignTokText = (a: string, b: string) => {
    const mA = / · (\d+\.\d)k tokens · /.exec(a)
    const mB = / · (\d+\.\d)k tokens · /.exec(b)
    if (mA && mB && Math.abs(Number(mA[1]) - Number(mB[1])) <= 0.2 && a.replace(mA[0], mB[0]) === b) return b
    return a
  }
  g.events.forEach((e, i) => {
    const x = w.events[i]
    if (!x || e.type !== x.type) return
    for (const k of ['inputTokens', 'tokens'] as const) {
      if (typeof e[k] === 'number' && typeof x[k] === 'number' && Math.abs((e[k] as number) - (x[k] as number)) <= 32) e[k] = x[k]
    }
    if (typeof e.output === 'string' && typeof x.output === 'string') e.output = alignTokText(e.output, x.output)
  })
  g.messages.forEach((m, i) => {
    const xm = w.messages[i]
    if (!xm || !Array.isArray(m.content) || !Array.isArray(xm.content)) return
    m.content.forEach((p: any, j: number) => {
      const xp = (xm.content as any[])[j]
      if (typeof p?.output?.value === 'string' && typeof xp?.output?.value === 'string') {
        p.output.value = alignTokText(p.output.value, xp.output.value)
      }
    })
  })
}

const pidTokenSlack = envTokenSlack

describe('step tools (BL-340d golden transcripts)', () => {
  it('parallel reads, a write between them, TodoWrite and a final answer', async () => {
    const { got, want } = await play('reads-write-todo', [
      { text: 'reading', toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }, { name: 'Read', input: { file_path: 'b.txt' } }, { name: 'Glob', input: { pattern: '*.txt' } }, { name: 'Write', input: { file_path: 'c.txt', content: 'gamma\n' } }, { name: 'Read', input: { file_path: 'c.txt' } }] },
      { toolCalls: [{ name: 'TodoWrite', input: { todos: [{ content: 'check files', status: 'in_progress' }, { content: 'report', status: 'pending' }] } }] },
      { text: 'done' },
    ], ['look at the files'])
    expect(got).toEqual(want)
  })

  it('the loop guard warns, then stops the turn', async () => {
    const same = { name: 'Read', input: { file_path: 'a.txt' } }
    const { got, want } = await play('loop-guard', [
      { toolCalls: [same] }, { toolCalls: [same] }, { toolCalls: [same, { name: 'Glob', input: { pattern: '*.md' } }] }, { toolCalls: [same] }, { toolCalls: [same] }, { text: 'never reached' },
    ], ['loop'], { loopGuard: { warnAt: 3, stopAt: 4 } })
    expect(got).toEqual(want)
  })

  it('an ended background job rides on the last result; an unknown tool and a bad input stay paired', async () => {
    const { got, want } = await play('bg-job-errors', [
      { toolCalls: [{ name: 'Bash', input: { command: 'sleep 0.7; echo started', run_in_background: true } }] },
      { toolCalls: [{ name: 'NoSuchTool', input: {} }, { name: 'Read', input: { nope: 1 } }, { name: 'Bash', input: { command: 'sleep 2; echo waited' } }] },
      { text: 'finished' },
    ], ['background'])
    pidTokenSlack(got, want)
    expect(got).toEqual(want)
  })

  it('a Task call and a rejected delegation plan', async () => {
    const { got, want } = await play('task-plan', {
      turns: [[
        { toolCalls: [{ name: 'Task', input: { description: 'look', prompt: 'look at a.txt', subagent_type: 'explore' } }] },
        { toolCalls: [{ name: 'Task', input: { description: 'x', prompt: 'x', subagent_type: 'explore', id: 'a', depends_on: ['missing'] } }, { name: 'Task', input: { description: 'y', prompt: 'y', subagent_type: 'explore', id: 'b' } }] },
        { text: 'plan done' },
      ]],
      subagents: [{ match: 'look at a.txt', steps: [{ toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] }, { text: 'child report' }] }],
    }, ['delegate'], { mode: 'auto' })
    expect(got).toEqual(want)
  })
})
