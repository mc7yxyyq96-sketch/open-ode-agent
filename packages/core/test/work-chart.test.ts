import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolContext } from '../src/tools/types'
import { officeParts } from '../src/tools/work-document-package'
import { excelSheet } from '../src/tools/work-document-sheet'
import { createWorkOffice, type OfficePayload, type OfficeReceipt } from '../src/tools/work-office'
import { reportXlsx } from '../src/tools/work-office-report'
import { createWorkTable } from '../src/tools/work-table'

const sample = (): OfficePayload => ({
  title: '采购报价', chart: true, summary: '比较供应商报价。', sections: [], sources: [],
  tables: [{ columns: ['供应商', 'sum(金额)'], values: [['林海', 16000], ['景云', 15580], ['松涛', 16440]], summary: '结果 3/3', path: '报价.csv' }],
})
const input = { format: 'xlsx', name: 'Report' } as const
let ctx: ToolContext
let receipts: OfficeReceipt[]
beforeEach(async () => {
  ctx = { cwd: await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ode-chart-'))), readFiles: new Set() }
  receipts = []
})
afterEach(async () => { await fs.rm(ctx.cwd, { recursive: true, force: true }) })

// Use the same resource and active-content checks as a subsequent task.
function chartInfo(bytes: Buffer, index: number) {
  const parts = officeParts(bytes, 'xl/workbook.xml')
  const refs: string[] = [], points: string[] = []
  let kind = '', min = '', max = '', field = ''
  parts.read('xl/charts/chart' + index + '.xml', 'chartSpace', {
    open(name, attrs) {
      if (name === 'barDir') kind = attrs.val
      if (name === 'min') min = attrs.val
      if (name === 'max') max = attrs.val
      field = name
    },
    text(s) {
      if (field === 'f') refs.push(s)
      if (field === 'v') points.push(s)
    },
    close() { field = '' },
  })
  return { refs, points, kind, min, max }
}

describe('editable Excel chart delivery', () => {
  it('publishes a chart with a zero baseline and a range backed by the reviewed numeric cells', async () => {
    const report = sample()
    const tool = createWorkOffice(report, r => receipts.push(r))
    expect(await tool.preview!(input, ctx)).toContain('Excel 包含 1 张可编辑图表')
    report.tables[0].values[0][1] = 99999
    const result = await tool.execute(input, ctx)
    expect(result.isError).toBeFalsy()
    const bytes = await fs.readFile(path.join(ctx.cwd, 'Report.xlsx'))
    expect(receipts).toMatchObject([{ format: 'xlsx', digest: createHash('sha256').update(bytes).digest('hex') }])
    expect(chartInfo(bytes, 1)).toEqual({
      kind: 'col', min: '0', max: '',
      refs: ["'数据表 1'!$B$1", "'数据表 1'!$B$1", "'数据表 1'!$A$2:$A$4", "'数据表 1'!$B$2:$B$4"],
      points: ['sum(金额)', 'sum(金额)', '林海', '景云', '松涛', '16000', '15580', '16440'],
    })
    const read = excelSheet(bytes, '数据表 1')
    expect(read.rows).toEqual([['供应商', 'sum(金额)'], ['林海', '16000'], ['景云', '15580'], ['松涛', '16440']])
    const recalc = await createWorkTable(() => {}).execute({
      file_path: 'Report.xlsx', sheet: '数据表 1', operation: 'sum', value: 'sum(金额)',
    }, ctx)
    expect(JSON.parse(recalc.output).values).toEqual([[48020]])
  })

  it('keeps labels and column names literal even when they resemble formulas or XML', () => {
    const report = sample()
    report.title = 'Comparison'
    report.summary = 'Audited figures'
    const t = report.tables[0]
    t.columns = ['Region', '=HYPERLINK("https://example.org")']
    t.values = [['</c:v><c:f>ATTACK()</c:f>', -23.5], ['=A1', -22], ['@unsafe', 0]]
    const bytes = reportXlsx(report)
    const c = chartInfo(bytes, 1)
    expect(c.kind).toBe('bar')
    expect(c.max).toBe('0')
    expect(c.min).toBe('')
    expect(c.refs).toEqual(["'Data 1'!$B$1", "'Data 1'!$B$1", "'Data 1'!$A$2:$A$4", "'Data 1'!$B$2:$B$4"])
    expect(c.points.slice(0, 5)).toEqual([t.columns[1], t.columns[1], ...t.values.map(r => r[0])])
    expect(excelSheet(bytes, 'Data 1').rows).toEqual([t.columns, ...t.values.map(row => row.map(String))])
  })

  it('attaches to the correct sheets and excludes non-numeric previews', () => {
    const report = sample()
    const group = report.tables[0]
    report.tables = [
      { ...group, values: [['甲', '5'], ['乙', '6']] }, group,
      { ...group, values: Array.from({ length: 20 }, (_, i) => ['类别-' + i, i - 2]) },
    ]
    const bytes = reportXlsx(report)
    const parts = officeParts(bytes, 'xl/workbook.xml')
    for (const folder of ['charts/chart', 'drawings/drawing']) {
      expect(parts.has('xl/' + folder + '1.xml')).toBe(false)
      expect(parts.has('xl/' + folder + '2.xml')).toBe(true)
      expect(parts.has('xl/' + folder + '3.xml')).toBe(true)
    }
    expect(parts.has('xl/worksheets/_rels/sheet2.xml.rels')).toBe(false)
    expect(parts.has('xl/worksheets/_rels/sheet3.xml.rels')).toBe(true)
    expect(parts.has('xl/drawings/_rels/drawing2.xml.rels')).toBe(true)
    expect(chartInfo(bytes, 2).refs).toContain("'数据表 2'!$B$2:$B$4")
    expect(chartInfo(bytes, 3)).toMatchObject({ kind: 'bar', min: '', max: '' })
    expect(chartInfo(bytes, 3).refs).toContain("'数据表 3'!$A$2:$A$21")
  })

  it.each(['empty', 'wide', 'sparse', 'long', 'truncated', 'null', 'duplicate', 'text', 'many'])('rejects %s data before writing either document', async kind => {
    const report = sample()
    const t = report.tables[0]
    if (kind === 'empty') report.tables = []
    if (kind === 'wide') { t.columns.push('Extra'); for (const r of t.values) r.push('text') }
    if (kind === 'sparse') t.values.length = 1
    if (kind === 'long') t.values[0][0] = '客户'.repeat(11)
    if (kind === 'truncated') t.summary = 'sum(金额) · 结果已截断 3/8'
    if (kind === 'null') t.values[0][1] = null
    if (kind === 'duplicate') t.values[0][0] = t.values[1][0]
    if (kind === 'text') t.values[0][1] = '100.00'
    if (kind === 'many') t.values = Array.from({ length: 21 }, (_, i) => ['n-' + i, i])
    const tool = createWorkOffice(report, r => receipts.push(r))
    const result = await tool.execute({ ...input, format: 'both' }, ctx)
    expect(result.isError).toBe(true)
    expect(result.output).toContain('Excel 图表')
    expect(await fs.readdir(ctx.cwd)).toEqual([])
    expect(receipts).toEqual([])
  })

  it('does not let the model opt into a chart or replace an Excel request with Word only', async () => {
    const report = sample()
    const tool = createWorkOffice(report, r => receipts.push(r))
    expect((await tool.execute({ ...input, format: 'docx' }, ctx)).isError).toBe(true)
    delete report.chart
    const plain = createWorkOffice(report, r => receipts.push(r))
    expect(plain.inputSchema.safeParse({ ...input, chart: true }).success).toBe(false)
    const bytes = reportXlsx(report)
    expect(bytes.equals(reportXlsx({ ...report, chart: false }))).toBe(true)
    expect(officeParts(bytes, 'xl/workbook.xml').has('xl/charts/chart1.xml')).toBe(false)
    expect(await fs.readdir(ctx.cwd)).toEqual([])
  })
})
