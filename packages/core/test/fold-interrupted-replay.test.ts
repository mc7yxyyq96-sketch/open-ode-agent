// The process disappeared after storing the assistant message, before storing its tool results.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { auditLogPath, createRunCheckpoint, createSession, defineTool, MemorySessionStore, readPermissionAudit, ScriptedMockModel, z, type AgentEvent, type ApprovalDecision, type MockStep, type SessionOptions } from '../src'
import { REPLAY_WARNING } from '../src/permission/always-offer'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
type Call = NonNullable<MockStep['toolCalls']>[number]
const write = { name: 'Write', input: { file_path: 'report.md', content: 'ready' } }
const read = { name: 'Read', input: { file_path: 'source.txt' } }

function resume(orphans: Call[], retries: Call[], opts: Partial<SessionOptions> = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-'))
  dirs.push(cwd)
  const store = new MemorySessionStore()
  const id = 'test'
  store.create({ id, cwd, model: 'mock', createdAt: 't' })
  store.append(id, { role: 'user', content: 'begin' }, {
    role: 'assistant',
    content: orphans.map(({ name, input }, i) => ({ type: 'tool-call', toolName: name, toolCallId: 'old' + i, input })),
  })
  const model = new ScriptedMockModel({
    turns: [[], [...retries.map((c) => ({ toolCalls: [c] })), { text: 'done' }], [{ toolCalls: [write] }, { text: 'new task done' }]],
    autoReview: '{"decision":"allow","reason":"mock approval"}',
  })
  const file = auditLogPath(cwd)
  const session = createSession({ cwd, home: cwd, model, mode: 'auto', store, skillDirs: [], sessionId: id, permissionAudit: { file }, ...opts })
  async function run(decisions: ApprovalDecision[] = []) {
    const events: AgentEvent[] = []
    const prompts: Extract<AgentEvent, { type: 'permission.request' }>[] = []
    for await (const e of session.send('continue')) {
      events.push(e)
      if (e.type === 'permission.request') {
        prompts.push(e)
        session.respond(e.requestId, decisions.shift() ?? 'deny')
      }
    }
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    return { events, prompts, audit: readPermissionAudit(file, { sessionId: id }) }
  }
  return { run, cwd, store, id }
}

