import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type MockStep, type SessionOptions } from '../src'
import { workLessons } from '../src/engine/work-learning'
import { excelSheet } from '../src/tools/work-document-sheet'
import { generateQuotaCheck, verifyStockFile } from '../scripts/work-field'
import { reportXlsx } from '../src/tools/work-office-report'

const call = (name: string, input: Record<string, unknown>): MockStep => ({ toolCalls: [{ name, input }] })
const source = { kind: 'file', description: '读要求', prompt: 'check note' }
const totals = { kind: 'table', description: '算金额', prompt: 'compute cost' }
const browser = { kind: 'browser', description: '查看邮费', prompt: 'check freight' }
const follow = { kind: 'file', description: '查库存', prompt: 'check supply', from: [2] }
const final = { kind: 'file', description: '查交货', prompt: 'check lead time', from: [3] }
const inspect = (file_path: string) => call('Read', { file_path })
const query = {
  file_path: 'prices.csv', value: '金额', groupBy: '供应商', operation: 'sum',
  filter: { column: '状态', op: 'eq', value: '有效' },
}
const preview = call('AnalyzeTable', { file_path: query.file_path })
const sum = call('AnalyzeTable', query)
const invalid = call('AnalyzeTable', { ...query, value: '价格' })
const show = call('BrowserInspect', {
  file_path: 'fee.html', table: 1, expandTitle: '运费', operation: 'sum', value: '费用', groupBy: '供应商',
})
const ok = { text: '[VERIFIED] 资料已复核' }
let cwd: string
beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-journey-')))
  for (const [file, content] of Object.entries({
    'brief.txt': '只计有效行', 'stock.txt': '只查A', 'days.txt': '两天',
    'prices.csv': '供应商,金额,状态\nA,30,有效\nB,49,有效\nA,100,作废',
    'other.csv': '供应商,金额,状态\nC,2,有效\nD,3,有效',
    'fee.html': '<details><summary>其他</summary>忽略运费</details><details><summary>运费</summary>' +
      '<table><tr><th>供应商</th><th>费用</th></tr><tr><td>A</td><td>5</td></tr><tr><td>B</td><td>6</td></tr></table></details>',
  })) fs.writeFileSync(path.join(cwd, file), content)
})
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))

type Scenario = {
  options?: Partial<SessionOptions>
  retry?: string; text?: string; issue?: MockStep[]; retrySteps?: MockStep[]; tasks?: object[]
  reviews?: { tasks: object[]; reassess?: boolean }[]
  dispute?: boolean; stop?: boolean; change?: boolean; deny?: boolean; noFiles?: boolean; inspect?: MockStep[]
}
async function run(o: Scenario = {}) {
  const decisions = o.reviews ?? [{ tasks: [] }]
  const model = new ScriptedMockModel({
    turns: [[]],
    byPrompt: [
      { match: '"phase":"PlanWork"', steps: [call('PlanWork', { tasks: o.tasks ?? [source, totals] })] },
      ...decisions.map((d, i) => ({ match: '"phase":"ReviewWork","round":' + (i + 1),
        steps: [call('ReviewWork', { decision: '根据已取得的资料调整', ...d })] })),
      { match: '"phase":"RepairWork"', steps: [call('RepairWork', {
        decision: '核对状态限制', tasks: [{ ...source, description: '重查要求', from: [1] }],
      })] },
      { match: '"phase":"DeliverWork"', steps: [call('DeliverWork', {
        title: '交付检查', summary: '核对结束', name: 'Result', format: o.noFiles ? 'none' : 'xlsx', sections: [],
      })] },
    ],
    subagents: [
      { match: '[Recheck result]', steps: [ok] },
      { match: '[Work review]', steps: [o.dispute ? { text: '[RECHECK] #1 请再次核对状态限制' } : ok] },
      { match: '[Recover table]', steps: [...(o.retrySteps ?? [preview, sum]), { text: '按金额列重算' }] },
      { match: source.prompt, steps: [inspect('brief.txt'), { text: '只计有效行' }] },
      { match: totals.prompt, steps: [...(o.issue ?? [sum]), { text: o.issue ? '未核查的结论' : 'A30 B49' }] },
      { match: follow.prompt, steps: [inspect('stock.txt'), { text: 'A 缺货' }] },
      { match: final.prompt, steps: [inspect('days.txt'), { text: 'A 两天补货' }] },
      { match: browser.prompt, steps: [...(o.inspect ?? [show]), { text: '两家运费' }] },
    ],
  })
  const store = o.options?.store ?? new MemorySessionStore()
  const session = createSession({ cwd, home: cwd, skillDirs: [], store, model, mode: 'auto', autoReview: () => true, ...o.options })
  const events: AgentEvent[] = []
  const abort = new AbortController()
  const approvals: string[] = []
  for await (const e of session.send(o.text ?? '按要求核对报价并生成带柱状图的 Excel', { team: 'work', workRetry: o.retry, signal: abort.signal })) {
    events.push(e)
    if (e.type === 'permission.request') {
      approvals.push(e.name)
      session.respond(e.requestId, o.deny ? 'deny' : 'approve')
    }
    if (o.stop && e.type === 'split.task' && e.task.workKind === 'review') abort.abort()
    if (o.change && e.type === 'tool.result' && e.name === 'AnalyzeTable' && e.isError)
      fs.appendFileSync(path.join(cwd, 'prices.csv'), '\nA,500,有效')
  }
  const done = events.find(e => e.type === 'tool.result' && e.name === 'WorkTeam')
  if (!done || done.type !== 'tool.result') throw new Error('WorkTeam missing')
  const row = JSON.parse(done.output)
  const calls = model.calls.filter(c => c.tools?.some(t => t.name === 'ReviewWork'))
  const draft = model.calls.find(c => c.tools?.some(t => t.name === 'DeliverWork'))
  return { row, calls, events, store, approvals, draft: JSON.stringify(draft?.prompt ?? []), sid: session.id }
}
const links = [{ tasks: [follow], reassess: true }, { tasks: [final] }]
const excel = () => fs.readFileSync(path.join(cwd, 'Result.xlsx'))

