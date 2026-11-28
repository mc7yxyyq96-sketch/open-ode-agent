// BL-301c: a tool that hangs or ignores "stop" must not freeze the turn.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { afterEach, describe, expect, it } from 'vitest'
import { createSession, defineTool, guardedExecute, MemorySessionStore, orphanToolCalls, ScriptedMockModel, type AgentEvent, type AgentTool, type MockStep, type ToolContext } from '../src'

const dirs: string[] = []
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const mk = (name: string, execute: AgentTool['execute'], extra: Partial<AgentTool> = {}) =>
  defineTool({ name, description: name, inputSchema: z.object({}), kind: 'read', subject: () => ({ kind: 'read', tool: name, summary: name }) as never, execute, ...extra })
/** never settles and never looks at the signal */
const hang = (name = 'Hang', extra: Partial<AgentTool> = {}) => mk(name, () => new Promise(() => {}), extra)
const ctxOf = (signal?: AbortSignal) => ({ cwd: '/', readFiles: new Set<string>(), signal })

describe('guardedExecute', () => {
  it('passes a normal result through, and a throw becomes an error result', async () => {
    expect(await guardedExecute(mk('A', async () => ({ output: 'ok' })), {}, ctxOf(new AbortController().signal))).toEqual({ output: 'ok' })
    const r = await guardedExecute(mk('B', async () => { throw new Error('boom') }), {}, ctxOf())
    expect(r).toMatchObject({ isError: true, output: 'Tool B failed: boom' })
  })

  it('gives up on a hung tool after hangMs and tells the tool to stop', async () => {
    let seen: AbortSignal | undefined
    const t = mk('Hang', (_i, ctx) => { seen = ctx.signal; return new Promise(() => {}) })
    const t0 = Date.now()
    const r = await guardedExecute(t, {}, ctxOf(), { hangMs: 60 })
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(r.isError).toBe(true)
    expect(r.output).toMatch(/Tool Hang did not finish within 0s and was stopped|did not finish within/)
    expect(seen?.aborted).toBe(true)
  })

  it('gives up on a tool that ignores the stop after the grace time', async () => {
    const ac = new AbortController()
    const p = guardedExecute(hang(), {}, ctxOf(ac.signal), { abortGraceMs: 50, hangMs: 0 })
    setTimeout(() => ac.abort(), 10)
    const t0 = Date.now()
    const r = await p
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(r).toMatchObject({ isError: true })
    expect(r.output).toMatch(/^Interrupted by the user\./)
  })

  it('a tool that winds down inside the grace time keeps its own result', async () => {
    const ac = new AbortController()
    const t = mk('Polite', (_i, ctx) => new Promise((res) => ctx.signal!.addEventListener('abort', () => setTimeout(() => res({ output: 'stopped cleanly' }), 20))))
    setTimeout(() => ac.abort(), 5)
    expect(await guardedExecute(t, {}, ctxOf(ac.signal), { abortGraceMs: 500 })).toEqual({ output: 'stopped cleanly' })
  })

  it('already-aborted turn: the tool still gets the grace time, then is dropped', async () => {
    const ac = new AbortController()
    ac.abort()
    const r = await guardedExecute(hang(), {}, ctxOf(ac.signal), { abortGraceMs: 30 })
    expect(r.output).toMatch(/^Interrupted by the user\./)
  })

  it('sub-agent, external-agent and MCP tools have no hang limit (only the stop grace)', async () => {
    for (const t of [hang('Task'), hang('ExternalAgent'), hang('mcp__x__y', { source: 'mcp:x' })]) {
      const raced = await Promise.race([guardedExecute(t, {}, ctxOf(), { hangMs: 20 }), new Promise((r) => setTimeout(() => r('still running'), 120))])
      expect(raced, t.name).toBe('still running')
    }
    const ac = new AbortController()
    const p = guardedExecute(hang('mcp__x__y', { source: 'mcp:x' }), {}, ctxOf(ac.signal), { hangMs: 20, abortGraceMs: 30 })
    ac.abort()
    expect((await p).output).toMatch(/^Interrupted by the user\./)
  })

  it('a late result or late rejection of an abandoned tool is swallowed; settings 0 turn it off', async () => {
    let late: (v: unknown) => void = () => {}
    const t = mk('Late', () => new Promise((_, rej) => { late = rej }))
    const r = await guardedExecute(t, {}, ctxOf(), { hangMs: 20 })
    expect(r.isError).toBe(true)
    late(new Error('too late'))
    await new Promise((r) => setTimeout(r, 20)) // no unhandled rejection
    const raced = await Promise.race([guardedExecute(hang(), {}, ctxOf(new AbortController().signal), { hangMs: 0, abortGraceMs: 0 }), new Promise((r) => setTimeout(() => r('off'), 60))])
    expect(raced).toBe('off')
  })

  it('leaves no timers or abort listeners behind after normal runs', async () => {
    const ac = new AbortController()
    const before = (process.getActiveResourcesInfo?.() ?? []).filter((r) => r === 'Timeout').length
    for (let i = 0; i < 200; i++) await guardedExecute(mk('Q', async () => ({ output: 'x' })), {}, ctxOf(ac.signal))
    expect((process.getActiveResourcesInfo?.() ?? []).filter((r) => r === 'Timeout').length - before).toBeLessThanOrEqual(2)
    ac.abort() // nothing pending should fire
  })
})

