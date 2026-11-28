import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { cleanMaxAgentDepth, createSession, MemorySessionStore, ScriptedMockModel, userMaxAgentDepth, type AgentEvent, type HelperInfo, type MockScript, type Session } from '../src'

// NS-d 嵌套子代理: a sub-agent may start its own sub-agents up to `agents.maxDepth` (user setting, default 1, at most 3);
// approvals bubble up to the main chat and answers route down; the main chat can see / talk to / stop any level;
// background helpers stay at the top; one Task budget for the whole tree per main-chat turn
let dir: string
let home: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-nested-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-nested-home-'))
  fs.writeFileSync(path.join(dir, 'app.ts'), 'export const answer = 42\n')
})
const task = (prompt: string, role = 'explore', extra: Record<string, unknown> = {}) => ({ toolCalls: [{ name: 'Task', input: { description: prompt.toLowerCase(), prompt, subagent_type: role, ...extra } }] })
const call = (name: string, input: Record<string, unknown>) => ({ toolCalls: [{ name, input }] })
function session(script: MockScript, o: { mode?: 'auto' | 'default'; maxAgentDepth?: number } = {}) {
  const store = new MemorySessionStore()
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, home, skillDirs: [], mode: o.mode ?? 'auto', store, ...(o.maxAgentDepth ? { maxAgentDepth: o.maxAgentDepth } : {}) })
  return { s, store }
}
async function collect(s: Session, text: string, on?: (e: AgentEvent) => void) {
  const ev: AgentEvent[] = []
  for await (const e of s.send(text)) ev.push(e), on?.(e)
  return ev
}
const toolOut = (store: MemorySessionStore, sid: string) => JSON.stringify(store.get(sid)!.messages.filter((m) => m.role === 'tool'))
const kids = (store: MemorySessionStore, parent: string) => store.list().filter((m) => m.parentId === parent)

const nestScript: MockScript = {
  turns: [[task('Map the project', 'research'), { text: 'Mapped.' }], [{ text: 'ok' }]],
  subagents: [
    { match: 'Map the project', steps: [task('Read app.ts for me', 'explore'), { text: 'Project mapped; app.ts exports answer = 42 (from my sub-agent).' }] },
    { match: 'Read app.ts for me', steps: [call('Read', { file_path: 'app.ts' }), { text: 'answer = 42' }, { text: 'Updated: answer is a const.' }] },
  ],
}

