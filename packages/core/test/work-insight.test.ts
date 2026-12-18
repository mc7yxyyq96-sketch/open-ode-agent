import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSession, MemorySessionStore, saveWorkBaseline, ScriptedMockModel, workBaselines,
  type AgentEvent, type MockStep, type SessionOptions } from '../src'
import { reportXlsx } from '../src/tools/work-office-report'
import { readWorkSnapshot } from '../src/engine/work-checkpoint'
import { checkGroups, createWorkTable, type TableReceipt } from '../src/tools/work-table'

let cwd: string, store: MemorySessionStore
const file = 'changes.csv'
const write = (text: string) => fs.writeFileSync(path.join(cwd, file), 'team,n\n' + text)
const original = 'A,0.10\nB,3\nC,0\nD,0\nE,9007199254740993.01\n'
const changed = 'B,2\nA,0.30\nD,0\nF,0\nE,9007199254740993.02\n'
const query = { file_path: file, value: 'n', operation: 'sum', groupBy: 'team' }
beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-insight-')))
  store = new MemorySessionStore()
  write(original)
})
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))

const call = (name: string, input: object): MockStep => ({ toolCalls: [{ name, input: { ...input } }] })
const job = { kind: 'table', description: 'Group totals', prompt: 'Use the original table' }
type Options = {
  text?: string
  args?: object
  session?: Partial<SessionOptions>
  private?: boolean
  graphic?: boolean
  correction?: boolean
  stopBeforeReview?: boolean
  retry?: string
  follow?: boolean
  on?: (e: AgentEvent, id: string) => void
}
async function turn(o: Options = {}) {
  const model = new ScriptedMockModel({
    turns: [[]],
    byPrompt: [
      { match: '"phase":"PlanWork"', steps: [call('PlanWork', { tasks: [job] })] },
      { match: '"phase":"ReviewWork"', steps: [call('ReviewWork', { tasks: o.follow ?
        [{ ...job, from: [1], prompt: 'Compute all categories', description: 'Complete the comparison' }] : [], decision: 'Checked scope' })] },
      { match: '"phase":"RepairWork"', steps: [call('RepairWork', { decision: 'Verify original', tasks: [
        { ...job, description: 'Review the source', from: [1] },
      ] })] },
      { match: '"phase":"DeliverWork"', steps: [call('DeliverWork', {
        title: 'Totals', summary: 'Current data', format: 'none', graphic: o.graphic, name: 'Summary', sections: [],
      })] },
    ],
    subagents: [
      { match: '[Recheck result]', steps: [{ text: '[VERIFIED] Compared the correction' }] },
      { match: '[Work review]', steps: [{ text: o.correction ? '[RECHECK] #1 Recompute changes.csv' : 'OK' }] },
      { match: 'Compute all categories', steps: [call('AnalyzeTable', query), { text: 'Full result' }] },
      { match: job.prompt, steps: [call('AnalyzeTable', o.args ?? query), { text: 'Current data' }] },
    ],
  })
  const session = createSession({ cwd, home: cwd, skillDirs: [], model, mode: 'auto', store, memory: true,
    experience: true, ...o.session })
  const events: AgentEvent[] = [], approvals: string[] = []
  const controller = new AbortController()
  for await (const e of session.send(o.text ?? 'Group changes.csv by team.', {
    team: 'work', remember: !o.private, signal: controller.signal, workRetry: o.retry,
  })) {
    if (e.type === 'split.task' && o.stopBeforeReview && e.task.workKind === 'review') controller.abort()
    events.push(e)
    o.on?.(e, session.id)
    if (e.type === 'permission.request') {
      approvals.push(e.name)
      session.respond(e.requestId, e.name === 'OfficeGraphic' ? 'deny' : 'approve')
    }
  }
  const done = events.find(e => e.type === 'tool.result' && e.name === 'WorkTeam')
  if (done?.type !== 'tool.result') throw Error('Missing receipt')
  const prompts = (phase: string) => JSON.stringify(model.calls.find(c => c.tools?.some(t => t.name === phase))?.prompt)
  return { row: JSON.parse(done.output), events, approvals, sid: session.id, prompts }
}

