import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { USD_TO_CNY, recordUsage, usageLogPath } from '@ode/core'
import { AgentClient, ApiError, applyEvent, emptyState } from '../src'

// BL-111: daily spend limit — warn only by default, opt-in hard stop (no network: DeepSeek over a fake fetch)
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
/** fake DeepSeek: the first call of a turn reads a.txt (with `bigFirst`, a ~¥2 call), the next one answers */
function fakeDeepSeek(o: { bigFirst?: boolean } = {}) {
  const calls: number[] = []
  const f = (async (_url: unknown, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    calls.push(body.messages?.length ?? 0)
    const sawTool = (body.messages ?? []).some((m: { role: string }) => m.role === 'tool')
    if (!sawTool && o.bigFirst)
      return new Response(
        sse([
          chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: 'a.txt' }) } }] }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 2_000_000, completion_tokens: 10, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 2_000_000 } }),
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
/** today's earlier spend (another session / the CLI) */
const seed = (costCny: number) =>
  recordUsage(usageLogPath(home), { at: new Date().toISOString(), source: 'cli', pid: 4242, provider: 'deepseek', model: 'deepseek-flash', cwd: dir, inputTokens: 1, outputTokens: 1, costUSD: costCny / USD_TO_CNY }, '')

describe('BL-111 daily spend limit API', () => {
  it('reports the default limit and saves only dailyCny / hardStop in the user settings file', async () => {
    const c = await boot(fakeDeepSeek().fetch)
    let r = await c.spendLimit()
    expect(r.status).toMatchObject({ capCny: 0.5, hardStop: false, level: 'ok', blocked: false, source: 'default', spentCny: 0 })
    expect(r.settings).toEqual({})
    expect(r.settingsFile).toBe(path.join(home, '.ode', 'settings.json'))
    seed(0.3)
    r = await c.setSpendLimit({ dailyCny: 0.25, hardStop: true })
    expect(r.settings).toEqual({ dailyCny: 0.25, hardStop: true })
    expect(r.status).toMatchObject({ capCny: 0.25, level: 'over', blocked: true })
    expect(JSON.parse(fs.readFileSync(r.settingsFile, 'utf8')).spendLimit).toEqual({ dailyCny: 0.25, hardStop: true })
    await expect(c.setSpendLimit({ dailyCny: -1 })).rejects.toMatchObject({ status: 400 })
    await expect(c.setSpendLimit({ provider: 'x' } as any)).rejects.toThrow(/only dailyCny, hardStop and turnCny/)
    r = await c.setSpendLimit({ dailyCny: null, hardStop: false })
    expect(r.settings).toEqual({})
    expect(r.status).toMatchObject({ capCny: 0.5, level: 'ok', blocked: false })
  })

  it('warn only (default): notes at 80% and over the limit, but requests still go through', async () => {
    const fake = fakeDeepSeek()
    const c = await boot(fake.fetch)
    seed(0.45)
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    const ev = await turn(c, id, 'one')
    const notes = ev.filter((e) => e.type === 'spend.limit') as Extract<WireEvent, { type: 'spend.limit' }>[]
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ action: 'warned', status: { level: 'near', hardStop: false, blocked: false } })
    expect(ev.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    // the same level isn't repeated; crossing the limit warns once more, still no refusal
    expect((await turn(c, id, 'two')).some((e) => e.type === 'spend.limit')).toBe(false)
    seed(0.1)
    const ev3 = await turn(c, id, 'three')
    expect(ev3.filter((e) => e.type === 'spend.limit')).toMatchObject([{ action: 'warned', status: { level: 'over' } }])
    expect(ev3.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    expect(fake.calls).toHaveLength(3)
    // the transcript shows it as a spend note
    let st = emptyState()
    for (const e of ev3) st = applyEvent(st, e)
    expect(st.items.filter((i) => i.kind === 'spend')).toMatchObject([{ action: 'warned', status: { level: 'over' } }])
  })

  it('hard stop: refuses new paid requests once the limit is reached, without calling the model', async () => {
    const fake = fakeDeepSeek()
    const c = await boot(fake.fetch)
    seed(0.6)
    await c.setSpendLimit({ hardStop: true })
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    const err = await c.send(id, 'hi').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 402, code: 'spend_limit' })
    expect(err.message).toMatch(/^Daily spend limit reached: ¥0\.600 of your ¥0\.50 daily limit .*Hard stop is on/)
    await expect(c.compact(id)).rejects.toMatchObject({ status: 402 })
    // BL-114: a side question is paid work too
    await expect(c.sideChat(id, { question: 'what now?' })).rejects.toMatchObject({ status: 402, code: 'spend_limit' })
    expect(fake.calls).toHaveLength(0)
    // raising the limit lets it through again
    await c.setSpendLimit({ dailyCny: 5 })
    expect((await turn(c, id, 'hi')).at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    expect(fake.calls).toHaveLength(1)
  })

  it('hard stop ends a running turn after the call that crosses the limit', async () => {
    const fake = fakeDeepSeek({ bigFirst: true })
    const c = await boot(fake.fetch)
    await c.setSpendLimit({ dailyCny: 1, hardStop: true })
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek', mode: 'acceptEdits' })).meta.id
    const ev = await turn(c, id, 'read a.txt')
    expect(fake.calls).toHaveLength(1) // the follow-up call never went out
    const note = ev.find((e) => e.type === 'spend.limit') as Extract<WireEvent, { type: 'spend.limit' }>
    expect(note).toMatchObject({ action: 'stopped', status: { level: 'over', hardStop: true, blocked: true } })
    expect(note.status.spentCny).toBeGreaterThan(1)
    expect(ev.at(-1)).toMatchObject({ type: 'done', reason: 'blocked' })
    expect(ev.some((e) => e.type === 'done' && e.reason === 'aborted')).toBe(false)
    await expect(c.send(id, 'again')).rejects.toMatchObject({ status: 402, code: 'spend_limit' })
    // warn only (hard stop off) never stops
    await c.setSpendLimit({ hardStop: false })
    expect((await turn(c, id, 'again')).at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  })

  it('mock sessions are free and never limited', async () => {
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [{ text: 'hi' }] } as any, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    seed(9)
    await c.setSpendLimit({ hardStop: true })
    const id = (await c.createSession({ cwd: dir })).meta.id
    const ev = await turn(c, id, 'hello')
    expect(ev.some((e) => e.type === 'spend.limit')).toBe(false)
    expect(ev.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  })
})
