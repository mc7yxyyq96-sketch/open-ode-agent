import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type MockStep, type SessionOptions } from '../src'
import { workMemory } from '../src/engine/work-plan'

const call = (name: string, input: object): MockStep => ({ toolCalls: [{ name, input: { ...input } }] })
const phase = (name: string, input: object) => ({ match: '"phase":"' + name + '"', steps: [call(name, input)] })
const term = { kind: 'browser', description: '核对细则', prompt: '展开折叠项' }
const job = { kind: 'table', description: '计算总数', prompt: '计算未筛选合计' }
const extra = { kind: 'table', description: '依赖项', prompt: '再查最大值', from: [1] }
const correction = { kind: 'table', description: '重新计算', prompt: '排除作废记录', from: [1] }
const sum = { file_path: 'data.csv', operation: 'sum', value: '金额', groupBy: '类别' }
const filter = { column: '状态', op: 'eq', value: '有效' }
const request = '展开 rules.html 的细则，核对 data.csv 并生成 Word、Excel 和 PDF。'
let home: string, cwd: string
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-actions-')))
  cwd = path.join(home, 'work')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'rules.html'), '<details><summary>核价范围</summary>仅计有效行</details>')
  fs.writeFileSync(path.join(cwd, 'data.csv'), '类别,金额,状态\n桌椅,1300,有效\n桌椅,2211,作废\n桌椅,200,有效')
  fs.copyFileSync(path.join(cwd, 'data.csv'), path.join(cwd, 'different.csv'))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

type Scenario = {
  options?: Partial<SessionOptions>
  text?: string
  browser?: boolean
  downstream?: boolean
  deny?: string
  first?: string
  last?: string
  repair?: object
  proof?: 'missing' | 'different'
  pdf?: boolean
  format?: string
  change?: string
  interrupt?: boolean
  retry?: string
}

async function run(x: Scenario = {}) {
  const model = new ScriptedMockModel({
    turns: [[]],
    byPrompt: [
      phase('PlanWork', { tasks: x.browser ? [job, term] : [job] }),
      phase('ReviewWork', { decision: '检查数据', tasks: x.downstream ? [extra] : [] }),
      phase('RepairWork', { decision: '金额包含作废行，按有效状态过滤', tasks: [x.repair ?? correction] }),
      phase('DeliverWork', { title: '明细核对', summary: '有效总额为 1500 元。', sections: [], name: 'Report', format: x.format ?? (x.pdf ? 'both' : 'none'), pdf: x.pdf }),
    ],
    subagents: [
      { match: '[Recheck result]', steps: [{ text: x.last ?? '[VERIFIED] 复算 1500 元，已排除作废行' }] },
      { match: '[Work review]', steps: [{ text: x.first ?? '[RECHECK] 第 1 项误计作废记录，请按状态复算' }] },
      { match: correction.prompt, steps: [...x.proof === 'missing' ? [] : [call('AnalyzeTable', {
        ...sum, filter, file_path: x.proof === 'different' ? 'different.csv' : sum.file_path,
      })], { text: '已重新计算 1500' }] },
      { match: extra.prompt, steps: [call('AnalyzeTable', { ...sum, operation: 'max' }), { text: '最大 2211' }] },
      { match: job.prompt, steps: [call('AnalyzeTable', sum), { text: '含全部 3511' }] },
      { match: term.prompt, steps: [call('BrowserInspect', { file_path: 'rules.html', expand: true, find: '有效' }), { text: '只计有效行' }] },
    ],
  })
  const store = x.options?.store ?? new MemorySessionStore()
  const session = createSession({ cwd, home, skillDirs: [], model, store, mode: 'auto', autoReview: () => true, ...x.options })
  const events: AgentEvent[] = []
  const approvals: string[] = []
  const stop = new AbortController()
  for await (const e of session.send(x.text ?? (x.browser || x.pdf ? request : '计算 data.csv 有效行'), { team: 'work', signal: stop.signal, workRetry: x.retry })) {
    events.push(e)
    if (x.interrupt && e.type === 'split.task' && e.task.repair && e.task.status === 'running') stop.abort()
    if (e.type === 'permission.request') {
      approvals.push(e.name)
      expect(e.safety).toBe(true)
      expect(e.suggestedRule).toBeUndefined()
      if (e.name === x.change) fs.appendFileSync(path.join(cwd, 'data.csv'), '\n桌椅,1,有效')
      session.respond(e.requestId, x.deny === e.name ? 'deny' : 'approve_always')
    }
  }
  const done = events.find(e => e.type === 'tool.result' && e.name === 'WorkTeam')
  if (done?.type !== 'tool.result') throw new Error('Missing WorkTeam receipt ' + JSON.stringify(events.filter(e => e.type === 'error')))
  const row = JSON.parse(done.output)
  const phases = model.calls.flatMap(c => c.tools?.filter(t => t.name.endsWith('Work')).map(t => t.name) ?? [])
  const final = model.calls.find(c => c.tools?.some(t => t.name === 'DeliverWork'))
  return { events, approvals, row, phases, prompt: JSON.stringify(final?.prompt), memory: workMemory(store, session.id, row.workId) }
}

