// BL-306: independent read-only calls in one step run at once, with the same event order as before
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { builtinTools, createSession, ScriptedMockModel, type AgentEvent, type AgentTool, type MockStep } from '../src'
import { createParallelReads, inOrder, MAX_PARALLEL_READS } from '../src/engine/parallel-reads'
import { PermissionEngine } from '../src/permission/engine'
import { ToolRegistry } from '../src/tools'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-par-'))
  for (const n of ['a', 'b', 'c']) fs.writeFileSync(path.join(dir, `${n}.txt`), `file ${n}\nneedle ${n}\n`)
})
afterEach(() => {
  delete process.env.ODE_PARALLEL_READS
})

/** a read tool named like a listed one that waits and counts how many run at the same time */
function slowTool(name: string, ms: number, live: { now: number; max: number }, kind: 'read' | 'edit' = 'read'): AgentTool {
  return {
    name,
    description: 'stub',
    kind,
    inputSchema: z.object({ id: z.string() }),
    subject: () => ({ kind }),
    execute: async (i: any) => {
      live.now++
      live.max = Math.max(live.max, live.now)
      await new Promise((r) => setTimeout(r, ms))
      live.now--
      return { output: `${name}:${i.id}`, isError: false }
    },
  } as any
}

async function events(s: ReturnType<typeof createSession>, ac?: AbortController) {
  const out: AgentEvent[] = []
  for await (const e of s.send('go', { signal: ac?.signal })) out.push(e)
  return out
}
const trace = (es: AgentEvent[]) =>
  es.filter((e) => e.type === 'tool.call' || e.type === 'tool.result').map((e: any) => (e.type === 'tool.call' ? `call ${e.name}` : `result ${e.output.split('\n')[0]}`))

describe('BL-306 parallel read-only tool calls', () => {
  const step = (calls: MockStep['toolCalls']): MockStep[] => [{ text: 'reading', toolCalls: calls }, { text: 'done' }]

  it('runs listed read calls at once and keeps the one-by-one event order', async () => {
    const live = { now: 0, max: 0 }
    const script = step(['1', '2', '3'].map((id) => ({ name: 'WebFetch', input: { id } })))
    const on = await events(createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], tools: [slowTool('WebFetch', 60, live)], agents: false }))
    expect(live.max).toBe(3)
    live.max = 0
    const off = await events(createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], tools: [slowTool('WebFetch', 60, live)], agents: false, parallelReads: false }))
    expect(live.max).toBe(1)
    expect(trace(on)).toEqual(trace(off))
    expect(trace(on)).toEqual(['call WebFetch', 'result WebFetch:1', 'call WebFetch', 'result WebFetch:2', 'call WebFetch', 'result WebFetch:3'])
  })

  it('ODE_PARALLEL_READS=0 turns it off', async () => {
    process.env.ODE_PARALLEL_READS = '0'
    const live = { now: 0, max: 0 }
    await events(createSession({ model: new ScriptedMockModel(step(['1', '2'].map((id) => ({ name: 'WebFetch', input: { id } })))), cwd: dir, skillDirs: [], tools: [slowTool('WebFetch', 20, live)], agents: false }))
    expect(live.max).toBe(1)
  })

  it('an edit between reads splits the group; unlisted read tools stay one by one', async () => {
    const live = { now: 0, max: 0 }
    const tools = [slowTool('WebFetch', 30, live), slowTool('Write', 30, live, 'edit'), slowTool('Recall', 30, live)]
    const script = step([
      { name: 'WebFetch', input: { id: '1' } },
      { name: 'Write', input: { id: 'w' } },
      { name: 'WebFetch', input: { id: '2' } },
      { name: 'Recall', input: { id: 'r' } },
      { name: 'WebFetch', input: { id: '3' } },
    ])
    const es = await events(createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], tools, agents: false, mode: 'acceptEdits' }))
    expect(live.max).toBe(1)
    expect(trace(es).filter((x) => x.startsWith('result'))).toEqual(['result WebFetch:1', 'result Write:w', 'result WebFetch:2', 'result Recall:r', 'result WebFetch:3'])
  })

  it('real Read/Grep/Glob: same results and stored history with and without', async () => {
    const script = step([
      { name: 'Grep', input: { pattern: 'needle', path: '.' } },
      { name: 'Read', input: { file_path: path.join(dir, 'a.txt') } },
      { name: 'Glob', input: { pattern: '*.txt' } },
      { name: 'Read', input: { file_path: path.join(dir, 'b.txt') } },
    ])
    const run = async (parallelReads: boolean) => {
      const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], tools: builtinTools(), agents: false, parallelReads })
      const es = await events(s)
      return { es: es.filter((e) => e.type === 'tool.call' || e.type === 'tool.result').map((e: any) => [e.type, e.name, e.output ?? '', e.isError ?? false]), msgs: JSON.stringify(s.messages().slice(1)).replace(/call_[a-z0-9]+_/g, "call_") }
    }
    const [a, b] = [await run(true), await run(false)]
    expect(a.es).toEqual(b.es)
    expect(a.es.some((x) => x[3])).toBe(false)
    expect(a.msgs).toBe(b.msgs)
  })

  it('stopping mid-group interrupts every call and keeps calls and results paired', async () => {
    const ac = new AbortController()
    const live = { now: 0, max: 0 }
    const t: AgentTool = { ...slowTool('WebFetch', 0, live), execute: (_i: any, ctx: any) => new Promise((res) => ctx.signal.addEventListener('abort', () => res({ output: 'stopped', isError: true }), { once: true })) } as any
    const script = step(['1', '2', '3'].map((id) => ({ name: 'WebFetch', input: { id } })))
    setTimeout(() => ac.abort(), 40)
    const es = await events(createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], tools: [t], agents: false }), ac)
    const calls = es.filter((e) => e.type === 'tool.call').length
    expect(calls).toBe(3)
    expect(es.filter((e) => e.type === 'tool.result').length).toBe(calls)
    expect(es.at(-1)).toMatchObject({ type: 'done', reason: 'aborted' })
  })
})

