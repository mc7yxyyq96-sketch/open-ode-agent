import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentClient, applyEvent, emptyState, historyToItems, parseTaskOutput, type ChatState, type ToolItem } from '../src'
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



const script: MockScript = {
  turns: [
    [
      {
        text: 'Delegating.',
        toolCalls: [
          { name: 'Task', input: { description: 'Find the answer', prompt: 'find answer', subagent_type: 'explore' } },
          { name: 'Task', input: { description: 'Write notes', prompt: 'write notes', subagent_type: 'build' } },
        ],
      },
      { text: 'Both agents reported.' },
    ],
  ],
  subagents: [
    { match: 'find answer', steps: [{ toolCalls: [{ name: 'Grep', input: { pattern: 'answer' } }] }, { text: 'answer lives in app.ts' }] },
    { match: 'write notes', steps: [{ toolCalls: [{ name: 'Write', input: { file_path: 'notes.md', content: 'hi\n' } }] }, { text: 'wrote notes.md' }] },
  ],
}

describe('sub-agents over the server', () => {
  it('nests child tool calls in the Task card, routes child approvals, hides child sessions, rebuilds from history', async () => {
    fs.writeFileSync(path.join(dir, 'app.ts'), 'export const answer = 42\n')
    const { c } = await boot(script, { usageLog: path.join(home, 'usage.jsonl') })
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    let state: ChatState = emptyState()
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done',
      async (e) => {
        state = applyEvent(state, e)
        if (e.type === 'permission.request') {
          expect(e.agent?.role).toBe('build')
          const task = state.items.find((i) => i.kind === 'tool' && i.id === e.agent!.toolCallId) as ToolItem
          expect(task.agent!.items.find((x) => x.name === 'Write')).toMatchObject({ status: 'awaiting', permission: { requestId: e.requestId } })
          // nothing leaks to the top level
          expect(state.items.filter((i) => i.kind === 'tool').map((i: any) => i.name)).toEqual(['Task', 'Task'])
          await c.answer(id, e.requestId, { decision: 'approve' })
        }
      },
    )
    await ready
    await c.send(id, 'go')
    await finished
    expect(fs.readFileSync(path.join(dir, 'notes.md'), 'utf8')).toBe('hi\n')
    const tasks = state.items.filter((i): i is ToolItem => i.kind === 'tool')
    expect(tasks.map((t) => [t.agent?.role, t.agent?.status, t.agent?.items.map((x) => `${x.name}:${x.status}`)])).toEqual([
      ['explore', 'done', ['Grep:done']],
      ['build', 'done', ['Write:done']],
    ])
    expect(tasks[0].agent!.summary).toBe('answer lives in app.ts')
    expect(state.items.at(-1)).toMatchObject({ kind: 'assistant', text: 'Both agents reported.' })

    // child sessions stay out of the list, but are stored and readable
    const list = await c.listSessions()
    expect(list.map((m) => m.id)).toEqual([id])
    const child = await c.getSession(tasks[1].agent!.id)
    expect(child.meta).toMatchObject({ parentId: id, agentRole: 'build' })

    const h = historyToItems((await c.getSession(id)).messages)
    const ht = h.items.filter((i): i is ToolItem => i.kind === 'tool')
    expect(ht.map((t) => [t.agent?.role, t.agent?.status, t.agent?.id, t.agent?.summary])).toEqual([
      ['explore', 'done', tasks[0].agent!.id, 'answer lives in app.ts'],
      ['build', 'done', tasks[1].agent!.id, 'wrote notes.md'],
    ])
    expect(parseTaskOutput('plain')).toEqual({ summary: 'plain' })

    // deleting the parent takes its sub-agent transcripts along
    await c.deleteSession(id)
    await expect(c.getSession(tasks[1].agent!.id)).rejects.toThrow()
  })
})
