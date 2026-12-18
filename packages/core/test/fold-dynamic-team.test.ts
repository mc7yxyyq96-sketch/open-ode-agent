import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSession, MemorySessionStore, ScriptedMockModel, taskInput, type AgentEvent, type MockStep, type Session, type SessionOptions } from '../src'
import { dynamicTeamCalls, INVALID_TEAM_PLAN } from '../src/engine/team-turn'

const brief = '请比较供应商的报价，指出风险。'
const assignments = [
  { title: '核对成本', instruction: '核算含税成本' },
  { title: '检查交期', instruction: '查出晚交原因' },
  { title: '评估售后', instruction: '查找保修条款' },
]
const plan = (count = 3) => ({ toolCalls: [{ name: 'PlanTeam', input: { tasks: assignments.slice(0, count) } }] })
const pins = { analyst: 'mock/a', challenger: 'mock/b', verifier: 'mock/v' }
let cwd: string
beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-dynamic-')))
  fs.writeFileSync(path.join(cwd, 'quote.md'), 'Quote-739')
})
afterEach(() => { fs.rmSync(cwd, { recursive: true, force: true }) })

function setup(opener: MockStep = plan(), options: Partial<SessionOptions> = {}, third = 'REPORT-333') {
  const main = new ScriptedMockModel([opener, { text: '汇总' }])
  const models = new Map<string, ScriptedMockModel>()
  for (const id of Object.values(pins)) {
    models.set(id, new ScriptedMockModel({ turns: [], subagents: [
      { match: 'Assignment: 核算含税成本', steps: [
        { hangMs: 30, toolCalls: [{ name: 'Read', input: { file_path: 'quote.md' } }] },
        { text: 'REPORT-111' },
      ] },
      { match: 'Assignment: 查出晚交原因', steps: [{ hangMs: 30, text: 'REPORT-222' }] },
      { match: 'Assignment: 查找保修条款', steps: [{ hangMs: 30, text: third }] },
      { match: 'Check all ', steps: [{ text: 'CHECKED-444' }] },
    ] }, { modelId: id }))
  }
  const store = new MemorySessionStore()
  const s = createSession({
    cwd, home: cwd, skillDirs: [], mode: 'auto', model: main, modelId: 'mock/main',
    roleModels: pins, resolveModel: (id) => ({ model: models.get(id)!, id }), store, ...options,
  })
  return { s, main, models, store }
}

async function run(s: Session) {
  const events: AgentEvent[] = []
  for await (const event of s.send(brief, { team: 'dynamic' })) events.push(event)
  return events
}
function tasks(events: AgentEvent[]) {
  return events.flatMap((e) => e.type === 'tool.call' && e.name === 'Task' && !e.agent
    ? [{ callId: e.toolCallId, ...taskInput.parse(e.input) }] : [])
}

