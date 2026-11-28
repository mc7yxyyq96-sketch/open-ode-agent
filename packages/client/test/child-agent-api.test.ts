import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, ApiError } from '../src'

// NS-b 可对话的子会话 over the API: message an ended sub-agent (wakes up, shows running while the parent is idle, the
// next parent turn sees the update), steer / stop a running one; errors; not on the phone
let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-home-'))
  fs.writeFileSync(path.join(dir, 'app.ts'), 'export const answer = 42\n')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const call = (name: string, input: Record<string, unknown>) => ({ toolCalls: [{ name, input }] })
const task = (prompt: string, role: string) => ({ name: 'Task', input: { description: 'find the answer', prompt, subagent_type: role } })
const script = {
  turns: [[{ toolCalls: [task('Find the answer constant', 'review')] }, { text: 'It is 42.' }], [{ text: 'Noted the update.' }], [{ toolCalls: [task('Slow look', 'build')] }, { text: 'Carried on.' }]],
  subagents: [
    { match: 'Find the answer constant', steps: [call('Read', { file_path: 'app.ts' }), { text: 'answer = 42 in app.ts:1' }, call('Bash', { command: 'sleep 0.5' }), { text: 'Updated: used nowhere else.' }] },
    { match: 'Slow look', steps: [call('Bash', { command: 'sleep 0.3' }), call('Bash', { command: 'sleep 5' }), { text: 'never' }] },
  ],
}
async function boot() {
  const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, ok: (e: WireEvent) => boolean, on?: (e: WireEvent) => void) {
  return new Promise<void>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      on?.(e)
      if (ok(e)) (sub.close(), resolve())
    })
  })
}
async function turn(c: AgentClient, id: string, text: string, on?: (e: WireEvent) => void) {
  const d = until(c, id, (e) => e.type === 'done', on)
  await c.send(id, text)
  await d
}

describe('NS-b talk to a sub-agent over the API', () => {
  it('wakes an ended sub-agent up; it shows running while the parent is idle; the next turn sees the update', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    await turn(c, id, 'what is the answer?')
    const [child] = await c.agents(id)
    expect(child).toMatchObject({ role: 'review', status: 'done' })
    expect(child!.live).toBeUndefined()
    const r = await c.messageAgent(id, child!.id, { text: 'Also check where it is used' })
    expect(r.result).toEqual({ kind: 'resumed', helper: 'h-1' })
    expect((await c.agents(id))[0]).toMatchObject({ status: 'running', live: 'helper', helper: 'h-1', followUps: 1 })
    for (let i = 0; i < 100 && (await c.agents(id))[0]!.status === 'running'; i++) await new Promise((ok) => setTimeout(ok, 50))
    expect((await c.agents(id))[0]).toMatchObject({ status: 'done', followUps: 1 })
    expect((await c.agentTranscript(id, child!.id)).messages.length).toBeGreaterThan(4)
    await turn(c, id, 'anything new?')
    const detail = await c.getSession(id)
    expect(JSON.stringify(detail.messages)).toContain('supersedes its earlier result')
    // errors: unknown child, empty text; never from a phone
    const nf = await c.messageAgent(id, 'nope', { text: 'x' }).catch((x) => x)
    expect((nf as ApiError).status).toBe(404)
    const empty = await c.messageAgent(id, child!.id, { text: ' ' }).catch((x) => x)
    expect([(empty as ApiError).status, (empty as ApiError).code]).toEqual([400, 'empty'])
  }, 30_000)

  it('steers and stops a running sub-agent; the parent turn goes on', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    await turn(c, id, 'what is the answer?')
    await turn(c, id, 'ok')
    const seen: string[] = []
    let result = ''
    await turn(c, id, 'look slowly', (e: any) => {
      if (e.type === 'tool.call' && e.agent && e.input?.command === 'sleep 0.3') void c.messageAgent(id, e.agent.id, { text: 'focus on app.ts' }).then((r) => seen.push(r.result.kind))
      if (e.type === 'tool.call' && e.agent && e.input?.command === 'sleep 5') void c.stopAgent(id, e.agent.id).then((r) => seen.push(`stopped:${r.stopped}`))
      if (e.type === 'tool.result' && e.name === 'Task') result = e.output
    })
    expect(seen).toEqual(['steered', 'stopped:true'])
    expect(result).toMatch(/The user stopped this sub-agent/)
    const kids = await c.agents(id)
    expect(kids.at(-1)).toMatchObject({ role: 'build', status: 'interrupted' })
    expect((await c.stopAgent(id, kids.at(-1)!.id)).stopped).toBe(false)
  }, 30_000)
})
