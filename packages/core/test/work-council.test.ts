import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type MockStep, type SplitTaskState } from '../src'
import { councilDecision } from '../src/engine/work-council'
import { excelSheet } from '../src/tools/work-document-sheet'
import { readWorkSnapshot } from '../src/engine/work-checkpoint'

let cwd: string
beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-council-')))
  fs.writeFileSync(path.join(cwd, 'prices.csv'), 'team,price\nA,8\nA,4\nB,18\n')
  fs.writeFileSync(path.join(cwd, 'terms.txt'), 'Only B offers delivery.')
  fs.writeFileSync(path.join(cwd, 'other.txt'), 'forbidden-abc')
})
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))
const call = (name: string, input: object): MockStep => ({ toolCalls: [{ name, input: { ...input } }] })
const price = call('AnalyzeTable', { file_path: 'prices.csv', operation: 'sum', value: 'price', groupBy: 'team' })
const read = (file_path = 'terms.txt') => call('Read', { file_path })
const jobs = [
  { kind: 'table', description: 'Compare prices', prompt: 'Recompute vendor prices' },
  { kind: 'file', description: 'Find requirements', prompt: 'Read shipping terms' },
]
const draft = { title: 'Options', format: 'xlsx', summary: 'B at 18', name: 'Options', sections: [] }
const fixed = { ...draft, summary: 'B at 18 leaves 2.' }
const accept = '[ACCEPT] B meets the terms at 18 within budget'
type Config = {
  quick?: boolean; text?: string; first?: object; next?: object; challenge?: MockStep[]; resolve?: MockStep[]
  audit?: string; recheck?: string; cap?: number; stop?: boolean; change?: boolean; deny?: boolean
}
async function run(c: Config = {}) {
  const model = new ScriptedMockModel({
    turns: [[]],
    byPrompt: [
      { match: '"revision":{', steps: [call('DeliverWork', c.next ?? fixed)] },
      { match: '"phase":"PlanWork"', steps: [call('PlanWork', { tasks: jobs })] },
      { match: '"phase":"ReviewWork"', steps: [call('ReviewWork', { tasks: [], decision: 'Sufficient' })] },
      { match: '"phase":"DeliverWork"', steps: [call('DeliverWork', c.first ?? draft)] },
    ],
    subagents: [
      { match: '"revision":"Missing', steps: [{ text: c.recheck ?? accept }] },
      { match: '[Council audit]', steps: [{ text: c.audit ?? accept }] },
      { match: '[Council resolve]', steps: c.resolve ?? [read(), { text: '[RESOLVED] Only B delivers.' }] },
      { match: '[Council propose]', steps: [price, { text: '[SUPPORT] B costs 18, within 20' }] },
      { match: '[Council challenge]', steps: c.challenge ?? [read(), { text: '[OBJECT] #2 A cannot deliver' }] },
      { match: jobs[0]!.prompt, steps: [price, { text: 'A 12, B 18.' }] },
      { match: jobs[1]!.prompt, steps: [read(), { text: 'B delivers.' }] },
    ],
  })
  const store = new MemorySessionStore()
  const session = createSession({ cwd, home: cwd, skillDirs: [], mode: 'auto', store, model, memory: true,
    experience: true, taskLimits: c.cap ? { maxPerTurn: c.cap } : undefined })
  const controller = new AbortController()
  const approvals: string[] = []
  const events: AgentEvent[] = []
  const question = c.text ?? (c.quick ? 'Check prices.csv and terms.txt.' : 'Check prices.csv and terms.txt. Require delivery within 20. Export Excel.')
  const send = async (retry?: string) => {
    for await (const e of session.send(retry ? 'Continue' : question, {
      team: 'work', workMode: retry ? undefined : c.quick ? 'quick' : 'council',
      workRetry: retry, signal: retry ? undefined : controller.signal,
    })) {
      events.push(e)
      if (e.type === 'split.task' && !retry && c.stop && e.task.council === 'audit') controller.abort()
      if (e.type === 'permission.request') {
        approvals.push(e.name)
        if (c.change) fs.appendFileSync(path.join(cwd, 'terms.txt'), ' Cancelled')
        session.respond(e.requestId, c.deny ? 'deny' : 'approve')
      }
    }
    const output = events.findLast(e => e.type === 'tool.result' && e.name === 'WorkTeam')
    if (output?.type !== 'tool.result') throw Error('Missing receipt')
    return JSON.parse(output.output)
  }
  const row = await send()
  return { row, approvals, events, send, snapshot: readWorkSnapshot(store, session.id, row.workId) }
}
const objection = (text: string) => [read(), { text }]
const revise = '[REVISE] Missing balance'
const files = () => fs.readdirSync(cwd).filter(p => p.endsWith('.xlsx'))
describe('Council decisions are bound to the original file and the reviewed draft', () => {
  it('reopens the contested file, returns one draft, reads back corrected output and never duplicates its table', async () => {
    const { row, approvals } = await run({ audit: revise })
    expect(row.status, row.error).toBe('done')
    expect(row).toMatchObject({ mode: 'council', draftRevision: 1, summary: fixed.summary })
    const tasks: SplitTaskState[] = row.tasks
    expect(tasks.slice(2).map(t => t.verdict)).toEqual(['support', 'object', 'resolved', 'revise', 'accept'])
    expect(tasks[2]!.from).toEqual(tasks[3]!.from)
    expect(tasks[3]).toMatchObject({ objection: 2 })
    expect(tasks[4]!.sourceRefs).toEqual(['terms.txt'])
    expect(tasks[5]!.superseded).toBe(true)
    expect(tasks[5]!.draft!.digest).not.toBe(tasks[6]!.draft!.digest)
    expect(approvals).toEqual(['OfficeExport'])
    const bytes = fs.readFileSync(path.join(cwd, 'Options.xlsx'))
    const sheet = excelSheet(bytes)
    expect(sheet.names).toHaveLength(2)
    expect(JSON.stringify(sheet.rows)).toContain(fixed.summary)
    expect(excelSheet(bytes, sheet.names[1]).rows.slice(1)).toEqual([['A', '12'], ['B', '18']])
  })
  it('skips resolution when both independent readers agree but still requires an audit', async () => {
    const { row } = await run({ challenge: objection('[SUPPORT] Only B delivers') })
    expect(row.status, row.error).toBe('done')
    expect(row.tasks.map((t: SplitTaskState) => t.council).filter(Boolean)).toEqual(['propose', 'challenge', 'audit'])
  })
  it.each<[string, Config]>([
    ['no source', { challenge: [{ text: '[SUPPORT] B' }] }],
    ['wrong original', { challenge: objection('[OBJECT] #1 Check B') }],
    ['sibling', { challenge: objection('[OBJECT] #3 Verify the proposal') }],
    ['unrelated read', { challenge: [read('other.txt'), { text: '[SUPPORT] B' }] }],
    ['wrong source for resolution', { resolve: [price, { text: '[RESOLVED] Verified' }] }],
    ['conflicting tags', { audit: '[ACCEPT] Looks good [REVISE] change the choice' }],
    ['unresolved', { resolve: [read(), { text: '[RESOLVED] 争议未解决' }] }],
    ['missing Excel', { first: { ...draft, format: 'none' } }],
    ['wrong role', { audit: '[SUPPORT] B' }],
    ['no reason', { audit: '[ACCEPT]' }],
    ['negative acceptance', { audit: '[ACCEPT] 不通过' }],
    ['unchanged', { audit: revise, next: draft }],
    ['moved destination', { audit: revise, next: { ...fixed, name: 'Moved' } }],
    ['second revision', { audit: revise, recheck: revise }],
    ['veto', { audit: '[BLOCKED] No verified delivery' }],
    ['budget exhausted', { cap: 5 }],
  ])('blocks before write approval for %s', async (_, config) => {
    const { row, approvals, events } = await run(config)
    expect(row.status).toBe('blocked')
    expect(row.files).toEqual([])
    expect(files()).toEqual([])
    expect(approvals).toEqual([])
    expect(JSON.stringify(events)).not.toContain('forbidden-abc')
  })
  it.each([{ change: true }, { deny: true }])('revalidates consent and sources after audit, %o', async config => {
    const { row, approvals } = await run(config)
    expect(approvals).toEqual(['OfficeExport'])
    expect(row.status).toBe('blocked')
    expect(files()).toEqual([])
  })
  it('preserves Council on manual replay and never reuses previous decisions', async () => {
    const { row, send, snapshot } = await run({ stop: true })
    expect(row.status).toBe('blocked')
    expect(snapshot?.mode).toBe('council')
    expect(snapshot?.autoResume).toBeUndefined()
    expect(files()).toEqual([])
    const result = await send(row.workId)
    expect(result.status, result.error).toBe('done')
    expect(result.mode).toBe('council')
    expect(result.tasks.filter((t: SplitTaskState) => t.council && !t.reused)).toHaveLength(4)
  })
  it('cannot reinstate a superseded objection target', () => {
    const tasks = [{ status: 'done', superseded: true, workKind: 'file', sourceRefs: ['x'] }] as SplitTaskState[]
    expect(councilDecision({ role: 'challenge', paths: ['x'] }, '[OBJECT] #1 Wrong', tasks, new Set(['x'])).verdict).toBe('block')
  })
})
describe('Quick lookup', () => {
  const only = { ...draft, format: 'none' }
  it('uses a single read wave, labels it and excludes lessons', async () => {
    const { row, approvals, events } = await run({ quick: true, first: only })
    expect(row).toMatchObject({ status: 'done', mode: 'quick', lessonsOff: true })
    expect(row.tasks).toHaveLength(2)
    expect(row.tables).toHaveLength(1)
    expect(approvals).toEqual([])
    expect(events.some(e => e.type === 'message.done' && e.text.includes('Not independently reviewed'))).toBe(true)
  })
  it('treats a reference to the source format as input, not an export request', async () => {
    const { row } = await run({ quick: true, first: only, text: '我需要看看这份 Excel 表格里的价格' })
    expect(row.status, row.error).toBe('done')
    expect(files()).toEqual([])
  })
  it.each([{ first: draft }, { first: only, text: 'Export Excel' }, { first: { ...only, slides: true } }])('does not save %o', async options => {
    const { row, approvals } = await run({ ...options, quick: true })
    expect(row.status).toBe('blocked')
    expect(approvals).toEqual([])
    expect(files()).toEqual([])
  })
})
