import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { readUsage, usageLogPath } from '@ode/core'
import { AgentClient } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

async function boot(env: Record<string, string>, modelOptions?: Record<string, unknown>) {
  const s = await startServer({ home, env, modelOptions: modelOptions as any, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
async function turn(c: AgentClient, id: string, text: string) {
  const ev: WireEvent[] = []
  const done = new Promise<void>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      ev.push(e)
      if (e.type === 'done') {
        sub.close()
        resolve()
      }
    })
  })
  await c.send(id, text)
  await done
  return ev
}
const sse = (chunks: object[]) => chunks.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n'

describe('spend safety', () => {
  it('a mock script wins the default provider even when a paid key is set, and mock turns are not ledgered', async () => {
    const c = await boot({ DEEPSEEK_API_KEY: 'test-not-real', ODE_MOCK_SCRIPT: 'inline' }, { mockScript: [{ text: 'hi' }] })
    expect((await c.config()).defaultProvider).toBe('mock')
    const d = await c.createSession({ cwd: dir }) // no provider: must not pick DeepSeek
    expect(d.meta.model).toMatch(/^mock\//)
    await turn(c, d.meta.id, 'hello')
    expect(readUsage(usageLogPath(home))).toEqual([])
  })

  it('without a mock script the paid provider stays the default', async () => {
    const c = await boot({ DEEPSEEK_API_KEY: 'test-not-real' })
    expect((await c.config()).defaultProvider).toBe('deepseek')
  })

  it('records every paid model step in the usage ledger without the key', async () => {
    let calls = 0
    const fakeFetch = (async () => {
      calls++
      const usage = { prompt_tokens: 1200, completion_tokens: 30, prompt_cache_hit_tokens: 1000, prompt_cache_miss_tokens: 200 }
      return new Response(
        sse([
          { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'deepseek-flash', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }] },
          { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'deepseek-flash', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage },
        ]),
        { status: 200 },
      )
    }) as typeof fetch
    const c = await boot({ DEEPSEEK_API_KEY: 'sk-ledger-secret-42' }, { fetch: fakeFetch })
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    await turn(c, id, 'one')
    await turn(c, id, 'two')
    expect(calls).toBe(2)
    const file = usageLogPath(home)
    const recs = readUsage(file)
    expect(recs).toHaveLength(2)
    expect(recs[0]).toMatchObject({ source: 'server', provider: 'deepseek', model: 'deepseek-flash', cwd: dir, sessionId: id, inputTokens: 1200, cacheReadTokens: 1000, outputTokens: 30 })
    expect(recs[0].costUSD).toBeGreaterThan(0)
    expect(recs[0].pid).toBe(process.pid)
    expect(fs.readFileSync(file, 'utf8')).not.toContain('sk-ledger-secret-42')
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  })
})
