import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { readUsage, recordUsage, usageLogPath } from '@ode/core'
import { AgentClient } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-dash-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-dash-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const sse = (chunks: object[]) => chunks.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n'

describe('GET /api/usage', () => {
  it('aggregates ledgered calls per session with titles, times each step, and filters by folder', async () => {
    const fakeFetch = (async () => {
      await new Promise((r) => setTimeout(r, 80))
      const usage = { prompt_tokens: 2000, completion_tokens: 40, prompt_cache_hit_tokens: 1500, prompt_cache_miss_tokens: 500 }
      return new Response(
        sse([
          { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'deepseek-flash', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }] },
          { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'deepseek-flash', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage },
        ]),
        { status: 200 },
      )
    }) as typeof fetch
    const s = await startServer({ home, env: { DEEPSEEK_API_KEY: 'test-not-real' }, modelOptions: { fetch: fakeFetch } as any, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    const done = new Promise<void>((resolve) => {
      const sub = c.subscribe(id, (e: WireEvent) => e.type === 'done' && (sub.close(), resolve()))
    })
    await c.send(id, 'explain the build')
    await done
    const [r] = readUsage(usageLogPath(home))
    expect(r.durationMs).toBeGreaterThanOrEqual(50)
    // a call from another folder, and one from a session that was since deleted
    recordUsage(usageLogPath(home), { ...r, cwd: '/elsewhere', sessionId: 'gone', costUSD: 1 })

    const all = await c.usage({ days: 7, tz: 0 })
    expect(all.file).toBe(usageLogPath(home))
    expect(all.days).toHaveLength(7)
    expect(all.total.calls).toBe(2)
    expect(all.sessions.map((x) => [x.sessionId, x.exists, x.title])).toEqual([
      ['gone', false, undefined],
      [id, true, 'explain the build'],
    ])
    expect(all.folders.map((f) => f.cwd)).toEqual(['/elsewhere', dir])

    const mine = await c.usage({ days: 7, cwd: dir })
    expect(mine.cwd).toBe(dir)
    expect(mine.total).toMatchObject({ calls: 1, inputTokens: 2000, cacheReadTokens: 1500, outputTokens: 40 })
    expect(mine.total.cacheHit).toBeCloseTo(0.75)
    expect(mine.total.tokensPerSec).toBeGreaterThan(0)
    expect(mine.today.calls).toBe(1)
    expect(JSON.stringify(mine)).not.toContain('test-not-real')
  })

  it('works with an empty ledger and rejects bad parameters', async () => {
    const s = await startServer({ home, env: {}, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const d = await c.usage({ days: 30 })
    expect(d.total.calls).toBe(0)
    expect(d.days).toHaveLength(30)
    expect(d.sessions).toEqual([])
    await expect(c.usage({ days: 999 })).rejects.toThrow(/days/)
    await expect(c.usage({ cwd: 'relative/dir' })).rejects.toThrow(/absolute/)
  })
})