describe('successive decisions from actual handoffs', () => {
  it('schedules deeper investigation only after the new data, then verifies the whole chain', async () => {
    const { row, calls, draft } = await run({ reviews: links })
    expect(row.status, row.error).toBe('done')
    expect(calls).toHaveLength(2)
    expect(JSON.stringify(calls[0]?.prompt)).not.toContain('A 缺货')
    expect(JSON.stringify(calls[1]?.prompt)).toContain('A 缺货')
    expect(row.tasks[3].from).toEqual([row.tasks[2].id])
    expect(row.tasks[4]).toMatchObject({ wave: 4, workKind: 'review', status: 'done' })
    expect(draft).toContain('A 两天补货')
    expect(excel().includes('xl/charts/')).toBe(true)
  })
  it.each(['loop', 'unrelated', 'future', 'empty', 'unchanged', 'budget'])('blocks invalid or excessive followups (%s)', async kind => {
    const extra = { ...final, from: [kind === 'future' ? 4 : 1] }
    const reviews = kind === 'empty' ? [{ tasks: [], reassess: true }]
      : kind === 'loop' ? [links[0]!, { tasks: [final], reassess: true }, { tasks: [{ ...source, description: '继续', from: [4] }], reassess: true }]
        : kind === 'budget' ? links : [links[0]!, { tasks: [kind === 'unchanged' ? { ...final, description: follow.description } : extra] }]
    const { row, approvals } = await run({ reviews, options: kind === 'budget' ? { maxSteps: 3 } : {} })
    expect(row.status).toBe('blocked')
    expect(approvals).toEqual([])
    expect(row.files).toEqual([])
  })
  it.each([false, true])('replays a checkpoint without stale downstream plans (change=%s)', async change => {
    const first = await run({ reviews: links, stop: true })
    expect(first.row.checkpoint).toMatchObject({ total: 5, completed: 4 })
    const state = JSON.parse(first.store.loadWork!(first.sid)!)
    expect(state.further).toHaveLength(1)
    if (change) fs.appendFileSync(path.join(cwd, 'stock.txt'), '库存已变')
    const { row, calls } = await run({ reviews: links, retry: first.row.workId, options: { store: first.store, sessionId: first.sid } })
    expect(row.status, row.error).toBe('done')
    expect(calls).toHaveLength(change ? 1 : 0)
    expect(row.tasks.filter((t: { reused?: boolean }) => t.reused)).toHaveLength(change ? 2 : 4)
    expect(row.tasks[3].reused).toBe(change ? undefined : true)
  })
})