describe('dynamic team turns', () => {
  it('runs three separate readers together, then gives their real reports to a single verifier and to the parent', async () => {
    const { s, main, models, store } = setup({ ...plan(), reasoning: 'private-planning-marker' })
    expect(s.teamError('dynamic')).toBeUndefined()
    const events = await run(s)
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    expect(main.calls).toHaveLength(2)
    expect(main.calls[0]!.tools?.map((t) => t.name)).toEqual(['PlanTeam'])
    expect(main.calls[1]!.tools ?? []).toHaveLength(0)
    expect(JSON.stringify([events, s.messages()])).not.toMatch(/PlanTeam|private-planning-marker/)
    const calls = tasks(events)
    expect(calls.map((c) => c.description)).toEqual([...assignments.map((a) => a.title), '交叉复核证据'])
    const prefix = calls[0]!.id!.slice(0, 22)
    expect(prefix).toMatch(/^flock-[0-9a-f]{16}$/)
    expect(calls.map((c) => c.id)).toEqual(['analyst', 'challenger', 'analyst2', 'verifier'].map((key) => prefix + '-' + key))
    expect(calls.every((c) => !c.prompt.includes(brief))).toBe(true)
    expect(calls[3]!.depends_on).toEqual(calls.slice(0, 3).map((c) => c.id))
    expect(calls.slice(0, 3).every((c) => !c.depends_on?.length)).toBe(true)
    const starts = events.filter((e) => e.type === 'subagent.start')
    expect(new Set(starts.map((e) => e.agentId)).size).toBe(4)
    for (const e of starts) {
      expect(e.model).toBe(pins[e.role as keyof typeof pins])
      expect(store.get(e.agentId)?.meta).toMatchObject({ parentId: s.id, parentToolCallId: e.toolCallId, agentRun: { status: 'done' } })
    }
    const lifecycle = events.filter((e) => e.type === 'subagent.start' || e.type === 'subagent.done')
    expect(lifecycle.map((e) => e.type.split('.')[1])).toEqual(['start', 'start', 'start', 'done', 'done', 'done', 'start', 'done'])
    expect(lifecycle[6]).toMatchObject({ role: 'verifier' })
    expect(events.some((e) => e.type === 'tool.result' && e.name === 'Read' && e.agent?.role === 'analyst' && e.output.includes('Quote-739'))).toBe(true)
    const verifier = JSON.stringify(models.get(pins.verifier)!.calls[0]!.prompt)
    const summary = JSON.stringify(main.calls[1]!.prompt)
    expect(verifier).toContain('Check all 3 independent reports')
    expect(summary).toContain('3 independent readers')
    for (const report of ['REPORT-111', 'REPORT-222', 'REPORT-333']) {
      expect(verifier).toContain(report)
      expect(summary).toContain(report)
    }
    expect(summary).toContain('CHECKED-444')
  })

  it('reserves the last slot for verification and respects a one-at-a-time session limit', async () => {
    const { s, main, models } = setup(plan(2), { taskLimits: { maxPerTurn: 3, maxRunning: 1 } })
    const events = await run(s)
    expect(tasks(events)).toHaveLength(3)
    expect(events.filter((e) => e.type === 'subagent.start' || e.type === 'subagent.done').map((e) => e.type.split('.')[1]))
      .toEqual(['start', 'done', 'start', 'done', 'start', 'done'])
    expect(JSON.stringify(main.calls[0]!.tools)).toContain('"maxItems":2')
    expect(JSON.stringify(models.get(pins.verifier)!.calls[0]!.prompt)).toContain('Check all 2 independent reports')
    expect(JSON.stringify(main.calls[1]!.prompt)).toContain('2 independent readers')
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    for await (const e of s.send('普通问题')) expect(e.type).not.toBe('subagent.start')
    expect(main.calls.at(-1)!.tools?.some((t) => t.name === 'PlanTeam')).toBe(false)
  })

  it('isolates planning and child briefs from earlier turns', async () => {
    const { s, store, main, models } = setup(plan(2))
    store.append(s.id, { role: 'user', content: 'previous-private-marker' })
    store.append(s.id, { role: 'assistant', content: 'previous-answer-marker' })
    const events = await run(s)
    expect(tasks(events)).toHaveLength(3)
    for (const call of [main.calls[0]!, ...Array.from(models.values()).flatMap((model) => model.calls)]) {
      expect(JSON.stringify(call.prompt)).toContain(brief)
      expect(JSON.stringify(call.prompt)).not.toContain('previous-')
    }
  })

  it('skips verification on a missing third report and still requests a qualified synthesis', async () => {
    const { s, models, main } = setup(plan(), {}, '   ')
    const events = await run(s)
    expect(models.get(pins.verifier)!.calls).toHaveLength(0)
    expect(events).toContainEqual(expect.objectContaining({ type: 'subagent.done', role: 'analyst', status: 'failed' }))
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool.result', toolCallId: tasks(events)[3]!.callId, isError: true }))
    const summary = JSON.stringify(main.calls[1]!.prompt)
    expect(summary).toContain('skipped task contributes no report')
    expect(summary).toContain('REPORT-111')
    expect(summary).toContain('REPORT-222')
    expect(summary).not.toContain('CHECKED-444')
  })

  it.each([
    { issue: 'plain text', opener: { text: 'private-refusal' } },
    { issue: 'mixed prose', opener: { ...plan(), text: 'private-comment' } },
    { issue: 'mixed tools', opener: { toolCalls: [...plan().toolCalls, { name: 'Write', input: { file_path: 'bad.txt', content: 'private-file' } }] } },
    { issue: 'duplicate plan', opener: { toolCalls: [...plan().toolCalls, ...plan().toolCalls] } },
    { issue: 'too few tasks', opener: plan(1) },
    { issue: 'over budget', opener: plan(), limit: 3 },
  ])('rejects $issue before publishing or executing anything', async ({ opener, limit }) => {
    const { s, main } = setup(opener, { taskLimits: { maxPerTurn: limit ?? 4 } })
    const events = await run(s)
    expect(main.calls).toHaveLength(1)
    expect(events).toContainEqual({ type: 'error', message: INVALID_TEAM_PLAN })
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'error' })
    expect(events.some((e) => e.type === 'tool.call' || e.type === 'subagent.start')).toBe(false)
    expect(JSON.stringify([events, s.messages()])).not.toMatch(/PlanTeam|private-/)
    expect(fs.existsSync(path.join(cwd, 'bad.txt'))).toBe(false)
  })

  it('rejects duplicate, unsafe and privileged assignment fields atomically', () => {
    for (const override of [
      { title: '核 对成本！' }, { instruction: '核算含税成本。' }, { title: ' ' }, { instruction: '\n' },
      { title: '价格\u202e比较' }, { title: '<b>价格</b>' }, { title: '报价单.pdf' }, { title: 'x'.repeat(37) },
      { title: '标题\n' }, { title: 'TOKEN=0d7a5b90abacff370c' }, { title: '@source' },
      { role: 'builder' }, { depends_on: ['other'] }, { tools: ['Write'] }, { provider: 'custom' },
    ]) {
      const input = { tasks: [assignments[0], { ...assignments[1], ...override }] }
      expect(dynamicTeamCalls([{ toolName: 'PlanTeam', input }], brief, 4)).toBeUndefined()
    }
  })

  it('excludes inline documents from public task labels and from repeated Task arguments', () => {
    const material = '<attached_file name="报价单">\n合同未公开条款\n</attached_file>'
    const prompt = brief + '\n\n' + material
    const input = { tasks: assignments.slice(0, 2) }
    const call = { toolName: 'PlanTeam', input }
    const batch = dynamicTeamCalls([call], prompt, 4)!
    for (const task of batch) {
      expect(JSON.stringify(task.input)).not.toContain('合同未公开条款')
      expect(task.dispatchPrompt).toContain(material)
    }
    input.tasks[0] = { ...input.tasks[0]!, title: '合同 未公开条款' }
    expect(dynamicTeamCalls([call], prompt, 4)).toBeUndefined()
  })

  it('checks budgets before planning and honors stop before dispatch', async () => {
    expect(setup(plan(), { maxSteps: 1 }).s.teamError('dynamic')).toBeTruthy()
    expect(setup(plan(), { taskLimits: { maxPerTurn: 2 } }).s.teamError('dynamic')).toBeTruthy()
    const { s, main } = setup()
    const controller = new AbortController()
    const events: AgentEvent[] = []
    for await (const e of s.send(brief, { team: 'dynamic', signal: controller.signal })) {
      events.push(e)
      if (e.type === 'usage') controller.abort()
    }
    expect(main.calls).toHaveLength(1)
    expect(tasks(events)).toHaveLength(0)
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'aborted' })
  })
})