async function pin() {
  const { row, sid } = await turn()
  expect(row.status, row.error).toBe('done')
  expect(row.samples?.[0]?.values).toHaveLength(5)
  const [item] = workBaselines(store, sid, true).items
  expect(saveWorkBaseline(store, sid, true, { action: 'save', id: item!.id, revision: item!.revision })).toBe(true)
  write(changed)
  return sid
}
function withdraw(sid: string) {
  const item = workBaselines(store, sid, true).items.find(i => i.status === 'active')!
  expect(saveWorkBaseline(store, sid, true, { action: 'delete', id: item.id, revision: item.revision })).toBe(true)
}

describe('confirmed baselines during real work turns', () => {
  it('adds a read-only fold even if the planner wants no follow-up, passes only fresh evidence to review', async () => {
    await pin()
    const { row, events, prompts } = await turn({ args: { ...query, sort: 'desc' } })
    expect(row.status, row.error).toBe('done')
    expect(row.tasks).toHaveLength(3)
    expect(row.tasks[1]).toMatchObject({ from: [row.tasks[0].id], status: 'done', insight: { verified: true } })
    expect(row.tasks[2].from).toEqual(row.tasks.slice(0, 2).map((r: { id: string }) => r.id))
    expect(row.tables).toHaveLength(1)
    expect(row.insights[0].rows).toEqual(expect.arrayContaining([
      { key: 'A', before: 0.1, after: 0.3, delta: 0.2 },
      { key: 'B', before: 3, after: 2, delta: -1 },
      { key: 'C', before: 0, after: null, delta: null },
      { key: 'D', before: 0, after: 0, delta: 0 },
      { key: 'E', before: '9007199254740993.01', after: '9007199254740993.02', delta: 0.01 },
      { key: 'F', before: null, after: 0, delta: null },
    ]))
    expect(prompts('PlanWork')).not.toContain('9007199254740993')
    expect(prompts('ReviewWork')).toContain(String.raw`\"verified\":false`)
    expect(prompts('DeliverWork')).toContain(String.raw`\"verified\":true`)
    const event = events.find(e => e.type === 'split.task' && e.task.insight)
    expect(event?.type === 'split.task' && event.task.insight?.verified).toBe(false)
    expect(events.filter(e => e.type === 'tool.call' && e.name === 'AnalyzeTable')).toHaveLength(2)
  })

  it('does not consume a fold on a resort or a change unrelated to the metric', async () => {
    await pin()
    write(original.replace('A,0.10', 'A,0.09\nA,0.01'))
    const { row } = await turn({ args: { ...query, sort: 'desc' } })
    expect(row.tasks).toHaveLength(2)
    expect(row.insights[0].verified).toBe(true)
    expect(row.insights[0].rows.map((r: { delta: number }) => r.delta)).toEqual([0, 0, 0, 0, 0])
  })

  it('offers the metric after a local preview, allowing a fresh matching assignment before verification', async () => {
    await pin()
    const { row, prompts } = await turn({ text: 'Compare changes.csv against the baseline.', args: { file_path: file }, follow: true })
    expect(prompts('ReviewWork')).toContain('availableMetrics')
    expect(prompts('ReviewWork')).not.toContain('9007199254740993.01')
    expect(row.status, row.error).toBe('done')
    expect(row.tasks[2].from).toEqual([row.tasks[1].id])
    expect(row.insights[0].verified).toBe(true)
  })

  it('rechecks, rather than replaying, the dedicated calculation after resuming an interrupted review', async () => {
    await pin()
    const { row: first, sid } = await turn({ stopBeforeReview: true })
    expect(first.checkpoint?.workId).toBe(first.workId)
    const { row, events } = await turn({ session: { sessionId: sid }, retry: first.workId })
    expect(row.status, row.error).toBe('done')
    expect(row.tasks[0].reused).toBe(true)
    expect(row.tasks[1].reused).toBeUndefined()
    expect(row.tasks[1].insight.verified).toBe(true)
    expect(events.filter(e => e.type === 'tool.call' && e.name === 'AnalyzeTable')).toHaveLength(1)
  })

  it('analyzes the exact named sheet of an actual Excel file and ignores another sheet with identical headers', async () => {
    const book = (value: number) => fs.writeFileSync(path.join(cwd, 'events.xlsx'), reportXlsx({
      title: 'Revenue', summary: 'Concerts', sources: [], sections: [],
      tables: [12, value].map(n => ({ path: 'data.csv', columns: ['team', 'n'], summary: 'data', values: [['A', n], ['B', 4]] })),
    }))
    book(2)
    const text = 'Analyze events.xlsx by team.'
    const args = { ...query, file_path: 'events.xlsx', sheet: 'Data 2' }
    const original = await turn({ text, args })
    const [item] = workBaselines(store, original.sid, true).items
    expect(item?.sheet, original.row.error).toBe('Data 2')
    expect(saveWorkBaseline(store, original.sid, true, { id: item.id, revision: item.revision, action: 'save' })).toBe(true)
    book(3)
    const different = await turn({ text, args: { ...args, sheet: 'Data 1' } })
    expect(different.row.status).toBe('done')
    expect(different.row.insights).toBeUndefined()
    const { row } = await turn({ text, args })
    expect(row.status, row.error).toBe('done')
    expect(row.insights[0]).toMatchObject({ verified: true, sheet: 'Data 2', rows: [{ key: 'A', delta: 1 }, { key: 'B', delta: 0 }] })
  })

  it('handles a header-only file as absent groups without inventing zero totals', async () => {
    await pin()
    write('')
    const { row } = await turn()
    expect(row.status, row.error).toBe('done')
    expect(row.insights[0].rows.map((r: { after: number }) => r.after)).toEqual([null, null, null, null, null])
    expect(row.samples).toBeUndefined()
  })

  it('reruns validation after correcting the original task, withdraws affected evidence and keeps a single comparison', async () => {
    await pin()
    const { row } = await turn({ correction: true })
    expect(row.status, row.error).toBe('done')
    expect(row.tasks.map((r: { superseded?: boolean }) => !!r.superseded)).toEqual([true, true, true, false, false, false])
    expect(row.tasks[4].from).toEqual([row.tasks[3].id])
    expect(row.insights).toHaveLength(1)
    expect(row.tables).toHaveLength(1)
  })

  it.each([
    { args: { ...query, filter: { column: 'team', op: 'ne', value: 'Q' } } },
    { args: { ...query, operation: 'mean' } }, { args: { file_path: file } },
    { private: true }, { session: { experience: false } }, { session: { pastChats: false } },
    { text: 'Read only current figures in changes.csv without comparison.' },
    { text: '只看本次 changes.csv，别用基线。' },
    { text: 'Calculate totals. <attached_file>changes.csv</attached_file>' },
  ] satisfies Options[])('avoids comparing another scope, private or unnamed requests %#', async o => {
    await pin()
    const { row, prompts } = await turn(o)
    expect(row.status, row.error).toBe('done')
    expect(row.insights).toBeUndefined()
    expect(prompts('DeliverWork')).not.toContain('9007199254740993.01')
  })

  it.each(['truncated', 'invalid', 'blank', 'group', 'too many', 'wrong metric'] as const)('blocks a misleading comparison on %s', async kind => {
    await pin()
    if (kind === 'invalid') write('A,1\nA,invalid\n')
    if (kind === 'blank') write('A,\nA,2\n')
    if (kind === 'group') write(',1\nB,3\n')
    if (kind === 'too many') write(Array.from({ length: 21 }, (_, i) => i + ',1\n').join(''))
    const args = kind === 'truncated' ? { ...query, limit: 2 } : kind === 'wrong metric' ? { ...query, operation: 'min' } : query
    const { row, approvals } = await turn({ text: 'Analyze changes.csv. Compare with the approved project baseline. Export a PNG chart.', args, graphic: true })
    expect(row.status, row.error).toBe('blocked')
    expect(row.error).toContain('baseline')
    expect(row.samples).toBeUndefined()
    expect(approvals).toEqual([])
  })

  it('discards a resumed comparison if consent was withdrawn before reopening', async () => {
    const source = await pin()
    const { row: first, sid } = await turn({ stopBeforeReview: true })
    withdraw(source)
    const model = new ScriptedMockModel({ turns: [[]] })
    const s = createSession({ cwd, home: cwd, skillDirs: [], model, mode: 'auto', store, memory: true, experience: true, sessionId: sid })
    const events: AgentEvent[] = []
    for await (const e of s.send('Continue', { team: 'work', workRetry: first.workId })) events.push(e)
    expect(events.some(e => e.type === 'error')).toBe(true)
    expect(events.some(e => e.type === 'tool.call')).toBe(false)
    expect(model.calls).toHaveLength(0)
  })

  it.each(['forget', 'source', 'guard'] as const)('stops before delivery after a change to %s', async kind => {
    const originalId = await pin()
    let audit = false
    const { row, approvals } = await turn({ on(e) {
      if (e.type === 'split.task' && e.task.insight && !audit) {
        audit = true
        if (kind === 'forget') withdraw(originalId)
        if (kind === 'source') write('A,29\n')
      }
    }, session: { toolGuard: name => kind === 'guard' && audit && name === 'AnalyzeTable' ? 'not allowed' : undefined } })
    expect(audit).toBe(true)
    expect(row.status).toBe('blocked')
    expect(row.files).toEqual([])
    expect(approvals).toEqual([])
  })

  it('keeps recovery recipes separate from automatic checks and revalidates pins before resume', async () => {
    const sid = await pin()
    let checked = false
    const { row } = await turn({ on(e, id) {
      if (e.type === 'split.task' && e.task.insight?.verified) {
        const info = store.get(id)!.meta.workCheckpoint!
        const snapshot = readWorkSnapshot(store, id, info.workId)!
        expect(snapshot.lessonHash).toMatch(/^[a-f0-9]{64}$/)
        expect(snapshot.finished).toHaveLength(1)
        expect(JSON.stringify(snapshot)).not.toContain('9007199254740993.01')
        checked = true
        withdraw(sid)
      }
    } })
    expect(checked).toBe(true)
    expect(row.status).toBe('blocked')
  })

  it.each([
    ['Read changes.csv and chart.png.', false],
    ['Read changes.csv. Do not export a PNG.', false],
    ['查看 changes.csv，别保存 PNG。', false],
    ['按 changes.csv 汇总。<attached_file>导出 PNG 对比图</attached_file>', false],
    ['Use changes.csv without treating missing data as zero. Export only a PNG chart.', true],
    ['汇总 changes.csv，导出 PNG 对比图。', true],
  ] as const)('requires a literal export instruction, permits one denial and never retries it %#', async (text, allowed) => {
    const { row, approvals } = await turn({ text, graphic: true })
    expect(row.status, row.error).toBe('blocked')
    expect(approvals).toEqual(allowed ? ['OfficeGraphic'] : [])
    expect(fs.existsSync(path.join(cwd, 'Summary.png'))).toBe(false)
  })
})

it.each(['sum', 'count', 'mean', 'min', 'max'] as const)('reconstructs %s from raw cells and rejects a corrupted result', async operation => {
  write('A,0.000000000001\nA,-0.000000000002\nB,3\nB,4\n')
  const ctx = { cwd, readFiles: new Set<string>() }
  let table: TableReceipt | undefined
  await createWorkTable(t => { table = t }).execute({ ...query, operation }, ctx)
  const source = table!
  const { query: input, read } = checkGroups(source, () => {})
  expect(await read.execute(input, ctx)).toMatchObject({ output: expect.stringContaining('"verified":true') })
  source.values[0]![1] = 13
  expect((await read.execute(input, ctx)).isError).toBe(true)
})
