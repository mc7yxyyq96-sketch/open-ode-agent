import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, ApiError, applyEvent, emptyState, historyToItems, type ChatItem } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmp-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmp-home-'))
  fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ compaction: { auto: false } }))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

async function boot(script: unknown, extra: Record<string, unknown> = {}) {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any, ...extra }, heartbeatMs: 50 })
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

describe('compaction over the API', () => {
  it('compacts on request, streams the events and keeps the record in the session detail', async () => {
    const c = await boot({
      summary: 'User asked about invoices; answered twice.',
      turns: [[{ text: 'first answer' }], [{ text: 'second answer' }]],
      afterCompaction: [[], [{ text: 'still remember invoices' }]],
    })
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    for (const t of ['about invoices', 'and again']) {
      const d = until(c, id, 'done')
      await c.send(id, t)
      await d
    }
    const got = until(c, id, 'context.compacted')
    await c.compact(id, { instructions: 'focus on invoices' })
    const ev = await got
    expect(ev.map((e) => e.type)).toEqual(expect.arrayContaining(['context.compacting', 'context.compacted']))
    const done = ev.find((e) => e.type === 'context.compacted') as any
    expect(done).toMatchObject({ reason: 'manual', index: 4, messagesCompacted: 4, summary: 'User asked about invoices; answered twice.' })

    const det = await c.getSession(id)
    expect(det.messages).toHaveLength(4) // the transcript itself is never cut
    expect(det.meta.compactions).toHaveLength(1)
    expect(det.context?.window).toBeGreaterThan(0)
    const h = historyToItems(det.messages as any, det.meta.compactions)
    expect(h.items.at(-1)).toMatchObject({ kind: 'compaction', status: 'done', messagesCompacted: 4 })

    // nothing new since the last compaction → refused quietly
    const ev2 = until(c, id, 'context.compact_failed')
    await c.compact(id)
    expect(((await ev2).at(-1) as any).message).toMatch(/Nothing to compact/)

    // the next turn runs on the summary
    const d = until(c, id, 'done')
    await c.send(id, 'what was it about?')
    const after = await d
    expect(after.filter((e) => e.type === 'message.done').map((e: any) => e.text)).toEqual(['still remember invoices'])
  }, 20_000)

  it('refuses to compact while a turn is running', async () => {
    const c = await boot({ turns: [[{ text: 'a fairly long answer that streams slowly word by word so the turn stays busy' }]] }, { mockChunkDelayMs: 40 })
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const d = until(c, id, 'done')
    await c.send(id, 'hi')
    const err = await c.compact(id).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(409)
    await d
  })
})

describe('compaction in the chat reducer', () => {
  it('shows a running divider, then before/after tokens; usage feeds the context ring', () => {
    let s = emptyState()
    s = applyEvent(s, { type: 'context.usage', tokens: 900, window: 1000, threshold: 0.8, seq: 1 } as any)
    expect(s.context).toEqual({ tokens: 900, window: 1000, threshold: 0.8 })
    s = applyEvent(s, { type: 'context.compacting', reason: 'manual', tokens: 900, seq: 2 } as any)
    expect(s.busy).toBe(true)
    expect(s.items.at(-1)).toMatchObject({ kind: 'compaction', status: 'running', beforeTokens: 900 })
    s = applyEvent(s, { type: 'context.compacted', reason: 'manual', beforeTokens: 900, afterTokens: 120, messagesCompacted: 6, summary: 'S', index: 6, seq: 3 } as any)
    expect(s.busy).toBe(false)
    expect(s.items).toHaveLength(1)
    expect(s.items[0]).toMatchObject({ kind: 'compaction', status: 'done', afterTokens: 120, summary: 'S' })

    // an auto compaction happens inside a turn: busy stays as it was
    let t = applyEvent(emptyState(), { type: 'turn.start', seq: 1 } as any)
    const busy = t.busy
    t = applyEvent(t, { type: 'context.compacting', reason: 'auto', tokens: 5, seq: 2 } as any)
    t = applyEvent(t, { type: 'context.compact_failed', reason: 'auto', message: 'boom', seq: 3 } as any)
    expect(t.busy).toBe(busy)
    expect(t.items.at(-1)).toMatchObject({ kind: 'compaction', status: 'failed', error: 'boom' })

    // a long chat the model did not start answering in time (core engine/slow-chat.ts): the divider says so while it runs
    let u = applyEvent(emptyState(), { type: 'context.compacting', reason: 'auto', tokens: 90_000, cause: 'slow', seq: 1 } as any)
    expect(u.items.at(-1)).toMatchObject({ kind: 'compaction', status: 'running', reason: 'auto', cause: 'slow' })
    u = applyEvent(u, { type: 'context.compacted', reason: 'auto', beforeTokens: 90_000, afterTokens: 4_000, messagesCompacted: 40, summary: 'S', index: 40, seq: 2 } as any)
    expect(u.items.at(-1)).toMatchObject({ kind: 'compaction', status: 'done', cause: 'slow', afterTokens: 4_000 })
    expect(t.items.at(-1)).not.toHaveProperty('cause')
  })

  it('places dividers at the compaction index when reopening history', () => {
    const msgs = [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: [{ type: 'text', text: 'b' }] },
      { role: 'user', content: 'c' },
      { role: 'assistant', content: [{ type: 'text', text: 'd' }] },
    ]
    const h = historyToItems(msgs, [{ index: 2, reason: 'auto', beforeTokens: 10, afterTokens: 3, summary: 'S' }])
    expect(h.items.map((i: ChatItem) => i.kind)).toEqual(['user', 'assistant', 'compaction', 'user', 'assistant'])
  })
})
