import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../src/tools/types'
import { documentText } from '../src/tools/work-document'
import { officeParts } from '../src/tools/work-document-package'
import type { OfficePayload } from '../src/tools/work-office'
import { createWorkSlides, type SlideReceipt } from '../src/tools/work-slides'
import { reportPptx, SlideSizeError } from '../src/tools/work-slides-report'

const host = process.env.OPENODE_SOFFICE_PATH
const input = { name: '采购比价' }
const file = input.name + '.pptx'
const data = (): OfficePayload => ({
  title: '供应商对比', summary: '甲的报价便宜 400 元。', sections: [{ heading: '价格', body: '含税 & 运输' }],
  sources: [{ label: '报价', ref: 'data.csv', digest: 'a'.repeat(64) }],
  tables: [{ path: 'data.csv', summary: '总金额', columns: ['供应商', '金额'], values: [['甲', 1500], ['乙', 1900]] }],
})

describe('PowerPoint report', () => {
  it('uses widescreen dimensions and native tables and keeps all evidence inert', async () => {
    const report = data()
    const sample = '</a:t><a:hlinkClick/>'
    report.tables[0]!.values.push([sample, 0])
    const bytes = reportPptx(report)
    const { text, detail } = await documentText(file, bytes)
    expect(detail).toContain('共 4 张')
    for (const term of [sample, '含税 & 运输', '1900', '报价', 'data.csv', report.summary, 'a'.repeat(64)]) expect(text).toContain(term)
    const parts = officeParts(bytes, 'ppt/presentation.xml')
    let ratio = 0
    parts.read('ppt/presentation.xml', 'presentation', { open(tag, attrs) {
      if (tag === 'sldSz') ratio = Number(attrs.cx) / Number(attrs.cy)
    } })
    expect(ratio).toBe(16 / 9)
    const tags: string[] = []
    parts.read('ppt/slides/slide3.xml', 'sld', { open(tag) { tags.push(tag) } })
    expect(tags).toContain('tbl')
    expect(tags).not.toContain('hlinkClick')
    expect(tags.filter(t => t === 'tc')).toHaveLength(8)
  })

  it('paginates long text and rows with repeated headers and fails closed on oversized content', async () => {
    const report = data()
    report.title = 'Cost comparison'
    report.summary = 'Reviewed supplier prices. '.repeat(80) + 'End.'
    report.tables[0]!.values = Array.from({ length: 18 }, (_, i) => ['Supplier ' + i, 100 + i])
    const { text } = await documentText(file, reportPptx(report))
    expect(text).toContain('Overview · Continued')
    expect(text).toContain('End.')
    expect(text).toContain('Supplier 17')
    expect(text.match(/供应商/g)!.length).toBeGreaterThan(1)
    report.tables[0]!.values[0]![0] = '太长'.repeat(200)
    expect(() => reportPptx(report)).toThrow(SlideSizeError)
    report.tables = [{ columns: Array(9).fill('amount'), values: [], path: 'data.csv', summary: 'Total' }]
    expect(() => reportPptx(report)).toThrow(SlideSizeError)
  })
})

describe('Desktop OfficeSlides', () => {
  let root: string
  let ctx: ToolContext
  let target: string
  const receipts: SlideReceipt[] = []
  const collect = (r: SlideReceipt) => receipts.push(r)
  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ode-slides-test-')))
    ctx = { cwd: path.join(root, 'workspace'), readFiles: new Set() }
    await fs.mkdir(ctx.cwd)
    target = path.join(ctx.cwd, file)
    vi.stubEnv('OPENODE_SOFFICE_PATH', path.join(root, 'missing'))
    receipts.length = 0
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('binds one editable filename and the original report to the approval preview', async () => {
    const report = data()
    const tool = createWorkSlides(report, collect)
    report.title = 'Changed'
    expect(tool.source).toBe('work-desktop')
    expect(tool.subject(input, ctx)).toEqual({ kind: 'edit', tool: 'OfficeSlides', paths: [target] })
    const preview = await tool.preview!(input, ctx)
    for (const text of [file, 'LibreOffice Impress', '供应商对比', report.summary]) expect(preview).toContain(text)
    expect(tool.inputSchema.safeParse({ ...input, body: 'new' }).success).toBe(false)
    for (const name of ['../dir', file, 'CON', '/tmp/other', '--help', 'bad\\path']) {
      expect((await tool.execute({ name }, ctx)).isError).toBe(true)
    }
    expect(await fs.readdir(ctx.cwd)).toEqual([])
  })

  it('requires a renderer, current approval and permission to both write and verify the output', async () => {
    const tool = createWorkSlides(data(), collect)
    expect((await tool.execute(input, ctx)).output).toContain('未找到 LibreOffice')
    expect((await createWorkSlides(data(), collect, async () => false).execute(input, ctx)).output).toContain('已变更')
    ctx.readDenied = (p, op) => p === target && op === 'Read'
    expect((await tool.execute(input, ctx)).output).toContain('禁止')
    ctx.readDenied = undefined
    ctx.editDenied = p => p === target ? 'denied' : undefined
    expect((await tool.execute(input, ctx)).output).toContain('禁止')
    ctx.editDenied = undefined
    ctx.signal = AbortSignal.abort()
    expect((await tool.execute(input, ctx)).output).toContain('已取消')
    expect(await fs.readdir(ctx.cwd)).toEqual([])
    expect(receipts).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('rolls back if evidence changes during final verification', async () => {
    const exe = path.join(root, 'impress')
    await fs.writeFile(exe, '#!/bin/sh\nset -eu\ntest -f report.pptx\necho "%PDF-1.4" > report.pdf\necho "%%EOF" >> report.pdf\n', { mode: 0o700 })
    vi.stubEnv('OPENODE_SOFFICE_PATH', exe)
    const tool = createWorkSlides(data(), collect, async () => !(await fs.readdir(ctx.cwd)).includes(file))
    expect((await tool.execute(input, ctx)).output).toContain('已变更')
    expect(await fs.readdir(ctx.cwd)).toEqual([])
    expect(receipts).toEqual([])
  })

  it.skipIf(!host)('runs local Impress and saves only the byte-verified editable deck without overwriting', async () => {
    vi.stubEnv('OPENODE_SOFFICE_PATH', host)
    const tool = createWorkSlides(data(), collect)
    const result = await tool.execute(input, ctx)
    expect(result.isError, result.output).toBeFalsy()
    expect(await fs.readdir(ctx.cwd)).toEqual([file])
    const bytes = await fs.readFile(target)
    expect(bytes.equals(reportPptx(data()))).toBe(true)
    expect((await documentText(file, bytes, 3)).text).toContain('1900')
    expect(receipts).toEqual([{ format: 'pptx', path: file, bytes: bytes.length, digest: createHash('sha256').update(bytes).digest('hex') }])
    expect(JSON.parse(result.output).files).toEqual(receipts)
    expect(ctx.readFiles.has(target)).toBe(true)
    expect((await tool.execute(input, ctx)).output).toContain('已存在')
    expect(receipts).toHaveLength(1)
  }, 30_000)
})
