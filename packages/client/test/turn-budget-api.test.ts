import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, applyEvent, emptyState } from '../src'

// INV-6c: per-turn budget — a turn that passes it pauses and asks continue / stop (no network: DeepSeek over a fake fetch)
let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  vi.stubEnv('ODE_SPEND_LEDGER', '')
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-limit-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-limit-home-'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const s of servers.splice(0)) await s.close()
})

const sse = (chunks: object[]) => chunks.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n'
const chunk = (o: object) => ({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'deepseek-flash', ...o })
/** fake DeepSeek: the first call of a turn reads a.txt (with `bigFirst`, a ~¥0.02 call), the next one answers */
function fakeDeepSeek(o: { bigFirst?: boolean } = {}) {
  const calls: number[] = []
  const f = (async (_url: unknown, init?: { body?: string; signal?: AbortSignal }) => {
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError') // like fetch: no request once stopped
    const body = JSON.parse(String(init?.body ?? '{}'))
    calls.push(body.messages?.length ?? 0)
    const sawTool = (body.messages ?? []).some((m: { role: string }) => m.role === 'tool')
    if (!sawTool && o.bigFirst)
      return new Response(
        sse([
          chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: 'a.txt' }) } }] }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 20_000, completion_tokens: 10, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 20_000 } }),
        ]),
        { status: 200 },
      )
    return new Response(
      sse([
        chunk({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }] }),
        chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 5, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 } }),
      ]),
      { status: 200 },
    )
  }) as typeof fetch
  return { fetch: f, calls }
}
async function boot(fetch: typeof globalThis.fetch) {
  const s = await startServer({ home, env: { DEEPSEEK_API_KEY: 'sk-not-real' }, modelOptions: { fetch } as any, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, type: string) {
  return new Promise<WireEvent[]>((resolve) => {
    const ev: WireEvent[] = []
    const sub = c.subscribe(id, (e) => {
      ev.push(e)
      if (e.type === type) {
        sub.close()
        resolve(ev)
      }
    })
  })
}
async function turn(c: AgentClient, id: string, text: string) {
  const d = until(c, id, 'done')
  await c.send(id, text)
  return d
}

type Budget = Extract<WireEvent, { type: 'turn.budget' }>
/** start a turn and resolve when it pauses at its budget (events so far) */
async function untilPaused(c: AgentClient, id: string, text: string) {
  const all: WireEvent[] = []
  const done = new Promise<WireEvent[]>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      all.push(e)
      if (e.type === 'done') {
        sub.close()
        resolve(all)
      }
    })
  })
  const paused = new Promise<void>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      if (e.type === 'turn.budget' && e.action === 'paused') {
        sub.close()
        resolve()
      }
    })
  })
  await c.send(id, text)
  await paused
  return { all, done }
}

describe('INV-6c per-turn budget', () => {
  it('saves turnCny with the daily limit (0 / null = none) and refuses a bad value', async () => {
    const c = await boot(fakeDeepSeek().fetch)
    let r = await c.setSpendLimit({ turnCny: 0.8 })
    expect(r.settings).toEqual({ turnCny: 0.8 })
    expect(JSON.parse(fs.readFileSync(r.settingsFile, 'utf8')).spendLimit).toEqual({ turnCny: 0.8 })
    await expect(c.setSpendLimit({ turnCny: -1 })).rejects.toMatchObject({ status: 400 })
    r = await c.setSpendLimit({ turnCny: 0 })
    expect(r.settings).toEqual({})
  })

  it('pauses before the next model call once the budget is passed; no model call starts until the user answers; continue finishes the turn', async () => {
    const fake = fakeDeepSeek({ bigFirst: true })
    const c = await boot(fake.fetch)
    await c.setSpendLimit({ dailyCny: 0, turnCny: 0.01 })
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    const { all, done } = await untilPaused(c, id, 'read a.txt')
    await new Promise((r) => setTimeout(r, 150))
    expect(fake.calls).toHaveLength(1)
    expect(all.filter((e) => e.type === 'step.start')).toHaveLength(1) // step 2's start is held back with the call
    const p = all.find((e) => e.type === 'turn.budget') as Budget
    expect(p).toMatchObject({ action: 'paused', budgetCny: 0.01, limitCny: 0.01, continued: 0 })
    expect(p.spentCny).toBeGreaterThan(0.01)
    expect((await c.getSession(id)).busy).toBe(true)
    await c.answerTurnBudget(id, 'continue')
    const ev = await done
    expect(ev.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    expect(fake.calls).toHaveLength(2)
    expect(ev.filter((e) => e.type === 'turn.budget').map((e) => (e as Budget).action)).toEqual(['paused', 'continued'])
    // the transcript keeps one card, answered
    let st = emptyState()
    for (const e of ev) st = applyEvent(st, e)
    expect(st.items.filter((i) => i.kind === 'turn-budget')).toMatchObject([{ action: 'continued', continued: 1, budgetCny: 0.01 }])
    // nothing is waiting any more
    await expect(c.answerTurnBudget(id, 'stop')).rejects.toMatchObject({ status: 409 })
  })

  it('stop ends the turn like a hard stop: the next model call never starts', async () => {
    const fake = fakeDeepSeek({ bigFirst: true })
    const c = await boot(fake.fetch)
    await c.setSpendLimit({ dailyCny: 0, turnCny: 0.01 })
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    const { done } = await untilPaused(c, id, 'read a.txt')
    await c.answerTurnBudget(id, 'stop')
    const ev = await done
    expect(ev.at(-1)).toMatchObject({ type: 'done', reason: 'blocked' })
    expect(fake.calls).toHaveLength(1)
    let st = emptyState()
    for (const e of ev) st = applyEvent(st, e)
    expect(st.items.filter((i) => i.kind === 'turn-budget')).toMatchObject([{ action: 'stopped' }])
    expect(st.busy).toBe(false)
  })

  it('Stop while paused is an ordinary stop and the card says the turn ended', async () => {
    const fake = fakeDeepSeek({ bigFirst: true })
    const c = await boot(fake.fetch)
    await c.setSpendLimit({ dailyCny: 0, turnCny: 0.01 })
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    const { done } = await untilPaused(c, id, 'read a.txt')
    await c.abort(id)
    const ev = await done
    expect(ev.at(-1)).toMatchObject({ type: 'done', reason: 'aborted' })
    expect(fake.calls).toHaveLength(1)
    let st = emptyState()
    for (const e of ev) st = applyEvent(st, e)
    expect(st.items.filter((i) => i.kind === 'turn-budget')).toMatchObject([{ action: 'ended' }])
  })

  it('under the budget nothing pauses; without a budget nothing pauses', async () => {
    const fake = fakeDeepSeek({ bigFirst: true })
    const c = await boot(fake.fetch)
    await c.setSpendLimit({ dailyCny: 0, turnCny: 50 })
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    let ev = await turn(c, id, 'read a.txt')
    expect(ev.some((e) => e.type === 'turn.budget')).toBe(false)
    expect(ev.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    await c.setSpendLimit({ turnCny: null })
    ev = await turn(c, id, 'read a.txt again')
    expect(ev.some((e) => e.type === 'turn.budget')).toBe(false)
    expect(fake.calls).toHaveLength(3) // the second turn answers at once (a.txt already read)
  })
})