const drain = async (g: AsyncGenerator<AgentEvent>) => {
  const out: AgentEvent[] = []
  for await (const e of g) out.push(e)
  return out
}
function open(tool: AgentTool, turns: MockStep[][], toolWatchdog?: { hangMs?: number; abortGraceMs?: number }) {
  const store = new MemorySessionStore()
  const s = createSession({ model: new ScriptedMockModel({ turns }), cwd: tmp(), skillDirs: [], store, sessionId: 's', permissionMode: 'bypassPermissions', extraTools: [tool], toolWatchdog } as never)
  return { s, store }
}
const callHang: MockStep[][] = [[{ text: 'calling', toolCalls: [{ name: 'Hang', input: {} }] }, { text: 'recovered' }], [{ text: 'next' }]]

describe('in a turn', () => {
  it('stop works while a tool ignores the signal: the turn ends, the call is paired, the chat goes on', async () => {
    const { s, store } = open(hang(), callHang, { abortGraceMs: 60 })
    const ac = new AbortController()
    const events: AgentEvent[] = []
    const t0 = Date.now()
    for await (const e of s.send('go', { signal: ac.signal })) {
      events.push(e)
      if (e.type === 'tool.call') setTimeout(() => ac.abort(), 10)
    }
    expect(Date.now() - t0).toBeLessThan(3000)
    expect(events[events.length - 1]).toMatchObject({ type: 'done', reason: 'aborted' })
    expect(orphanToolCalls(store.get('s')!.messages)).toEqual([])
    expect(store.get('s')!.meta.run).toBeUndefined()
    const next = await drain(s.send('again'))
    expect(next[next.length - 1]).toMatchObject({ type: 'done' })
  })

  it('a tool that hangs on its own ends with an error result and the model carries on', async () => {
    const { s, store } = open(hang(), callHang, { hangMs: 80 })
    const events = await drain(s.send('go'))
    const res = events.find((e) => e.type === 'tool.result') as { output?: string; isError?: boolean } | undefined
    expect(res?.isError).toBe(true)
    expect(String(res?.output)).toMatch(/did not finish within/)
    expect(events[events.length - 1]).toMatchObject({ type: 'done', reason: 'stop' })
    expect(orphanToolCalls(store.get('s')!.messages)).toEqual([])
  })
})

describe('context view', () => {
  it('a tool writing to ctx (TodoWrite style) changes the real context, and sees its own signal', async () => {
    const ctx = ctxOf(new AbortController().signal) as ToolContext
    let sig: AbortSignal | undefined
    await guardedExecute(mk('W', async (_i, c) => { c.todos = [{ content: 'a', status: 'pending' }]; sig = c.signal; return { output: 'ok' } }), {}, ctx)
    expect(ctx.todos).toHaveLength(1)
    expect(sig).not.toBe(ctx.signal)
  })
})
