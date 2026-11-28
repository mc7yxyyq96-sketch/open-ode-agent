import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { ChildTalkError, createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type HelperInfo, type MockScript, type Session } from '../src'

// NS-a 可对话的子会话: talk to a Task sub-agent from the parent chat — steer it while it runs, stop just it, wake it up
// after it ended (same session, whole history) and its updated report reaches the main agent once, as your follow-up
let dir: string
let home: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-childtalk-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-childtalk-home-'))
  fs.writeFileSync(path.join(dir, 'app.ts'), 'export const answer = 42\n')
})
const task = (prompt: string, role = 'explore') => ({ name: 'Task', input: { description: 'find the answer', prompt, subagent_type: role } })
const call = (name: string, input: Record<string, unknown>) => ({ toolCalls: [{ name, input }] })
function session(script: MockScript, mode: 'auto' | 'default' = 'auto') {
  const store = new MemorySessionStore()
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, home, skillDirs: [], mode, store })
  return { s, store }
}
async function collect(s: Session, text: string) {
  const ev: AgentEvent[] = []
  for await (const e of s.send(text)) ev.push(e)
  return ev
}
const ended = (s: Session, id: string) =>
  new Promise<HelperInfo>((resolve) => {
    const h = s.helpers.get(id)
    if (h && h.status !== 'running') return resolve(h)
    const off = s.helpers.onChange((c) => c.kind === 'end' && c.helper.id === id && (off(), resolve(c.helper)))
  })
const userText = (m: any) => (Array.isArray(m.content) ? m.content.map((p: any) => p.text ?? '').join('') : String(m.content))
const childOf = (store: MemorySessionStore, s: Session) => store.list().find((m) => m.parentId === s.id)!.id

describe('NS-a talk to a sub-agent', () => {
  it('after it ended: wakes up on the same session with its history; the updated report reaches the main agent once', async () => {
    const { s, store } = session({
      turns: [[{ toolCalls: [task('Find the answer constant')] }, { text: 'It is 42.' }], [{ text: 'Noted the update.' }], [{ text: 'ok' }]],
      subagents: [{ match: 'Find the answer constant', steps: [call('Read', { file_path: 'app.ts' }), { text: 'answer = 42 in app.ts:1' }, { text: 'Updated: answer is exported as a const; also used nowhere else.' }] }],
    })
    await collect(s, 'what is the answer?')
    const cid = childOf(store, s)
    const before = store.get(cid)!.messages.length
    expect(s.childAgents.state(cid)).toEqual({ state: 'ended' })
    const secret = 'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789'
    const r = s.childAgents.message(cid, `Also check where it is used (key ${secret} is fake)`)
    expect(r).toEqual({ kind: 'resumed', helper: 'h-1' })
    expect(s.childAgents.state(cid)).toMatchObject({ state: 'running', how: 'helper', helper: 'h-1' })
    const h = await ended(s, 'h-1')
    expect(h).toMatchObject({ status: 'done', agentId: cid, report: 'Updated: answer is exported as a const; also used nowhere else.' })
    expect(h.followUp).toContain('Also check where it is used')
    expect(h.followUp).not.toContain(secret)
    const child = store.get(cid)!
    expect(child.messages.length).toBeGreaterThan(before)
    expect(userText(child.messages[0])).toContain('Find the answer constant')
    expect(child.meta).toMatchObject({ parentId: s.id, agentFollowUps: 1, agentRun: { status: 'done' } })
    await collect(s, 'anything new?')
    const users = s.messages().filter((m) => m.role === 'user')
    expect(userText(users[1])).toMatch(/the user sent your sub-agent \(explore: find the answer, session .*\) a follow-up: "Also check where it is used.*Updated report \(supersedes its earlier result\):\nUpdated: answer is exported/s)
    await collect(s, 'and now?')
    expect(userText(s.messages().filter((m) => m.role === 'user')[2])).not.toMatch(/follow-up/)
  }, 20_000)

  it('while it runs: a message steers it, stop ends just it and the parent turn goes on', async () => {
    const { s, store } = session({
      turns: [[{ toolCalls: [task('Slow look', 'build')] }, { text: 'Carried on without it.' }]],
      subagents: [{ match: 'Slow look', steps: [call('Bash', { command: 'sleep 0.4' }), call('Bash', { command: 'sleep 5' }), { text: 'never' }] }],
    })
    const ev: AgentEvent[] = []
    const run = (async () => {
      for await (const e of s.send('look slowly')) {
        ev.push(e)
        if (e.type === 'tool.call' && e.agent && e.name === 'Bash' && (e.input as any).command === 'sleep 0.4') {
          const cid = e.agent.id
          expect(s.childAgents.state(cid)).toEqual({ state: 'running', how: 'foreground' })
          expect(s.childAgents.message(cid, 'focus on app.ts')).toEqual({ kind: 'steered', how: 'foreground' })
        }
        if (e.type === 'tool.call' && e.agent && (e.input as any).command === 'sleep 5') void s.childAgents.stop(e.agent.id)
      }
    })()
    await run
    const result = ev.find((e) => e.type === 'tool.result' && e.name === 'Task') as Extract<AgentEvent, { type: 'tool.result' }>
    expect(result.output).toMatch(/The user stopped this sub-agent before it finished/)
    expect(ev.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    expect(ev.some((e) => e.type === 'message.done' && e.text === 'Carried on without it.')).toBe(true)
    const cid = childOf(store, s)
    expect(store.get(cid)!.messages.some((m) => m.role === 'user' && userText(m).includes('focus on app.ts'))).toBe(true)
    expect(await s.childAgents.stop(cid)).toBe(false)
  }, 20_000)

  it('refuses unknown or empty; a woken-up child still asks the parent for approval', async () => {
    const { s, store } = session(
      {
        turns: [[{ toolCalls: [task('Look once', 'build')] }, { text: 'done' }]],
        subagents: [{ match: 'Look once', steps: [{ text: 'looked' }, call('Bash', { command: 'echo hi > out.txt' }), { text: 'wrote out.txt' }] }],
      },
      'default',
    )
    await collect(s, 'look')
    const cid = childOf(store, s)
    expect(() => s.childAgents.message('nope', 'x')).toThrow(ChildTalkError)
    expect(() => s.childAgents.message(cid, '  ')).toThrow(/empty/)
    const asks: AgentEvent[] = []
    s.helpers.onEvent((e) => {
      if (e.type === 'permission.request') {
        asks.push(e)
        s.respond(e.requestId, 'deny', 'not now')
      }
    })
    s.childAgents.message(cid, 'write it to out.txt')
    const h = await ended(s, 'h-1')
    expect(asks).toHaveLength(1)
    expect(asks[0]).toMatchObject({ name: 'Bash', agent: { id: cid, helper: 'h-1' } })
    expect(h.status).toBe('done')
    expect(fs.existsSync(path.join(dir, 'out.txt'))).toBe(false)
  }, 20_000)
})
