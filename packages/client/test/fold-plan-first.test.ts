import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore } from '@ode/core'
import { createApp } from '@ode/server'
import { AgentClient, historyToItems } from '../src'

const todos = [{ content: 'Read quotes', status: 'in_progress' }, { content: 'Check dates', status: 'pending' }]
const call = (rows: unknown) => ({ role: 'assistant', content: [{ type: 'tool-call', toolName: 'TodoWrite', toolCallId: 'c', input: { todos: rows } }] })
const result = (value: string, name = 'TodoWrite', type = 'text') =>
  ({ role: 'tool', content: [{ type: 'tool-result', toolName: name, toolCallId: 'c', output: { type, value } }] })
const homes: string[] = []
afterEach(() => { for (const dir of homes.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

describe('plan request and replay', () => {
  it('does not drop a valid list when later attempts fail, have a mismatched result or crash', () => {
    const ok = [call(todos), result('saved')]
    for (const tail of [[call([])], [call([]), result('Error: denied')], [call([]), result('denied', 'TodoWrite', 'error-text')],
      [call([null]), result('ok')], [call([]), result('ok', 'Read')], [call([]), { role: 'user', content: 'next' }, result('ok')]]) {
      expect(historyToItems([...ok, ...tail]).todos).toEqual(todos)
    }
    expect(historyToItems([...ok, call([]), result('saved')]).todos).toEqual([])
    expect(historyToItems([call(todos)]).items[0]).toMatchObject({ status: 'error' })
  })

  it('refuses to silently downgrade to an ordinary turn on older servers', async () => {
    const fetcher = vi.fn(async () => Response.json({}))
    const c = new AgentClient('http://127.0.0.1', 'test', fetcher)
    await expect(c.send('id', 'go', undefined, undefined, { planFirst: true })).rejects.toMatchObject({ status: 409 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('passes a one-time choice to the running server only for a compatible turn', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fold-plan-api-')))
    homes.push(home)
    const server = createApp({
      home, store: new MemorySessionStore(), token: 'local', skillDirs: [], usageLog: false,
      env: { ODE_MOCK_SCRIPT: 'inline' }, rulesWatchMs: 0,
      modelOptions: { mockScript: { turns: [[{ toolCalls: [{ name: 'TodoWrite', input: { todos } }] }, { text: 'open' }], [{ text: 'ok' }]] } },
    })
    try {
      const c = new AgentClient('http://127.0.0.1', 'local', async (url, init) => server.app.request(String(url), init))
      const id = (await c.createSession({ cwd: home, provider: 'mock' })).meta.id
      const wait = () => vi.waitFor(() => expect(server.live.get(id)?.busy).toBe(false), { interval: 10, timeout: 3000 })
      for (const how of ['steer', 'queue'] as const) await expect(c.send(id, 'go', how, undefined, { planFirst: true })).rejects.toMatchObject({ status: 400 })
      await expect(c.send(id, 'go', undefined, undefined, { team: 'brief', planFirst: true })).rejects.toMatchObject({ status: 400 })
      await c.updateSession(id, { mode: 'plan' })
      await expect(c.send(id, 'go', undefined, undefined, { planFirst: true })).rejects.toMatchObject({ status: 409 })
      expect((await c.getSession(id)).messages).toHaveLength(0)
      await c.updateSession(id, { mode: 'default' })
      await c.send(id, 'go', undefined, undefined, { planFirst: true, remember: false })
      await wait()
      expect(historyToItems((await c.getSession(id)).messages).todos).toEqual(todos)
      await c.send(id, 'hi')
      await wait()
      expect(server.live.get(id)?.buffer.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    } finally { await server.close() }
  })
})
