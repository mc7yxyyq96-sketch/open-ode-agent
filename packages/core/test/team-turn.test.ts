import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { teamReadReceipts } from '../src/engine/team-turn'
import { PermissionEngine } from '../src/permission/engine'
import { createSession, MemorySessionStore, ScriptedMockModel, taskInput, type AgentEvent, type MockStep, type Session, type SessionOptions } from '../src'

let tmp: string
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-team-')) })
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

const reports = { analyst: 'A-731: count 12', challenger: 'B-825: count 11', verifier: 'V-938: discrepancy unresolved' }
const pins = { analyst: 'mock/a', challenger: 'mock/b', verifier: 'mock/v' }
const brief = 'Compare the totals from file-457.'
function setup(options: Partial<SessionOptions> = {}, analyst: MockStep = { text: reports.analyst }) {
  const main = new ScriptedMockModel()
  const models = new Map<string, ScriptedMockModel>()
  for (const role of Object.keys(pins) as (keyof typeof pins)[]) {
    const first = role === 'analyst' ? analyst : { text: reports[role] }
    models.set(pins[role], new ScriptedMockModel({ turns: [], subagents: [{ match: '', steps: [first] }] }, { modelId: pins[role], chunkDelayMs: 2 }))
  }
  const store = new MemorySessionStore()
  const s = createSession({
    cwd: tmp, home: tmp, skillDirs: [], mode: 'default', model: main, modelId: 'mock/main',
    roleModels: pins, resolveModel: (id) => ({ model: models.get(id)!, id }), store, ...options,
  })
  return { s, main, models, store }
}

async function send(s: Session, text: string, team?: 'brief' | 'code') {
  const events: AgentEvent[] = []
  for await (const event of s.send(text, { team })) events.push(event)
  return events
}
function tasks(events: AgentEvent[]) {
  return events.flatMap((e) => e.type === 'tool.call' && e.name === 'Task' && !e.agent
    ? [{ callId: e.toolCallId, ...taskInput.parse(e.input) }] : [])
}
function peakRunning(events: AgentEvent[]) {
  let running = 0, peak = 0
  for (const e of events) {
    if (e.type === 'subagent.start') peak = Math.max(peak, ++running)
    if (e.type === 'subagent.done') running--
  }
  expect(running).toBe(0)
  return peak
}