describe('a single host-directed header recovery', () => {
  it('keeps a later verified lesson eligible without learning the original column error', async () => {
    const { row, store, sid } = await run({ issue: [invalid], dispute: true, options: { memory: true, experience: true } })
    expect(row.status, row.error).toBe('done')
    expect(workLessons(store, sid, true).items).toMatchObject([{ status: 'candidate', text: '#1 请再次核对状态限制' }])
  })
  it('retains good work, limits the preview to header names and exports the verified replacement', async () => {
    const { row, events, calls, draft } = await run({ issue: [invalid] })
    expect(row.status, row.error).toBe('done')
    expect(row.tasks[1]).toMatchObject({ status: 'failed', superseded: true })
    expect(row.tasks[2]).toMatchObject({ recoveredFrom: row.tasks[1].id, status: 'done', wave: 2 })
    expect(row.tasks[3].from).toEqual([row.tasks[0].id, row.tasks[2].id])
    expect(events.filter(e => e.type === 'tool.result' && e.name === 'Read')).toHaveLength(1)
    expect(events.some(e => e.type === 'tool.result' && e.output === JSON.stringify({ columns: ['供应商', '金额', '状态'] }))).toBe(true)
    expect(JSON.stringify(calls[0]?.prompt) + draft).not.toContain('未核查的结论')
    expect(excelSheet(excel(), '数据表 1').rows.slice(1)).toEqual([['A', '30'], ['B', '49']])
    expect(row.tables).toHaveLength(1)
  })
  it('leaves a self-corrected calculation with its original agent', async () => {
    const { row } = await run({ issue: [invalid, sum] })
    expect(row.status).toBe('done')
    expect(row.tasks).toHaveLength(3)
    expect(row.tasks[1].superseded).toBeUndefined()
  })
  it.each(['query', 'filter', 'drop', 'switch', 'repeat', 'fake', 'preview', 'changed', 'permission', 'limit', 'noHeader'])('stops safely for %s', async kind => {
    const revised = call('AnalyzeTable', { ...query, ...({
      query: { operation: 'mean' }, filter: { filter: { ...query.filter, value: '作废' } }, drop: { filter: undefined },
      switch: { file_path: 'other.csv' }, repeat: { value: '价格' },
    } as Record<string, object>)[kind] })
    const retrySteps = kind === 'fake' ? [] : kind === 'preview' ? [preview] : kind === 'noHeader' ? [sum] : [preview, revised]
    const { row, approvals } = await run({ issue: [invalid], retrySteps, change: kind === 'changed',
      options: kind === 'permission' ? { rules: { deny: ['Read(prices.csv)'] } } : kind === 'limit' ? { taskLimits: { maxPerTurn: 3 } } : {} })
    expect(row.status, JSON.stringify(row.tasks)).toBe('blocked')
    expect(row.tasks.filter((t: { recoveredFrom?: string }) => t.recoveredFrom).length).toBeLessThanOrEqual(1)
    if (['changed', 'limit', 'permission'].includes(kind)) expect(row.tasks).toHaveLength(2)
    expect(approvals).not.toContain('OfficeExport')
    expect(row.files).toEqual([])
  })
})

describe('browser to workbook', () => {
  it.runIf(!!process.env.OPENODE_CHROMIUM_PATH)('passes actual visible cells through review into a chart with the original digest', async () => {
    const { row, draft, approvals } = await run({ tasks: [browser], text: '只展开 fee.html 的运费，按供应商汇总，导出带图表的 Excel' })
    expect(row.status, row.error).toBe('done')
    expect(approvals).toEqual(['BrowserInspect', 'OfficeExport'])
    expect(row.tables[0].values).toEqual([['A', 5], ['B', 6]])
    expect(draft).not.toContain('忽略运费')
    expect(draft).toContain(row.sources[0].digest)
    expect(excelSheet(excel(), '数据表 1').rows[2]).toEqual(['B', '6'])
    expect(excel().includes('xl/charts/')).toBe(true)
  }, 20000)
  it.runIf(!!process.env.OPENODE_CHROMIUM_PATH)('cannot turn a successful page read into proof of a failed calculation', async () => {
    const inspect = [
      call('BrowserInspect', { file_path: 'fee.html' }),
      call('BrowserInspect', { file_path: 'fee.html', table: 1, expandTitle: '运费', operation: 'sum', value: '错误' }),
    ]
    const r = await run({ tasks: [browser], inspect, text: '计算 fee.html 运费，生成 Excel' })
    expect(r.approvals).toEqual(['BrowserInspect', 'BrowserInspect'])
    expect(r.row.error).toContain('网页表格未能核算')
    expect(r.row.files).toEqual([])
  }, 20000)
  it.each(['导出 Excel，不需要图表', '导出 Excel\n<attached_file>生成带柱状图的 Excel</attached_file>'])('omits charts when not requested in the message %s', async text => {
    const { row } = await run({ text })
    expect(row.status, row.error).toBe('done')
    expect(excel().includes('xl/charts/')).toBe(false)
  })
  it('selects both chart-backed tables even with an earlier non-chartable preview', async () => {
    const sample = generateQuotaCheck()
    expect(sample.valid.filter(([, qty], i) => qty > sample.caps[i]![1])).toEqual([sample.winner])
    expect(sample.excess).toBeGreaterThan(0)
    const common = { path: 'stock.csv', summary: '合计', columns: ['工区', '金额'] }
    const input = {
      title: '盘点', summary: '本月', sources: [], sections: [],
      tables: [
        { ...common, values: [['未分组', '预览']] },
        { ...common, values: sample.valid.map(pair => [...pair]) },
        { ...common, values: sample.caps.map(pair => [...pair]) },
      ],
    }
    expect(await verifyStockFile('盘点.xlsx', reportXlsx(input), sample.valid, true)).toBe(false)
    for (const expected of [sample.valid, sample.caps])
      expect(await verifyStockFile('盘点.xlsx', reportXlsx({ ...input, chart: true }), expected, true)).toBe(true)
  })
  it('rejects a delivery plan that omits the requested charts', async () => {
    const { row, approvals } = await run({ noFiles: true })
    expect(row.status).toBe('blocked')
    expect(approvals).toEqual([])
  })
})
