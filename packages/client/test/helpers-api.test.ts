import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentClient, applyEvent, emptyState, type ChatState } from '../src'
import type { MockScript } from '@ode/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'

let dir: string
let home: string
const servers: RunningServer[] = []

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-srv-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-srv-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const bg = (description: string, prompt: string) => ({ name: 'Task', input: { description, prompt, subagent_type: 'build', run_in_background: true } })

const script: MockScript = {
  turns: [
    [{ text: 'Starting helpers.', toolCalls: [bg('Write notes', 'write notes'), bg('Write junk', 'write junk')] }, { text: 'Helpers are running; I am free.' }],
    [{ text: 'Got the report.' }],
  ],
  subagents: [
    { match: 'write notes', steps: [{ toolCalls: [{ name: 'Write', input: { file_path: 'notes.md', content: 'hi\n' } }] }, { text: 'wrote notes.md' }] },
    { match: 'write junk', steps: [{ toolCalls: [{ name: 'Write', input: { file_path: 'junk.md', content: 'x\n' } }] }, { text: 'wrote junk' }] },
  ],
}

async function waitFor<T>(f: () => Promise<T | undefined> | T | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('BL-115c background helpers over the server', () => {
  it('BL-127: a client that connects while the chat is idle still gets the helpers’ open approvals', async () => {
    const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    const first: WireEvent[] = []
    const sub = c.subscribe(id, (e) => void first.push(e))
    sub.done.catch(() => {})
    await waitFor(() => first.some((e) => e.type === 'hello'))
    await c.send(id, 'go')
    await waitFor(() => first.some((e) => e.type === 'done' && !(e as any).agent))
    const asks = await waitFor(() => {
      const a = first.filter((e): e is Extract<WireEvent, { type: 'permission.request' }> => e.type === 'permission.request')
      return a.length === 2 ? a : undefined
    })
    const late = async () => {
      const got: WireEvent[] = []
      const sub2 = c.subscribe(id, (e) => void got.push(e))
      sub2.done.catch(() => {})
      await waitFor(() => got.some((e) => e.type === 'hello'))
      await new Promise((r) => setTimeout(r, 150))
      sub2.close()
      return got
    }
    const a = await late()
    expect(a.find((e) => e.type === 'hello')).toMatchObject({ busy: false })
    expect(a.filter((e) => e.type === 'permission.request').map((e: any) => e.agent?.helper).sort()).toEqual(['h-1', 'h-2'])
    // nothing else from the finished turn comes back
    expect(a.some((e) => e.type === 'turn.start' || e.type === 'done')).toBe(false)
    const h1 = asks.find((x) => x.agent?.helper === 'h-1')!
    await c.answer(id, h1.requestId, { decision: 'deny' })
    await waitFor(() => first.some((e) => e.type === 'permission.result' && (e as any).requestId === h1.requestId))
    const b = await late()
    expect(b.filter((e) => e.type === 'permission.request').map((e: any) => e.agent?.helper)).toEqual(['h-2'])
    sub.close()
  })

  it('helpers outlive the turn: approvals while idle, stop/steer routes, live list, report at the next turn', async () => {
    const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    let state: ChatState = emptyState()
    const events: WireEvent[] = []
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      state = applyEvent(state, e)
    })
    sub.done.catch(() => {})
    await waitFor(() => events.some((e) => e.type === 'hello'))
    await c.send(id, 'go')
    // the main turn ends while both helpers wait for approval
    await waitFor(() => events.some((e) => e.type === 'done' && !(e as any).agent))
    const asks = await waitFor(() => {
      const a = events.filter((e): e is Extract<WireEvent, { type: 'permission.request' }> => e.type === 'permission.request')
      return a.length === 2 ? a : undefined
    })
    expect(asks.map((a) => a.agent?.helper).sort()).toEqual(['h-1', 'h-2'])
    const detail = await c.getSession(id)
    expect(detail.busy).toBe(false)
    expect(detail.helpers?.map((h) => [h.id, h.role, h.status, h.activity])).toEqual([
      ['h-1', 'build', 'running', 'waiting for approval'],
      ['h-2', 'build', 'running', 'waiting for approval'],
    ])
    expect(state.helpers.map((h) => h.id)).toEqual(['h-1', 'h-2'])
    // BL-115c slice 2: the main turn's end doesn't settle helper cards — they stay live with their approvals
    const cards = () => state.items.filter((it): it is Extract<typeof it, { kind: 'tool' }> => it.kind === 'tool' && it.name === 'Task')
    await waitFor(() => cards().filter((t) => t.agent?.items.some((c) => c.status === 'awaiting')).length === 2)
    expect(cards().map((t) => t.agent?.status)).toEqual(['running', 'running'])

    // steer + stop routes
    const steered = await c.steerHelper(id, 'h-1', 'also add a title')
    expect(steered.steers).toBe(1)
    await expect(c.steerHelper(id, 'h-9', 'x')).rejects.toThrow(/no such helper/)
    await expect(c.steerHelper(id, 'h-1', ' ')).rejects.toThrow(/text is required/)
    const stopped = await c.stopHelper(id, 'h-2')
    expect(stopped.status).toBe('stopped')
    await expect(c.steerHelper(id, 'h-2', 'x')).rejects.toThrow(/already ended/)
    // helpers.updated settles the stopped helper's card (its pending approval goes too)
    const h2 = () => cards().find((t) => t.id === stopped.toolCallId)!
    await waitFor(() => h2().agent?.status === 'interrupted')
    expect(h2().agent!.items.some((c) => c.status === 'awaiting')).toBe(false)

    // approving h-1 while idle lets it finish
    await c.answer(id, asks.find((a) => a.agent?.helper === 'h-1')!.requestId, { decision: 'approve' })
    await waitFor(async () => (await c.helpers(id)).find((h) => h.id === 'h-1' && h.status === 'done'))
    expect(fs.readFileSync(path.join(dir, 'notes.md'), 'utf8')).toBe('hi\n')
    expect(fs.existsSync(path.join(dir, 'junk.md'))).toBe(false)
    await waitFor(() => state.helpers.find((h) => h.id === 'h-1' && h.status === 'done'))
    expect(state.helpers.find((h) => h.id === 'h-1')!.report).toBe('wrote notes.md')
    // BL-137: ended helpers whose reports the agent hasn't had yet say so
    expect((await c.helpers(id)).map((h) => [h.id, h.unread])).toEqual([
      ['h-1', true],
      ['h-2', true],
    ])
    expect(state.helpers.find((h) => h.id === 'h-1')!.unread).toBe(true)
    await waitFor(() => cards().find((t) => t.agent?.status === 'done'))

    // the next turn carries both endings as hidden context
    events.length = 0
    await c.send(id, 'next')
    await waitFor(() => events.some((e) => e.type === 'done' && !(e as any).agent))
    const msgs = JSON.stringify((await c.getSession(id)).messages)
    expect(msgs).toContain('[background helper h-1 (build: Write notes) done')
    expect(msgs).toContain('wrote notes.md')
    expect(msgs).toContain('[background helper h-2 (build: Write junk) stopped')
    // BL-137: once given to the agent, the list (and the live state, via helpers.updated) drops `unread`
    expect((await c.helpers(id)).map((h) => h.unread)).toEqual([undefined, undefined])
    await waitFor(() => state.helpers.every((h) => !h.unread))
    sub.close()
  })
})
