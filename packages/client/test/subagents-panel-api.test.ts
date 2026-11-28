import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentClient, applyEvent, emptyState, type ChatState, type ToolItem } from '../src'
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

async function boot(mockScript: unknown, extra: Record<string, unknown> = {}) {
  const s = await startServer({
    home,
    sessionsDir: path.join(home, 'sessions'),
    skillDirs: [],
    env: { ODE_MOCK_SCRIPT: 'inline' },
    modelOptions: { mockScript: mockScript as any },
    heartbeatMs: 50,
    ...extra,
  })
  servers.push(s)
  return { s, c: new AgentClient(s.url, s.token) }
}

/** Collect events until `until` returns true; respond to them via `on`. */
function collect(c: AgentClient, id: string, until: (e: WireEvent) => boolean, on?: (e: WireEvent) => void | Promise<void>) {
  const events: WireEvent[] = []
  let sub!: ReturnType<AgentClient['subscribe']>
  const finished = new Promise<WireEvent[]>((resolve, reject) => {
    sub = c.subscribe(id, async (e) => {
      events.push(e)
      try {
        await on?.(e)
      } catch (err) {
        reject(err)
      }
      if (until(e)) {
        sub.close()
        resolve(events)
      }
    })
    sub.done.catch(reject)
  })
  const ready = new Promise<void>((r) => {
    const t = setInterval(() => {
      if (events.some((e) => e.type === 'hello')) {
        clearInterval(t)
        r()
      }
    }, 5)
  })
  return { finished, ready }
}



// BL-027: Agents panel data — per-child list with stored run stats, child transcripts, live attribution.
const script: MockScript = {
  turns: [
    [
      {
        text: 'Splitting up.',
        toolCalls: [
          { name: 'Task', input: { description: 'Find the answer', prompt: 'find answer', subagent_type: 'explore' } },
          { name: 'Task', input: { description: 'Read the app', prompt: 'read app', subagent_type: 'explore' } },
        ],
      },
      { text: 'Done.' },
    ],
  ],
  subagents: [
    { match: 'find answer', steps: [{ toolCalls: [{ name: 'Grep', input: { pattern: 'answer' } }] }, { text: 'answer lives in app.ts' }] },
    { match: 'read app', steps: [{ toolCalls: [{ name: 'Read', input: { file_path: 'app.ts' } }] }, { text: 'app.ts exports answer' }] },
  ],
}

describe('sub-agent panel API', () => {
  it('lists children with stored stats and serves their transcripts', async () => {
    fs.writeFileSync(path.join(dir, 'app.ts'), 'export const answer = 42\n')
    const { c } = await boot(script)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    expect(await c.agents(id)).toEqual([])
    let state: ChatState = emptyState()
    const { finished, ready } = collect(c, id, (e) => e.type === 'done', (e) => void (state = applyEvent(state, e)))
    await ready
    await c.send(id, 'go')
    await finished

    const tasks = state.items.filter((i): i is ToolItem => i.kind === 'tool')
    for (const t of tasks) expect(t.agent!.startedAt).toBeTypeOf('number')
    const agents = await c.agents(id)
    expect(agents.map((a) => a.id).sort()).toEqual(tasks.map((t) => t.agent!.id).sort())
    for (const a of agents) {
      const t = tasks.find((x) => x.agent!.id === a.id)!
      expect(a).toMatchObject({ role: 'explore', status: 'done', toolCallId: t.id, toolCalls: 1, description: t.agent!.description })
      expect(a.durationMs).toBeTypeOf('number')
      expect(a.tokens).toBeGreaterThan(0)
      expect(a.messageCount).toBeGreaterThanOrEqual(4)
      expect(a.model).toMatch(/^mock\//)
      expect(a.costUSD).toBeUndefined() // mock runs are free
    }

    const kid = tasks.find((t) => t.agent!.description === 'Read the app')!.agent!.id
    const tx = await c.agentTranscript(id, kid)
    expect(tx.agent).toMatchObject({ id: kid, status: 'done' })
    expect(tx.messages[0]).toMatchObject({ role: 'user', content: 'read app' })
    expect(JSON.stringify(tx.messages)).toContain('app.ts exports answer')

    // only real children of this parent are served
    await expect(c.agentTranscript(id, id)).rejects.toThrow()
    await expect(c.agentTranscript(id, 'missing')).rejects.toThrow()
    const other = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    await expect(c.agentTranscript(other, kid)).rejects.toThrow()
    await expect(c.agents('nope')).rejects.toThrow()
  })

  it('a child without a recorded run reads as interrupted once the parent is idle', async () => {
    // simulate a crash mid-run: a child session that never got its agentRun meta
    const { JsonlSessionStore } = await import('@ode/core')
    const store = new JsonlSessionStore(path.join(home, 'sessions'))
    const now = new Date().toISOString()
    const id = 'parent-1'
    store.create({ id, cwd: dir, model: 'mock/scripted', createdAt: now, title: 'p' })
    const child = { id: 'child-1' }
    store.create({ id: child.id, cwd: dir, model: 'mock/scripted', createdAt: now, title: 'Orphan', parentId: id, parentToolCallId: 'tc1', agentRole: 'explore' })
    const { c } = await boot(script)
    const agents = await c.agents(id)
    expect(agents).toEqual([expect.objectContaining({ id: child.id, status: 'interrupted', description: 'Orphan' })])
  })
})

describe('reducer: sub-agent usage', () => {
  it('counts child tokens on the Task card while running and adds cost always', () => {
    let st = emptyState()
    const ag = { id: 'c1', toolCallId: 't1', role: 'explore' }
    st = applyEvent(st, { type: 'tool.call', toolCallId: 't1', name: 'Task', input: { description: 'x', prompt: 'p', subagent_type: 'explore' } } as any)
    st = applyEvent(st, { type: 'subagent.start', toolCallId: 't1', agentId: 'c1', role: 'explore', description: 'x', model: 'deepseek/deepseek-chat' } as any)
    st = applyEvent(st, { type: 'usage', inputTokens: 100, outputTokens: 20, costUSD: 0.001, agent: ag } as any)
    st = applyEvent(st, { type: 'usage', inputTokens: 50, outputTokens: 10, costUSD: 0.0005, agent: ag } as any)
    let t = st.items.find((i) => i.kind === 'tool') as ToolItem
    expect(t.agent).toMatchObject({ tokens: 180, status: 'running' })
    expect(t.agent!.costUSD).toBeCloseTo(0.0015)
    expect(st.usage.inputTokens).toBe(150)
    st = applyEvent(st, { type: 'subagent.done', toolCallId: 't1', agentId: 'c1', role: 'explore', status: 'done', steps: 2, toolCalls: 1, inputTokens: 150, outputTokens: 30, durationMs: 900, summary: 'ok' } as any)
    st = applyEvent(st, { type: 'usage', inputTokens: 1, outputTokens: 1, costUSD: 0.0001, agent: ag } as any)
    t = st.items.find((i) => i.kind === 'tool') as ToolItem
    expect(t.agent!.costUSD).toBeCloseTo(0.0016)
    expect(t.agent!.status).toBe('done')
    // usage without an agent leaves Task cards alone
    st = applyEvent(st, { type: 'usage', inputTokens: 5, outputTokens: 5 } as any)
    expect((st.items.find((i) => i.kind === 'tool') as ToolItem).agent!.costUSD).toBeCloseTo(0.0016)
  })
})
