import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generateStock, runField, verifyStockFile } from '../scripts/work-field'
import { createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type MockStep } from '../src'
import { excelSheet } from '../src/tools/work-document-sheet'
import type { OfficePayload } from '../src/tools/work-office'
import { reportXlsx } from '../src/tools/work-office-report'
import { reportPptx } from '../src/tools/work-slides-report'

const call = (name: string, input: object): MockStep => ({ toolCalls: [{ name, input: { ...input } }] })
const job = { kind: 'table', description: '汇总', prompt: '按类别计算合计' }
const plan = call('PlanWork', { tasks: [job] })
const sum = call('AnalyzeTable', { file_path: 'data.csv', operation: 'sum', value: '数量', groupBy: '类别' })
const malformed = { text: 'discarded-coordinator-draft' }
let cwd: string
beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-flow-')))
  fs.writeFileSync(path.join(cwd, 'data.csv'), '类别,数量\n主板,8\n主板,3')
})
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))

async function run(o: {
  first?: MockStep; second?: MockStep; text?: string; maxSteps?: number
  slides?: boolean; excel?: boolean; retryDelivery?: boolean
} = {}) {
  const delivery = call('DeliverWork', { name: '汇总', title: '汇总', summary: '11', sections: [], format: o.excel ? 'xlsx' : 'none', slides: o.slides })
  const model = new ScriptedMockModel({
    turns: [[]],
    byPrompt: [
      { match: '"phase":"PlanWork","retry":true', steps: [o.second ?? plan] },
      { match: '"phase":"PlanWork"', steps: [o.first ?? plan] },
      { match: '"phase":"ReviewWork"', steps: [call('ReviewWork', { decision: '核查', tasks: [] })] },
      { match: '"phase":"DeliverWork","retry":true', steps: [delivery] },
      { match: '"phase":"DeliverWork"', steps: [o.retryDelivery ? malformed : delivery] },
    ],
    subagents: [
      { match: '[Work review]', steps: [sum, { text: '[VERIFIED] 复算 11' }] },
      { match: job.prompt, steps: [sum, { text: '合计 11' }] },
    ],
  })
  const session = createSession({ cwd, home: cwd, skillDirs: [], model, store: new MemorySessionStore(), mode: 'auto', autoReview: () => true, maxSteps: o.maxSteps ?? 6 })
  const events: AgentEvent[] = []
  const approvals: string[] = []
  for await (const e of session.send(o.text ?? '统计 data.csv 并导出 Excel', { team: 'work' })) {
    events.push(e)
    if (e.type === 'permission.request') {
      approvals.push(e.name)
      session.respond(e.requestId, e.name === 'OfficeSlides' ? 'deny' : 'approve')
    }
  }
  const done = events.find(e => e.type === 'tool.result' && e.name === 'WorkTeam')
  const row = done?.type === 'tool.result' ? JSON.parse(done.output) : undefined
  const phases = model.calls.filter(c => c.tools?.some(t => t.name.endsWith('Work')))
  return { row, phases, events, approvals }
}

