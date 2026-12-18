import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type MockScript, type SessionOptions } from '../src'
import { confirmedTodos } from '../src/session/todo-history'
import { validOpening } from '../src/engine/plan-first'
import { writeTool } from '../src/tools/write'

let cwd: string
beforeEach(() => { cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fold-planning-'))) })
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))
const rows = [{ content: '读取报价', status: 'in_progress' }, { content: '核对交期', status: 'pending' }]
const plan = { name: 'TodoWrite', input: { todos: rows } }
const first = { toolCalls: [plan] }
const write = { name: 'Write', input: { file_path: 'output.md', content: 'check' } }
function setup(script: MockScript, extra: Partial<SessionOptions> = {}) {
  const model = new ScriptedMockModel(script)
  const store = new MemorySessionStore()
  const s = createSession({ cwd, home: cwd, skillDirs: [], store, model, sessionId: 's', mode: 'auto', ...extra })
  return { s, model, store }
}
async function collect(stream: AsyncGenerator<AgentEvent, unknown>) {
  const events: AgentEvent[] = []
  for await (const e of stream) events.push(e)
  return events
}

describe('Plan then execute', () => {
  it('includes a correction made at the paused step boundary before requesting the plan', async () => {
    const { s, model } = setup({ turns: [[], [first, { text: 'done' }]] })
    for await (const e of s.send('start', { planFirst: true })) {
      if (e.type === 'step.start' && e.step === 1) s.steer('also check b')
    }
    expect(JSON.stringify(model.calls[0]?.prompt)).toContain('also check b')
    expect(model.calls[0]?.tools?.map(t => t.name)).toEqual(['TodoWrite'])
    expect(confirmedTodos(s.messages())).toEqual(rows)
  })

  it('counts a terminal newline once in the write receipt', async () => {
    for (const [i, content] of ['', 'one', 'one\n', 'one\r\ntwo\r\n', 'one\n\n'].entries()) {
      const file_path = i + '.md'
      const r = await writeTool.execute({ file_path, content }, { cwd, readFiles: new Set() })
      expect(r.output).toBe('Wrote ' + ['0 lines', '1 line', '1 line', '2 lines', '2 lines'][i] + ' to ' + file_path)
    }
  })

  it('restricts the first call, then follows the normal tool loop and consumes the selection once', async () => {
    const { s, model } = setup({ turns: [[first, { toolCalls: [write] }, { text: 'Check saved.' }], [{ text: 'Hello.' }]] })
    const e = await collect(s.send('核对交期并保存文件', { planFirst: true }))
    expect(e.at(-1)).toMatchObject({ reason: 'stop' })
    expect(e.filter((x) => x.type === 'todo.update')).toMatchObject([{ todos: rows }])
    expect(model.calls[0]!.tools?.map((t) => t.name)).toEqual(['TodoWrite'])
    expect(model.calls[1]!.tools?.map((t) => t.name)).toContain('Write')
    expect(fs.readFileSync(path.join(cwd, 'output.md'), 'utf8')).toContain('check')
    expect(confirmedTodos(s.messages())).toEqual(rows)
    await collect(s.send('hi'))
    expect(model.calls).toHaveLength(4)
    expect(model.calls.at(-1)?.tools?.map((t) => t.name)).toContain('Write')
    expect(JSON.stringify(model.calls.at(-1)?.prompt)).not.toContain('checklist is not evidence')
  })

  it('does not execute an unexpected or mixed opening, even with broad permissions', async () => {
    for (const invalid of [{ text: 'Done' }, { toolCalls: [write] }, { toolCalls: [plan, write] }, { toolCalls: [plan, plan] }]) {
      const { s, model } = setup([invalid, { toolCalls: [write] }])
      const events = await collect(s.send('go', { planFirst: true }))
      expect(events.at(-1)).toMatchObject({ reason: 'error' })
      expect(events.some((x) => x.type === 'tool.call' || x.type === 'message.delta')).toBe(false)
      expect(model.calls).toHaveLength(1)
      expect(fs.existsSync(path.join(cwd, 'output.md'))).toBe(false)
      expect(confirmedTodos(s.messages())).toBeUndefined()
    }
  })

  it('stops when the planner itself is blocked and never reuses the previous plan', async () => {
    const { s, model } = setup([first, { toolCalls: [write] }], { toolGuard: (name) => name === 'TodoWrite' ? 'blocked by test' : undefined })
    const events = await collect(s.send('go', { planFirst: true }))
    expect(events.at(-1)).toMatchObject({ reason: 'error' })
    expect(events.find((e) => e.type === 'tool.result')).toMatchObject({ name: 'TodoWrite', isError: true })
    expect(model.calls).toHaveLength(1)
    expect(confirmedTodos(s.messages())).toBeUndefined()
  })

  it('retains normal approval requirements for the execution phase', async () => {
    const { s } = setup([first, { toolCalls: [write] }, { text: 'Not written.' }], { mode: 'default' })
    const approvals = []
    for await (const event of s.send('go', { planFirst: true })) {
      if (event.type === 'permission.request') {
        approvals.push(event)
        s.respond(event.requestId, 'deny')
      }
    }
    expect(approvals).toHaveLength(1)
    expect(fs.existsSync(path.join(cwd, 'output.md'))).toBe(false)
  })

  it('rejects unavailable planning before model calls or persistence', async () => {
    for (const options of [{ mode: 'plan' as const }, { tools: [] }, { maxSteps: 1 }, { agentPreamble: 'child' }]) {
      const { s, model } = setup([], options)
      await expect(collect(s.send('go', { planFirst: true }))).rejects.toThrow()
      expect(s.messages()).toHaveLength(0)
      expect(model.calls).toHaveLength(0)
    }
  })

  it('rejects an empty, excessive, duplicated or prematurely completed list', () => {
    const step = rows[0]!
    for (const todos of [null, [], [step], [step, step], [step, { ...rows[1], content: ' ' }], [step, { ...rows[1], content: ' 读取报价 ' }], [step, { ...rows[1], status: 'completed' }], Array(9).fill(step)]) {
      expect(validOpening([{ toolName: 'TodoWrite', input: { todos } }])).toBe(false)
    }
  })

  it('restores only confirmed tasks before manual compaction on a reopened session', async () => {
    const { s, store } = setup([first, { text: 'Waiting for the quote.' }])
    await collect(s.send('go', { planFirst: true }))
    store.append(s.id,
      { role: 'assistant', content: [{ type: 'tool-call', toolName: 'TodoWrite', toolCallId: 'fail', input: { todos: [] } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolName: 'TodoWrite', toolCallId: 'fail', output: { type: 'text', value: 'Error: Denied' } }] })
    const reopened = createSession({ cwd, home: cwd, store, sessionId: s.id, model: new ScriptedMockModel(), skillDirs: [] })
    await collect(reopened.compact())
    expect(store.get(s.id)?.meta.compactions?.at(-1)?.anchor?.todos).toEqual(rows)
  })
})
