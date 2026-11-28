import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentClient, applyEvent, emptyState, historyToItems, planGraph, planSummary, taskState, type ChatState, type ToolItem } from '../src'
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



const T = (id: string, role: string, prompt: string, depends_on?: string[]) => ({
  name: 'Task',
  input: { description: `${id} step`, prompt, subagent_type: role, id, ...(depends_on ? { depends_on } : {}), acceptance: [`${id} checked`] },
})
const script: MockScript = {
  turns: [[{ text: 'Planning.', toolCalls: [T('scan', 'explore', 'scan repo'), T('docs', 'research', 'read docs'), T('fix', 'build', 'fix bug', ['scan', 'docs']), T('verify', 'test', 'run tests', ['fix'])] }, { text: 'Plan finished.' }]],
}

describe('delegation plan over the server', () => {
  it('streams waiting states, renders the DAG live and from history', async () => {
    const { c } = await boot(script)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    let state: ChatState = emptyState()
    const seen: string[] = []
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done',
      (e) => {
        state = applyEvent(state, e)
        if (e.type === 'subagent.waiting') {
          const t = state.items.find((i) => i.kind === 'tool' && i.id === e.toolCallId) as ToolItem
          expect(t.waitingOn).toEqual(e.waitingOn)
          expect(taskState(t)).toBe('waiting')
          seen.push(`${e.taskId}<-${e.waitingOn.join('+')}`)
        }
        if (e.type === 'subagent.start') {
          const t = state.items.find((i) => i.kind === 'tool' && i.id === e.toolCallId) as ToolItem
          expect(t.waitingOn).toBeUndefined()
        }
      },
    )
    await ready
    await c.send(id, 'go')
    await finished
    expect(seen).toEqual(['fix<-scan+docs', 'verify<-fix'])
    const live = planGraph(state.items)!
    expect(live.nodes.map((n) => [n.id, n.level, n.row, n.state])).toEqual([
      ['scan', 0, 0, 'done'],
      ['docs', 0, 1, 'done'],
      ['fix', 1, 0, 'done'],
      ['verify', 2, 0, 'done'],
    ])
    expect(live.edges).toHaveLength(3)
    expect(live).toMatchObject({ columns: 3, rows: 2 })
    expect(planSummary(live)).toBe('4 of 4 done')

    const h = historyToItems((await c.getSession(id)).messages)
    const g = planGraph(h.items)!
    expect(g.nodes.map((n) => [n.id, n.state, n.dependsOn, n.acceptance, !!n.agentId])).toEqual([
      ['scan', 'done', [], ['scan checked'], true],
      ['docs', 'done', [], ['docs checked'], true],
      ['fix', 'done', ['scan', 'docs'], ['fix checked'], true],
      ['verify', 'done', ['fix'], ['verify checked'], true],
    ])
    // the stored child brief got the upstream reports
    const fixChild = await c.getSession(g.nodes[2].agentId!)
    expect(JSON.stringify(fixChild.messages[0])).toContain('### scan (explore · scan step)')
  })

  it('marks skipped and rejected tasks', () => {
    const tool = (id: string, input: any, output: string, status: ToolItem['status'] = 'error'): ToolItem => ({ kind: 'tool', id, name: 'Task', input, status, output, isError: true })
    const g = planGraph([
      tool('1', { id: 'a', subagent_type: 'explore', description: 'a' }, 'Unknown sub-agent role'),
      tool('2', { id: 'b', depends_on: ['a'], subagent_type: 'build', description: 'b' }, 'Skipped: "a" failed, so this task did not run.'),
      tool('3', { id: 'c', depends_on: ['c'], subagent_type: 'build', description: 'c' }, 'Plan rejected, no task in it ran: Dependency cycle: c → c.'),
    ])!
    expect(g.nodes.map((n) => n.state)).toEqual(['failed', 'skipped', 'rejected'])
    expect(planSummary(g)).toBe('0 of 3 done · 1 failed · 1 skipped · 1 rejected')
    expect(planGraph([tool('1', { subagent_type: 'explore' }, 'x', 'done')])).toBeUndefined()
  })
})