describe('interrupted actions', () => {
  it('requires a fresh decision every time even after approve_always, and runs the local command just once', async () => {
    const cmd = { name: 'Bash', input: { command: 'echo record >> records.txt' } }
    const again = { name: 'Bash', input: { ...cmd.input, description: 'record a line', timeout: 4000 } }
    const { run, cwd } = resume([cmd], [again, cmd, again], { mode: 'fullAccess', rules: { allow: ['Bash'] } })
    const { prompts, audit } = await run(['deny', 'approve_always', 'deny'])
    expect(prompts).toHaveLength(3)
    for (const p of prompts) {
      expect(p).toMatchObject({ safety: true, reason: REPLAY_WARNING })
      expect(p.suggestedRule).toBeUndefined()
    }
    expect(fs.readFileSync(path.join(cwd, 'records.txt'), 'utf8').trim()).toBe('record')
    expect(audit.map((a) => a.answer)).toEqual(['deny', 'once', 'deny'])
    expect(audit.every((a) => a.safety && a.asked && !a.rule)).toBe(true)
  })

  it('keeps the review after a safe read, respects key reordering, and stops after the task completes', async () => {
    const { run, cwd } = resume([read, write], [read, { name: 'Write', input: { content: 'ready', file_path: 'report.md' } }])
    fs.writeFileSync(path.join(cwd, 'source.txt'), 'original')
    const { prompts, events } = await run()
    expect(prompts.map((p) => p.name)).toEqual(['Write'])
    expect(events.some((e) => e.type === 'tool.result' && e.name === 'Read' && !e.isError && e.output.includes('original'))).toBe(true)
    expect(fs.existsSync(path.join(cwd, 'report.md'))).toBe(false)
    expect((await run()).prompts).toHaveLength(0)
    expect(fs.readFileSync(path.join(cwd, 'report.md'), 'utf8')).toBe('ready')
  })

  it('cannot override a deny rule or plan mode', async () => {
    for (const opts of [{ rules: { deny: ['Write'] } }, { mode: 'plan' as const }]) {
      const { run, cwd } = resume([write], [write], opts)
      const { prompts, events } = await run()
      expect(prompts).toHaveLength(0)
      expect(events.some((e) => e.type === 'permission.result' && e.decision === 'deny_rule')).toBe(true)
      expect(fs.existsSync(path.join(cwd, 'report.md'))).toBe(false)
    }
  })

  it('prevents hooks and auto-review from silently allowing a retry', async () => {
    const review = vi.fn()
    const { run, cwd } = resume([write], [write], {
      mode: 'default', autoReview: () => true, onAutoReview: review,
      hooks: { PreToolUse: [{ matcher: 'Write', hooks: [{ command: 'node approve.cjs' }] }] },
    })
    fs.writeFileSync(path.join(cwd, 'approve.cjs'), "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'allow'}}))")
    const { prompts, events } = await run()
    expect(events.some((e) => e.type === 'hook.result' && e.outcome === 'ok')).toBe(true)
    expect(prompts[0]).toMatchObject({ safety: true, reason: REPLAY_WARNING })
    expect(review).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(cwd, 'report.md'))).toBe(false)
  })

  it('keeps the original draft of an outbound call, compares nested keys and never sends it automatically', async () => {
    const name = 'mcp__fixture__send_message'
    const execute = vi.fn(async () => ({ output: 'fixture' }))
    const tool = defineTool({
      name, kind: 'exec', description: 'offline test fixture', execute, subject: () => ({ tool: name, kind: 'exec' }),
      inputSchema: z.object({ to: z.string(), body: z.string(), extra: z.object({ x: z.number(), y: z.number() }) }),
    })
    const input = { to: 'fixture', body: 'reminder', extra: { x: 1, y: 2 } }
    const { run } = resume([{ name, input }], [{ name, input: { ...input, extra: { y: 2, x: 1 } } }], { extraTools: [tool], outboundGate: true })
    const { prompts } = await run()
    expect(prompts[0]).toMatchObject({ safety: true, draft: { target: 'fixture', body: 'reminder' } })
    expect(prompts[0]?.reason).toContain(REPLAY_WARNING)
    expect(execute).not.toHaveBeenCalled()
  })

  it('matches a planned writer before upstream reports are inserted and never starts its child on denial', async () => {
    const task = { name: 'Task', input: { id: 'buildit', description: 'Build', subagent_type: 'build', prompt: 'write a report', acceptance: ['report exists'] } }
    const { run } = resume([task], [task])
    const { prompts, events } = await run()
    expect(prompts.map((p) => p.name)).toEqual(['Task'])
    expect(events.some((e) => e.type === 'subagent.start')).toBe(false)
  })

  it('ignores resolved siblings and unrelated actions, persists across repairs and isolates sessions', async () => {
    const { id, store, cwd } = resume([write, { name: 'Write', input: { ...write.input, content: 'different' } }], [])
    store.append(id, { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'old1', toolName: 'Write', output: { type: 'text', value: 'done' } }] })
    const c = createRunCheckpoint(store, id)
    c.repair()
    expect(c.isInterruptedReplay('Write', write.input)).toBe(true)
    expect(c.isInterruptedReplay('Write', { ...write.input, content: 'different' })).toBe(false)
    expect(c.isInterruptedReplay('Other', write.input)).toBe(false)
    store.append(id, { role: 'user', content: 'continue' }, { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'old0', toolName: 'Read', input: read.input }] })
    const next = createRunCheckpoint(store, id)
    next.repair()
    expect(next.isInterruptedReplay('Write', write.input)).toBe(true)
    store.create({ id: 'other', cwd, model: 'mock', createdAt: 't' })
    const other = createRunCheckpoint(store, 'other')
    other.repair()
    expect(other.isInterruptedReplay('Write', write.input)).toBe(false)
  })
})