describe('one-shot team turns', () => {
  it('keeps at most sixteen distinct previewable paths in receipt order', () => {
    const receipts = teamReadReceipts(tmp, new PermissionEngine({ cwd: tmp }))
    const read = (file: string, isError = false) => {
      receipts.observe({ type: 'tool.call', name: 'Read', toolCallId: 'read', input: { file_path: file } })
      receipts.observe({ type: 'tool.result', name: 'Read', toolCallId: 'read', isError, output: 'ignored' })
    }
    fs.mkdirSync(path.join(tmp, '.ssh'))
    for (const file of ['.ssh/config', '.env', 'credentials.json', 'file.md']) fs.writeFileSync(path.join(tmp, file), 'test')
    for (const file of ['.ssh/config', '.env', 'credentials.json', '../file.md', '.ssh/../file.md']) read(file)
    read('file.md', true)
    expect(receipts.paths).toEqual([])
    for (let n = 0; n < 20; n++) {
      const p = path.join(tmp, n + '.md')
      fs.writeFileSync(p, 'test')
      read(p)
    }
    read('13.md')
    expect(receipts.paths).toHaveLength(16)
    expect(receipts.paths.slice(0, 2)).toEqual(['13.md', '19.md'])
    expect(receipts.paths.at(-1)).toBe('4.md')
  })

  it('runs two independent readers on their pinned models, verifies both actual reports, then returns them to the parent', async () => {
    const { s, main, models, store } = setup()
    expect(s.teamError('brief')).toBeUndefined()
    const events = await send(s, brief, 'brief')
    expect(peakRunning(events)).toBe(2)
    const starts = events.filter((e) => e.type === 'subagent.start')
    expect(Object.fromEntries(starts.map((e) => [e.role, e.model]))).toEqual(pins)
    expect(new Set(starts.map((e) => e.agentId)).size).toBe(3)
    for (const item of starts) {
      expect(store.get(item.agentId)?.meta).toMatchObject({ parentId: s.id, parentToolCallId: item.toolCallId, agentRole: item.role, agentRun: { status: 'done' } })
    }
    const calls = tasks(events)
    const reads = calls.filter((e) => e.subagent_type !== 'verifier')
    const verify = calls.find((e) => e.subagent_type === 'verifier')!
    expect(verify.depends_on?.slice().sort()).toEqual(reads.map((e) => e.id).sort())
    const start = events.findIndex((e) => e.type === 'subagent.start' && e.role === 'verifier')
    expect(events.slice(0, start).filter((e) => e.type === 'subagent.done' && e.status === 'done')).toHaveLength(2)
    const prompt = (role: keyof typeof pins) => JSON.stringify(models.get(pins[role])!.calls[0]!.prompt)
    expect(prompt('analyst')).toContain(brief)
    expect(prompt('analyst')).not.toContain(reports.challenger)
    expect(prompt('challenger')).toContain(brief)
    expect(prompt('challenger')).not.toContain(reports.analyst)
    expect(prompt('verifier')).toContain(brief)
    expect(prompt('verifier')).toContain(reports.analyst)
    expect(prompt('verifier')).toContain(reports.challenger)
    expect(main.calls).toHaveLength(1)
    expect(main.calls[0]!.tools ?? []).toHaveLength(0)
    for (const report of Object.values(reports)) expect(JSON.stringify(main.calls[0]!.prompt)).toContain(report)
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  })

  it('runs a real Read in a child, keeps the material out of the repeated call arguments, and routes the output back to that child', async () => {
    const line = 'Receipt 49-720B'
    fs.writeFileSync(path.join(tmp, 'notes.md'), line)
    const { s, models } = setup({ mode: 'auto' })
    const reader = new ScriptedMockModel({
      turns: [],
      subagents: [{ match: '', steps: [
        { toolCalls: [{ name: 'Read', input: { file_path: 'notes.md' } }] },
        { text: 'Receipt in notes.md' },
      ] }],
    })
    models.set(pins.analyst, reader)
    const events = await send(s, brief, 'brief')
    expect(events.some((e) => e.type === 'tool.result' && e.name === 'Read' && e.agent?.role === 'analyst' && !e.isError && e.output.includes(line))).toBe(true)
    expect(JSON.stringify(reader.calls[1]!.prompt)).toContain(line)
    expect(tasks(events).every((call) => !call.prompt.includes(brief))).toBe(true)
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  })

  it('rejects an empty synthesis even after three successful reports', async () => {
    const empty = { text: '  ' }
    const model = new ScriptedMockModel({ turns: [], byPrompt: [{ match: brief, steps: [empty, empty] }] })
    const { s } = setup({ model })
    const events = await send(s, brief, 'brief')
    expect(events.filter((e) => e.type === 'subagent.done' && e.status === 'done')).toHaveLength(3)
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'error' })
  })

  it('does not execute a write requested by the summary model, then restores normal tool availability', async () => {
    const forbidden = { toolCalls: [{ name: 'Write', input: { file_path: 'should-not-exist.txt', content: 'unexpected' } }] }
    const model = new ScriptedMockModel({ turns: [], byPrompt: [{ match: brief, steps: [forbidden, forbidden] }] })
    const { s } = setup({ model, mode: 'auto' })
    const events = await send(s, brief, 'code')
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'error' })
    expect(events.some((e) => e.type === 'tool.call' && e.name === 'Write')).toBe(false)
    expect(fs.existsSync(path.join(tmp, 'should-not-exist.txt'))).toBe(false)
    const next = await send(s, 'Ordinary conversation')
    expect(next.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    expect(model.calls.at(-1)?.tools?.some((tool) => tool.name === 'Write')).toBe(true)
  })

  it('obeys the session concurrency limit, does not arm the next turn, and never reuses earlier call or plan ids', async () => {
    const { s, models } = setup({ taskLimits: { maxRunning: 1, maxPerTurn: 3 } })
    const first = await send(s, brief, 'brief')
    const usual = await send(s, 'Ordinary conversation')
    const second = await send(s, 'Check src/export.ts', 'code')
    expect(peakRunning(first)).toBe(1)
    expect(peakRunning(second)).toBe(1)
    expect(tasks(usual)).toHaveLength(0)
    expect(usual.some((e) => e.type === 'subagent.start')).toBe(false)
    const all = [...tasks(first), ...tasks(second)]
    expect(new Set(all.map((e) => e.callId)).size).toBe(6)
    expect(new Set(all.map((e) => e.id)).size).toBe(6)
    for (const child of models.values()) {
      const later = JSON.stringify(child.calls.at(-1)!.prompt)
      expect(later).toContain('Check src/export.ts')
      expect(later).not.toContain(brief)
    }
    expect(second.filter((e) => e.type === 'subagent.done' && e.status === 'done')).toHaveLength(3)
  })

  it.each([
    { problem: 'failed', step: { httpError: { status: 400, times: 1 } } },
    { problem: 'empty', step: { text: '   ' } },
  ])('does not verify a $problem report or present a skipped task as successful', async ({ step }) => {
    const { s, models } = setup({}, step)
    const events = await send(s, brief, 'brief')
    expect(events).toContainEqual(expect.objectContaining({ type: 'subagent.done', role: 'analyst', status: 'failed' }))
    expect(events).toContainEqual(expect.objectContaining({ type: 'subagent.done', role: 'challenger', status: 'done' }))
    const verify = tasks(events).find((e) => e.subagent_type === 'verifier')!
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool.result', toolCallId: verify.callId, isError: true }))
    expect(models.get(pins.verifier)!.calls).toHaveLength(0)
    expect(events.some((e) => e.type === 'subagent.start' && e.role === 'verifier')).toBe(false)
  })

  it('stops in-flight children and the waiting verifier without running synthesis; a new turn can still run', async () => {
    const { s, main, models } = setup({}, { hangMs: 3000, text: 'too late' })
    const controller = new AbortController()
    const events: AgentEvent[] = []
    for await (const e of s.send(brief, { team: 'code', signal: controller.signal })) {
      events.push(e)
      if (e.type === 'subagent.start' && e.role === 'analyst') controller.abort()
    }
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'aborted' })
    expect(events).toContainEqual(expect.objectContaining({ type: 'subagent.done', role: 'analyst', status: 'interrupted' }))
    expect(models.get(pins.verifier)!.calls).toHaveLength(0)
    expect(main.calls).toHaveLength(0)
    expect((await send(s, 'resume normally')).at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  })

  it('reports unavailable roles, insufficient task budget and plan mode before a turn starts', () => {
    for (const options of [{ agents: false }, { taskLimits: { maxPerTurn: 2 } }, { mode: 'plan' }] satisfies Partial<SessionOptions>[]) {
      const { s, main } = setup(options)
      expect(s.teamError('brief')).toBeTruthy()
      expect(main.calls).toHaveLength(0)
      expect(s.messages()).toHaveLength(0)
    }
  })
})