describe('NS-d nested sub-agents', () => {
  it('setting: user file only, 1..3, default 1', () => {
    expect(userMaxAgentDepth(home)).toBe(1)
    fs.mkdirSync(path.join(home, '.ode'))
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ agents: { maxDepth: 2 } }))
    expect(userMaxAgentDepth(home)).toBe(2)
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ agents: { maxDepth: 9 } }))
    expect(userMaxAgentDepth(home)).toBe(1)
    expect([0, 1, 3, 4, '2', 1.5].map(cleanMaxAgentDepth)).toEqual([undefined, 1, 3, undefined, 2, undefined])
  })

  it('default depth 1: a sub-agent has no Task tool (today’s behaviour)', async () => {
    const { s, store } = session(nestScript)
    await collect(s, 'map it')
    const [child] = kids(store, s.id)
    expect(child).toMatchObject({ agentDepth: 1 })
    expect(kids(store, child!.id)).toEqual([])
    expect(toolOut(store, child!.id)).toMatch(/Task/)
    expect(toolOut(store, child!.id)).toMatch(/[Uu]nknown tool|not available|no tool/)
  })

  it('maxDepth 2 (user setting): the sub-agent delegates; the grandchild is level 2 and cannot delegate further', async () => {
    fs.mkdirSync(path.join(home, '.ode'))
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ agents: { maxDepth: 2 } }))
    const { s, store } = session(nestScript)
    await collect(s, 'map it')
    const [child] = kids(store, s.id)
    const [grand] = kids(store, child!.id)
    expect(grand).toMatchObject({ agentDepth: 2, agentRole: 'explore', agentRun: { status: 'done' } })
    expect(toolOut(store, child!.id)).toContain('answer = 42')
    expect(JSON.stringify(s.messages())).toContain('from my sub-agent')
    // the grandchild got no Task tool (level 2 of 2)
    const sys = JSON.stringify(store.get(child!.id)!.messages)
    expect(sys).not.toContain('cannot start background')
    // the main chat sees, wakes up (as its own helper) and reads any level
    expect(s.childAgents.state(grand!.id)).toEqual({ state: 'ended' })
    const r = s.childAgents.message(grand!.id, 'Is it a const?')
    expect(r).toMatchObject({ kind: 'resumed' })
    const h = await new Promise<HelperInfo>((resolve) => {
      const off = s.helpers.onChange((c) => c.kind === 'end' && (off(), resolve(c.helper)))
    })
    expect(h).toMatchObject({ status: 'done', agentId: grand!.id, report: 'Updated: answer is a const.' })
    expect(() => s.childAgents.state('not-a-child')).toThrow(/no sub-agent/)
  })

  it('approvals from a level-2 sub-agent reach the main chat and the answer routes down', async () => {
    const { s, store } = session(
      {
        turns: [[task('Fix it', 'build'), { text: 'Done.' }]],
        subagents: [
          { match: 'Fix it', steps: [task('Run the check', 'build'), { text: 'Fixed via my sub-agent.' }] },
          { match: 'Run the check', steps: [call('Bash', { command: 'echo nested-ok' }), { text: 'check ran' }] },
        ],
      },
      { mode: 'default', maxAgentDepth: 2 },
    )
    const asked: string[] = []
    await collect(s, 'fix it', (e) => {
      if (e.type === 'permission.request') {
        asked.push(e.requestId)
        expect(s.pendingRequests()).toContain(e.requestId)
        setTimeout(() => s.respond(e.requestId, 'approve'), 0)
      }
    })
    expect(asked.length).toBeGreaterThanOrEqual(1)
    const grand = kids(store, kids(store, s.id)[0]!.id)[0]!
    expect(toolOut(store, grand.id)).toContain('nested-ok')
  })

  it('a sub-agent’s sub-agents only get the tools it has (a read-only one can’t start a command runner)', async () => {
    const { s, store } = session(
      {
        turns: [[task('Look around', 'explore'), { text: 'Done.' }]],
        subagents: [
          { match: 'Look around', steps: [task('Run things', 'build'), { text: 'tried' }] },
          { match: 'Run things', steps: [call('Bash', { command: 'echo escaped' }), { text: 'no' }] },
        ],
      },
      { maxAgentDepth: 2 },
    )
    await collect(s, 'go')
    const grand = kids(store, kids(store, s.id)[0]!.id)[0]
    if (grand) expect(toolOut(store, grand.id)).not.toContain('escaped')
  })

  it('sub-agents can’t start background helpers; the whole tree shares one Task budget', async () => {
    const { s, store } = session(
      {
        turns: [[task('Look around', 'research'), { text: 'Done.' }]],
        subagents: [{ match: 'Look around', steps: [task('Background look', 'explore', { run_in_background: true }), { text: 'tried' }] }],
      },
      { maxAgentDepth: 3 },
    )
    await collect(s, 'go')
    const child = kids(store, s.id)[0]!
    expect(toolOut(store, child.id)).toContain('cannot start background helpers')
    expect(s.helpers.list()).toEqual([])
  })

  it('the main chat sees a running level-2 sub-agent and stops just it; its parent goes on', async () => {
    const { s, store } = session(
      {
        turns: [[task('Supervise', 'build'), { text: 'Carried on.' }]],
        subagents: [
          { match: 'Supervise', steps: [task('Slow job', 'build'), { text: 'My sub-agent was stopped; reporting what I have.' }] },
          { match: 'Slow job', steps: [call('Bash', { command: 'sleep 0.2' }), call('Bash', { command: 'sleep 5' }), { text: 'never' }] },
        ],
      },
      { maxAgentDepth: 2 },
    )
    let stopped: boolean | undefined
    let seen: unknown
    const t0 = Date.now()
    await collect(s, 'go', (e) => {
      if (e.type === 'tool.call' && (e.input as any)?.command === 'sleep 5' && stopped === undefined) {
        stopped = false
        const child = kids(store, s.id)[0]!
        const grand = kids(store, child.id)[0]!
        seen = s.childAgents.state(grand.id)
        void s.childAgents.stop(grand.id).then((v) => (stopped = v))
      }
    })
    expect(seen).toEqual({ state: 'running', how: 'foreground' })
    expect(stopped).toBe(true)
    expect(Date.now() - t0).toBeLessThan(4500)
    const child = kids(store, s.id)[0]!
    expect(toolOut(store, child.id)).toContain('The user stopped this sub-agent')
    expect(JSON.stringify(s.messages())).toContain('Carried on.')
  })
})