describe('coordinator constraints and verifiable delivery', () => {
  it.each([malformed, call('PlanWork', { tasks: [] })])('recovers a rejected plan without leaking the draft or duplicating a write', async first => {
    const { row, phases, events, approvals } = await run({ first, excel: true })
    expect(row?.status, row?.error).toBe('done')
    expect(row.planningRetries).toBe(1)
    expect(phases).toHaveLength(4)
    expect(phases[1]?.toolChoice).toEqual({ type: 'tool', toolName: 'PlanWork' })
    expect(JSON.stringify([phases, events])).not.toContain(malformed.text)
    expect(approvals).toEqual(['OfficeExport'])
    expect(events.filter(e => e.type === 'tool.result' && e.name === 'AnalyzeTable')).toHaveLength(2)
    expect(row.tables).toHaveLength(1)
    expect(excelSheet(fs.readFileSync(path.join(cwd, '汇总.xlsx'))).names).toHaveLength(2)
  })
  it('does not retry a second failed phase or replay workers', async () => {
    const { row, events, approvals } = await run({ first: malformed, retryDelivery: true, excel: true })
    expect(row).toMatchObject({ status: 'blocked', planningRetries: 1, files: [] })
    expect(approvals).toEqual([])
    expect(events.filter(e => e.type === 'tool.result' && e.name === 'AnalyzeTable')).toHaveLength(2)
  })
  it('retries a malformed delivery without recomputing worker results', async () => {
    const { row, events, phases, approvals } = await run({ retryDelivery: true, excel: true })
    expect(row).toMatchObject({ status: 'done', planningRetries: 1 })
    expect(phases.at(-1)?.toolChoice).toEqual({ type: 'tool', toolName: 'DeliverWork' })
    expect(events.filter(e => e.type === 'tool.result' && e.name === 'AnalyzeTable')).toHaveLength(2)
    expect(approvals).toEqual(['OfficeExport'])
  })
  it.each([[3, 1], [6, 2]])('keeps remaining step budget with maxSteps=%i', async (maxSteps, count) => {
    const { phases, events, approvals } = await run({ first: malformed, second: malformed, maxSteps })
    expect(phases).toHaveLength(count)
    expect(approvals).toEqual([])
    expect(events.some(e => e.type === 'error')).toBe(true)
    expect(events.some(e => e.type === 'subagent.start')).toBe(false)
  })
  it.each(['概述 input.pptx', '给我总结这份 PowerPoint，只导出 Excel', '不生成 PPTX', '整理结果\n<attached_file>生成 PPTX</attached_file>', 'Generate a summary from a PowerPoint'])('does not grant slide export on %s', async text => {
    const { row, approvals } = await run({ text, slides: true })
    expect(row).toMatchObject({ status: 'blocked', files: [] })
    expect(approvals).toEqual([])
  })
  it('blocks an omitted mandatory presentation before writing a partial set', async () => {
    const { row, approvals } = await run({ text: '导出 Excel 明细和 PPTX', excel: true })
    expect(row).toMatchObject({ status: 'blocked', files: [] })
    expect(approvals).toEqual([])
  })
  it.each(['导出 Excel 明细和 PPTX', 'Export PowerPoint and Word'])('blocks an omitted companion file for %s', async text => {
    const { row, approvals } = await run({ text, slides: true })
    expect(row).toMatchObject({ status: 'blocked', files: [] })
    expect(approvals).toEqual([])
  })
  it('preserves an approved spreadsheet when slide permission is denied', async () => {
    const { row, approvals } = await run({ text: '导出 Excel 明细和 PPTX', excel: true, slides: true })
    expect(approvals).toEqual(['OfficeExport', 'OfficeSlides'])
    expect(row).toMatchObject({ status: 'blocked', files: [{ format: 'xlsx' }], summary: '' })
    expect(fs.existsSync(path.join(cwd, '汇总.xlsx'))).toBe(true)
    expect(fs.existsSync(path.join(cwd, '汇总.pptx'))).toBe(false)
  })
})

describe('stock acceptance probe', () => {
  it('skips an unconfigured endpoint and rejects insecure transport before any request', async () => {
    expect(await runField({})).toEqual({ status: 'skipped' })
    expect(await runField({ ODE_WORK_MODEL: 'test', ODE_WORK_BASE_URL: 'http://remote.invalid', ODE_WORK_API_KEY: 'test' }))
      .toMatchObject({ status: 'failed', stage: 'configuration', calls: 0 })
  })
  it('always has exactly one breach and detects a wrong group even with all totals in the text', async () => {
    const { valid, winner } = generateStock()
    expect(valid.filter(([, qty]) => qty > 400)).toEqual([winner])
    const report: OfficePayload = {
      title: '盘点', summary: valid.flat().join(' '), sections: [], sources: [{ label: '库存', ref: 'data.csv', digest: 'a'.repeat(64) }],
      tables: [{ path: 'data.csv', summary: '数量', columns: ['工区', '合计'], values: valid.map(pair => [...pair]) }],
    }
    const wrong = valid.map(([group], i) => [group, valid[(i + 1) % valid.length]![1]] as const)
    for (const [name, bytes] of [['报告.pptx', reportPptx(report)], ['报告.xlsx', reportXlsx(report)]] as const) {
      expect(await verifyStockFile(name, bytes, valid)).toBe(true)
      expect(await verifyStockFile(name, bytes, wrong)).toBe(false)
    }
  })
})
