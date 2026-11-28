import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentClient } from '../src'
import type { MockStep } from '@ode/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, waitingText, type ActivityEvent, type RunningServer } from '@ode/server'

let dir: string
let home: string
const servers: RunningServer[] = []

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-act-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-act-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

async function boot(mockScript: MockStep[]) {
  const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: mockScript as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}

async function listen(c: AgentClient) {
  const events: ActivityEvent[] = []
  let open!: () => void
  const opened = new Promise<void>((r) => (open = r))
  const sub = c.activity((e) => events.push(e), { onOpen: () => open() })
  await opened
  const until = async (f: (e: ActivityEvent[]) => boolean, ms = 5000) => {
    const t0 = Date.now()
    while (!f(events)) {
      if (Date.now() - t0 > ms) throw new Error(`timeout; got ${JSON.stringify(events.map((e) => e.kind))}`)
      await new Promise((r) => setTimeout(r, 10))
    }
  }
  return { events, sub, until }
}

describe('GET /api/activity (BL-084)', () => {
  it('streams start → waiting (approval) → resumed → done; the session list shows attention while waiting', async () => {
    const c = await boot([{ text: 'Let me run it.', toolCalls: [{ name: 'Bash', input: { command: 'npm   test' } }] }, { text: 'All **12** tests pass.' }])
    const { events, sub, until } = await listen(c)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'default' })).meta
    await c.send(id, 'run the tests')
    await until((e) => e.some((x) => x.kind === 'waiting'))
    const w = events.find((x) => x.kind === 'waiting')!
    expect(w).toMatchObject({ sessionId: id, cwd: dir, attention: 'approval', text: 'Run: npm test', title: 'run the tests' })
    const row = (await c.listSessions()).find((s) => s.id === id)!
    expect(row).toMatchObject({ busy: true, attention: 'approval' })
    await c.answer(id, (w as any).requestId, { decision: 'approve' })
    await until((e) => e.some((x) => x.kind === 'turn.done'))
    expect(events.map((x) => x.kind)).toEqual(['turn.start', 'waiting', 'resumed', 'turn.done'])
    const d = events.at(-1) as Extract<ActivityEvent, { kind: 'turn.done' }>
    expect(d.reason).toBe('stop')
    expect(d.summary).toBe('All 12 tests pass.')
    expect(d.durationMs).toBeGreaterThanOrEqual(0)
    expect((await c.listSessions()).find((s) => s.id === id)!.attention).toBeUndefined()
    sub.close()
  })

  it('questions and aborts: waiting(question) then done with reason aborted', async () => {
    const c = await boot([{ toolCalls: [{ name: 'AskUserQuestion', input: { questions: [{ question: 'Which format?', options: [{ label: 'CSV' }, { label: 'JSON' }] }, { question: 'More?' }] } }] }, { text: 'ok' }])
    const { events, sub, until } = await listen(c)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    await c.send(id, 'export')
    await until((e) => e.some((x) => x.kind === 'waiting'))
    expect(events.find((x) => x.kind === 'waiting')).toMatchObject({ attention: 'question', text: 'Which format? (+1 more)' })
    expect((await c.listSessions()).find((s) => s.id === id)!.attention).toBe('question')
    await c.abort(id)
    await until((e) => e.some((x) => x.kind === 'turn.done'))
    expect(events.find((x) => x.kind === 'turn.done')).toMatchObject({ reason: 'aborted' })
    sub.close()
  })

  it('a turn the loop guard stopped is a failed notice with the reason (BL-030)', async () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x\n')
    const step = { text: 'Again.', toolCalls: [{ name: 'Glob', input: { pattern: '*.md' } }] }
    const c = await boot([step, step, step, step, step, step, { text: 'never' }])
    const { events, sub, until } = await listen(c)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta
    await c.send(id, 'find docs')
    await until((e) => e.some((x) => x.kind === 'turn.done'))
    expect(events.find((x) => x.kind === 'turn.done')).toMatchObject({ reason: 'loop', error: 'the agent repeated the same Glob call 5 times' })
    sub.close()
  })

  it('waitingText describes tools in one line', () => {
    expect(waitingText('Bash', { command: 'git\n status' })).toBe('Run: git status')
    expect(waitingText('Edit', { file_path: 'src/a.ts' })).toBe('Edit src/a.ts')
    expect(waitingText('mcp__github__create_issue', {})).toBe('Use github · create_issue')
    expect(waitingText('Bash', { command: 'x'.repeat(300) }).length).toBe(140)
  })
})
