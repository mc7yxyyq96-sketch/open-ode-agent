import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { usageLogPath, type MockStep } from '@ode/core'
import { AgentClient, ApiError } from '../src'

// BL-114: side chat — a question about the chat that is not added to it (mock provider; DeepSeek over a fake fetch)
let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  vi.stubEnv('ODE_SPEND_LEDGER', '')
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'side-chat-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'side-chat-home-'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const s of servers.splice(0)) await s.close()
})

async function boot(o: { mockScript?: unknown; fetch?: typeof fetch; env?: Record<string, string>; delay?: number } = {}) {
  const s = await startServer({
    home,
    sessionsDir: path.join(home, 'sessions'),
    skillDirs: [],
    env: o.env ?? { ODE_MOCK_SCRIPT: 'inline' },
    modelOptions: { mockScript: (o.mockScript ?? []) as any, ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.delay ? { mockChunkDelayMs: o.delay } : {}) } as any,
    heartbeatMs: 50,
  })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, pred: (e: WireEvent) => boolean) {
  return new Promise<WireEvent[]>((resolve) => {
    const ev: WireEvent[] = []
    const sub = c.subscribe(id, (e) => {
      ev.push(e)
      if (pred(e)) {
        sub.close()
        resolve(ev)
      }
    })
  })
}

const questions = [{ question: 'Which format?', options: [{ label: 'CSV' }, { label: 'JSON' }] }]
// the question holds the turn open, so the side chat runs while the agent is busy
const held: MockStep[] = [{ text: 'Reading first.', toolCalls: [{ name: 'AskUserQuestion', input: { questions } }] }, { text: 'Done.' }]

describe('BL-114 side chat API', () => {
  it('answers while a turn runs, streams, and leaves the chat untouched', async () => {
    const c = await boot({ mockScript: held })
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const asked = until(c, id, (e) => e.type === 'question.request')
    await c.send(id, 'Export the report')
    await asked
    const before = await c.getSession(id)
    expect(before.busy).toBe(true)
    const deltas: string[] = []
    const r = await c.sideChat(id, { question: 'What is it waiting for?' }, { onDelta: (t) => deltas.push(t) })
    expect(r.text).toContain('Side answer to "What is it waiting for?"')
    expect(r.text).toContain('latest "Export the report"')
    expect(deltas.join('')).toBe(r.text)
    expect(r.model).toContain('mock')
    // a follow-up carries the earlier side turns
    const r2 = await c.sideChat(id, { question: 'And then?', history: [{ role: 'user', text: 'What is it waiting for?' }, { role: 'assistant', text: r.text }] })
    expect(r2.text).toContain('(1 earlier side question)')
    const after = await c.getSession(id)
    expect(after.busy).toBe(true)
    expect(after.messages).toEqual(before.messages)
    expect(JSON.stringify(after.messages)).not.toContain('Side answer')
  })

  it('checks the request', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    await expect(c.sideChat(id, { question: '  ' })).rejects.toMatchObject({ status: 400, code: 'empty' })
    await expect(c.sideChat(id, { question: 'x'.repeat(8001) })).rejects.toMatchObject({ status: 400, code: 'too_long' })
    await expect(c.sideChat(id, { question: 'ok', history: [{ role: 'tool' as any, text: 'x' }] })).rejects.toMatchObject({ status: 400, code: 'bad_history' })
    const err = await c.sideChat('nope', { question: 'hi' }).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(404)
    // an empty chat is fine
    expect((await c.sideChat(id, { question: 'anything yet?' })).text).toContain('0 user messages')
  })

  it('stops when the caller aborts', async () => {
    const c = await boot({ mockScript: { turns: [], sideChat: 'word '.repeat(400) }, delay: 5 })
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const ac = new AbortController()
    let got = ''
    const p = c.sideChat(id, { question: 'long?' }, { signal: ac.signal, onDelta: (t) => {
      got += t
      if (got.length > 20) ac.abort()
    } })
    const r = await p
    expect(r.aborted).toBe(true)
    expect(r.text.length).toBeLessThan(2000)
  })

  it('a paid side answer is ledgered, sends no tools and keeps thinking off', async () => {
    const bodies: any[] = []
    const sse = (chunks: object[]) => chunks.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n'
    const chunk = (o: object) => ({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'deepseek-flash', ...o })
    const fake = (async (_u: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')))
      return new Response(
        sse([
          chunk({ choices: [{ index: 0, delta: { content: 'It read a.txt.' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 8, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 1000 } }),
        ]),
        { status: 200 },
      )
    }) as typeof fetch
    const c = await boot({ fetch: fake, env: { DEEPSEEK_API_KEY: 'sk-not-real' } })
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    const r = await c.sideChat(id, { question: 'Which file?' })
    expect(r.text).toBe('It read a.txt.')
    expect(r.costUSD).toBeGreaterThan(0)
    expect(r).toMatchObject({ inputTokens: 1000, outputTokens: 8 })
    expect(bodies).toHaveLength(1)
    expect(bodies[0].tools).toBeUndefined()
    expect(bodies[0].messages[0]).toMatchObject({ role: 'system' })
    expect(bodies[0].messages[0].content).toMatch(/^You are answering a side question/)
    const ledger = fs.readFileSync(usageLogPath(home), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(ledger).toHaveLength(1)
    expect(ledger[0]).toMatchObject({ sessionId: id, provider: 'deepseek', inputTokens: 1000, outputTokens: 8 })
    // nothing was added to the chat
    expect((await c.getSession(id)).messages).toHaveLength(0)
  })
})