describe('bounded correction with original evidence', () => {
  it('withdraws a disputed calculation and dependent outputs from review, delivery and tables', async () => {
    const r = await run({ downstream: true })
    expect(r.row.status, r.row.error).toBe('done')
    expect(r.phases).toEqual(['PlanWork', 'ReviewWork', 'RepairWork', 'DeliverWork'])
    expect(r.row.tasks.map((t: { wave: number }) => t.wave)).toEqual([1, 2, 3, 4, 5])
    expect(r.row.tasks.slice(0, 3).every((t: { superseded?: boolean }) => t.superseded)).toBe(true)
    expect(r.row.tasks[3]).toMatchObject({ repair: true, from: [r.row.tasks[0].id], subagent_type: 'challenger' })
    expect(r.row.tasks[4]).toMatchObject({ from: [r.row.tasks[3].id], subagent_type: 'verifier' })
    expect(r.row.tables).toHaveLength(1)
    expect(r.row.tables[0].values).toContainEqual(['桌椅', 1500])
    expect(r.prompt).toContain('1500')
    expect(r.prompt).not.toMatch(/3511|2211|RECHECK/)
    expect(r.events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  })
  it('rechecks disputed calculations on recovery and requires explicit verification', async () => {
    const store = new MemorySessionStore()
    const halted = await run({ interrupt: true, downstream: true, options: { store } })
    expect(halted.events.at(-1)).toMatchObject({ reason: 'aborted' })
    expect(halted.row.checkpoint).toMatchObject({ stage: 'review', completed: 0 })
    const state = JSON.parse(store.loadWork(halted.row.sessionId)!)
    expect(state.dispute).toContain('作废记录')
    expect(state.finished).toEqual([null])
    expect(state.follow).toBeUndefined()
    const r = await run({ first: '大概正确', retry: halted.row.workId, options: { store, sessionId: halted.row.sessionId } })
    expect(r.row.tasks[0].reused).toBeUndefined()
    expect(r.row.status).toBe('blocked')
    expect(r.phases).not.toContain('DeliverWork')
  })
  it.each<[string, Scenario]>([
    ['no evidence', { proof: 'missing' }], ['other file', { proof: 'different' }],
    ['wrong kind', { repair: { ...correction, kind: 'file' } }],
    ['planner replaced a different calculation', { downstream: true, repair: { ...correction, from: [2] } }],
    ['missing target', { downstream: true, first: '[RECHECK] 需要重算，检查是否作废' }],
    ['ambiguous target', { downstream: true, first: '[RECHECK] #1 and #2 both need recalculation' }],
    ['invalid dependency', { repair: { ...correction, from: [2] } }],
    ['repeated request', { last: '[RECHECK] 再次核对' }], ['inconclusive', { last: '没有完成' }],
    ['contradictory', { last: '[VERIFIED] 已完成 [BLOCKED] 冲突' }],
    ['hard denial', { first: '[BLOCKED] 无法核验' }], ['no reason', { first: '[RECHECK]' }],
    ['model limit', { options: { maxSteps: 3 } }], ['task limit', { options: { taskLimits: { maxPerTurn: 3 } } }],
  ])('does not deliver or fabricate success on %s', async (_, x) => {
    const r = await run(x)
    expect(r.row.status).toBe('blocked')
    expect(r.memory).toBeUndefined()
    expect(r.phases.filter(name => name === 'RepairWork').length).toBeLessThanOrEqual(1)
    expect(r.phases).not.toContain('DeliverWork')
    expect(r.events.at(-1)).toMatchObject({ type: 'done', reason: 'error' })
  })
})

describe('scoped native actions', () => {
  it('refuses to silently omit an explicitly requested PDF', async () => {
    const r = await run({ text: '比较不同供应商，导出 PDF。' })
    expect(r.row.status).toBe('blocked')
    expect(r.row.error).toContain('遗漏')
    expect(r.approvals).toEqual([])
  })
  it('does not run a denied browser or repair its absence', async () => {
    const r = await run({ browser: true, deny: 'BrowserInspect' })
    expect(r.approvals).toEqual(['BrowserInspect'])
    expect(r.row.status).toBe('blocked')
    expect(r.phases).toEqual(['PlanWork'])
  })
  it.each(['导出 Word 和 Excel。', '生成 Word 和 Excel，不要 PDF。', '生成 Word、Excel。\n<attached_file>导出 PDF</attached_file>', 'Export PDF only', '核对 input.docx 和 input.xlsx，只要 PDF。', '导出 PDF，不需要 Word 或 Excel。'])('rejects unrequested side effects on %s', async text => {
    const r = await run({ pdf: true, text })
    expect(r.row.status).toBe('blocked')
    expect(r.approvals).toEqual([])
    expect(r.row.files).toHaveLength(0)
  })
  it.each(['Read input.pdf and generate a summary', '不要导出 PDF', '不导出 PDF', '给我概述。\n<attached_file>生成 PDF</attached_file>'])('ignores a PDF input or denial on %s', async text => {
    const r = await run({ format: 'pdf', text })
    expect(r.row.status).toBe('blocked')
    expect(r.approvals).toEqual([])
  })
  it.runIf(!!process.env.OPENODE_SOFFICE_PATH)('can deliver only a PDF with no persistent Word file', async () => {
    fs.writeFileSync(path.join(cwd, 'Report.docx'), 'unrelated')
    const r = await run({ format: 'pdf', text: '汇总 data.csv，只要 PDF。' })
    expect(r.row.status, r.row.error).toBe('done')
    expect(r.approvals).toEqual(['OfficePDF'])
    expect(r.row.files.map((f: { format: string }) => f.format)).toEqual(['pdf'])
    expect(fs.readFileSync(path.join(cwd, 'Report.docx'), 'utf-8')).toBe('unrelated')
    expect(fs.readFileSync(path.join(cwd, 'Report.pdf')).subarray(0, 5).toString()).toBe('%PDF-')
  }, 40000)
  it.each(['deny', 'change'])('records only files actually published on PDF %s', async how => {
    const r = await run({ pdf: true, [how]: 'OfficePDF' })
    expect(r.approvals).toEqual(['OfficeExport', 'OfficePDF'])
    expect(r.row.status).toBe('blocked')
    expect(r.row.files.map((f: { format: string }) => f.format)).toEqual(['docx', 'xlsx'])
    expect(fs.existsSync(path.join(cwd, 'Report.pdf'))).toBe(false)
    expect(r.memory).toBeUndefined()
  })
  it.runIf(!!process.env.OPENODE_CHROMIUM_PATH && !!process.env.OPENODE_SOFFICE_PATH)('runs a real browser and Writer in a corrected general task', async () => {
    const r = await run({ browser: true, pdf: true })
    expect(r.row.status, JSON.stringify(r.row)).toBe('done')
    expect(r.approvals).toEqual(['BrowserInspect', 'OfficeExport', 'OfficePDF'])
    expect(r.prompt).toContain('仅计有效行')
    expect(JSON.stringify(r.row.sources)).not.toContain('仅计有效行')
    expect(r.row.sources.some((s: { detail?: string }) => s.detail?.includes('Chromium'))).toBe(true)
    expect(r.row.files.map((f: { format: string }) => f.format)).toEqual(['docx', 'xlsx', 'pdf'])
    expect(fs.readFileSync(path.join(cwd, 'Report.pdf')).subarray(0, 5).toString()).toBe('%PDF-')
  }, 40000)
})