describe('createParallelReads.end', () => {
  const registry = new ToolRegistry()
  for (const n of ['Read', 'Grep', 'WebFetch']) registry.register({ ...(builtinTools().find((t) => t.name === 'Read') as AgentTool), name: n })
  const ctx = { cwd: os.tmpdir(), readFiles: new Set<string>() }
  const hooks = { has: () => false } as any
  const calls = (n: number, name = 'Read') => Array.from({ length: n }, (_, k) => ({ toolCallId: `c${k}`, toolName: name, input: { file_path: path.join(os.tmpdir(), `f${k}`) } }))
  const make = (over: Partial<Parameters<typeof createParallelReads>[0]> = {}) =>
    createParallelReads({ on: true, registry, permissions: new PermissionEngine({ cwd: os.tmpdir() }), ctx, hooks, runTool: null as any, result: null as any, ...over })

  it('groups up to the cap, stops at an unlisted / invalid call', () => {
    expect(make().end(calls(10), 0)).toBe(MAX_PARALLEL_READS)
    const mixed = [...calls(2), { toolCallId: 'x', toolName: 'Bash', input: { command: 'ls' } }, ...calls(2)]
    expect(make().end(mixed, 0)).toBe(2)
    expect(make().end([...calls(1), { toolCallId: 'bad', toolName: 'Read', input: { nope: 1 } }], 0)).toBe(1)
  })

  it('never groups when off, with PreToolUse hooks, or when a call would ask / be denied', () => {
    expect(make({ on: false }).end(calls(3), 0)).toBe(0)
    expect(make({ hooks: { has: (k: string) => k === 'PreToolUse' } as any }).end(calls(3), 0)).toBe(0)
    const asks = { evaluate: () => ({ decision: 'ask', reason: 'x' }) } as any
    expect(make({ permissions: asks }).end(calls(3), 0)).toBe(0)
    const deny = new PermissionEngine({ cwd: os.tmpdir(), rules: { deny: ['Read'] } })
    expect(make({ permissions: deny }).end(calls(3), 0)).toBe(0)
  })
})

describe('inOrder', () => {
  const finished: string[] = []
  async function* gen(id: string, ms: number, fail = false): AsyncGenerator<string, string> {
    yield `${id}:start`
    await new Promise((r) => setTimeout(r, ms))
    if (fail) throw new Error(`${id} broke`)
    yield `${id}:mid`
    finished.push(id)
    return id
  }
  it('runs all at once but hands events back generator by generator', async () => {
    const seen: string[] = []
    finished.length = 0
    const it = inOrder([gen('a', 50), gen('b', 10), gen('c', 30)], (k) => `before ${k}`, (k, v) => `after ${k} ${v}`)
    let r = await it.next()
    while (!r.done) {
      seen.push(r.value)
      r = await it.next()
    }
    expect(finished).toEqual(['b', 'c', 'a']) // all ran at once: the shortest finished first
    expect(seen).toEqual(['before 0', 'a:start', 'a:mid', 'after 0 a', 'before 1', 'b:start', 'b:mid', 'after 1 b', 'before 2', 'c:start', 'c:mid', 'after 2 c'])
    expect(r.value.map((x) => x.value)).toEqual(['a', 'b', 'c'])
  })
  it('a throw surfaces at its turn, after the earlier ones finished', async () => {
    const seen: string[] = []
    await expect(
      (async () => {
        for await (const e of inOrder([gen('a', 20), gen('b', 1, true), gen('c', 1)], (k) => `before ${k}`, (k) => `after ${k}`)) seen.push(e)
      })(),
    ).rejects.toThrow('b broke')
    expect(seen).toEqual(['before 0', 'a:start', 'a:mid', 'after 0', 'before 1', 'b:start'])
  })
})
