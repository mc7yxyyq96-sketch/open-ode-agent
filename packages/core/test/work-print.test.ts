import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../src/tools/types'
import { createWorkbookPdf, type PdfReceipt } from '../src/tools/work-desktop'
import { documentText, pdfExtractor } from '../src/tools/work-document'
import { createWorkOffice, type OfficePayload, type OfficeReceipt } from '../src/tools/work-office'
import { reportXlsx } from '../src/tools/work-office-report'

const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const host = process.env.OPENODE_SOFFICE_PATH
const name = '板材核算'
const file = name + '.xlsx'
const input = { file_path: file }
const pdf = name + '.pdf'
let dir: string
let ctx: ToolContext
let book: OfficeReceipt
let payload: OfficePayload
let receipts: PdfReceipt[]
const target = (s: string) => path.join(ctx.cwd, s)
const action = (current?: () => Promise<boolean>) => createWorkbookPdf(book, payload, r => receipts.push(r), true, current)

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ode-print-')))
  ctx = { cwd: path.join(dir, 'workspace'), readFiles: new Set() }
  await fs.mkdir(ctx.cwd)
  receipts = []
  payload = {
    title: '板材核算', summary: 'Work order 7134', chart: true, sections: [],
    sources: [{ label: '成本', ref: 'cost.csv' }, { label: '数量', ref: 'qty.csv' }],
    tables: [
      { path: 'cost.csv', summary: '成本', columns: ['Supplier', 'Cost'], values: [['North', 16147], ['East', 16383]] },
      { path: 'qty.csv', summary: '数量', columns: ['Supplier', 'Quantity'], values: [['North', 37], ['East', 42]] },
    ],
  }
  const result = await createWorkOffice(payload, r => { book = r }).execute({ name, format: 'xlsx' }, ctx)
  expect(result.isError, result.output).toBeFalsy()
  vi.stubEnv('OPENODE_SOFFICE_PATH', path.join(dir, 'missing'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('Print only a workbook issued by this task', () => {
  it('pins immutable evidence, sheet and chart counts, a single destination and the approved digest', async () => {
    const tool = action()
    const expected = book.digest
    book.path = 'other.xlsx'
    book.digest = 'f'.repeat(64)
    payload.tables.pop()
    const preview = await tool.preview!(input, ctx)
    expect(preview).toContain(file + ' → ' + pdf)
    expect(preview).toContain('LibreOffice Calc · 3 张工作表 · 2 张图表')
    expect(preview).toContain(expected)
    expect(tool.subject(input, ctx)).toEqual({ tool: 'OfficePDF', kind: 'edit', paths: [target(pdf)] })
    expect((await tool.execute(input, ctx)).output).toContain('未找到 LibreOffice')
    for (const file_path of ['other.xlsx', '../' + file, 'old.docx', 'sheet.xlsx/../../' + file]) {
      expect(tool.inputSchema.safeParse({ file_path }).success).toBe(false)
      expect((await tool.execute({ file_path }, ctx)).isError).toBe(true)
    }
    expect(tool.inputSchema.safeParse({ ...input, sheet: 'Data 1' }).success).toBe(false)
    expect(tool.inputSchema.safeParse({ ...input, target: 'other.pdf' }).success).toBe(false)
    expect(receipts).toEqual([])
  })

  it('requires both the issued digest and an exact reconstruction from reviewed data, before any process launch', async () => {
    const tool = action()
    const bytes = reportXlsx({ ...payload, title: 'A different but valid workbook' })
    await fs.writeFile(target(file), bytes)
    expect((await tool.execute(input, ctx)).output).toContain('已变更')
    book.digest = hash(bytes)
    expect((await action().execute(input, ctx)).output).toContain('已变更')
    expect(await fs.readdir(ctx.cwd)).toEqual([file])
  })

  it('rechecks access to the source and destination before invoking Calc', async () => {
    const tool = action()
    ctx.readDenied = p => p === target(file)
    const denied = await tool.execute(input, ctx)
    expect(denied.isError).toBe(true)
    expect(denied.output).not.toContain('未找到 LibreOffice')
    ctx.readDenied = undefined
    ctx.editDenied = p => p === target(pdf) ? 'blocked' : undefined
    expect((await tool.execute(input, ctx)).output).toContain('禁止')
    ctx.editDenied = undefined
    expect((await action(async () => false).execute(input, ctx)).output).toContain('已变更')
    await fs.writeFile(target(pdf), 'owner')
    expect((await tool.execute(input, ctx)).output).toContain('已存在')
    expect(await fs.readFile(target(pdf), 'utf8')).toBe('owner')
    expect(receipts).toEqual([])
  })

  it.skipIf(process.platform === 'win32').each(['permission', 'source', 'cancel', 'evidence'])(
    'discards only its new PDF on a late %s change', async change => {
      const exe = path.join(dir, 'mock-calc')
      await fs.writeFile(exe, '#!/bin/sh\nset -eu\ntest -f report.xlsx\ntest ! -f report.docx\n' +
        'test "$8" = "pdf:calc_pdf_Export"\ntest "$HOME" = "$PWD"\ntest -f profile/user/registrymodifications.xcu\n' +
        'echo "%PDF-1.4" > report.pdf\necho "%%EOF" >> report.pdf\n', { mode: 0o700 })
      vi.stubEnv('OPENODE_SOFFICE_PATH', exe)
      const controller = new AbortController()
      ctx.signal = controller.signal
      let changed = false
      const result = await action(async () => {
        if (!existsSync(target(pdf))) return true
        changed = true
        if (change === 'permission') ctx.editDenied = () => 'blocked'
        if (change === 'source') await fs.appendFile(target(file), 'edited by user')
        if (change === 'cancel') controller.abort()
        return change !== 'evidence'
      }).execute(input, ctx)
      expect(changed, result.output).toBe(true)
      expect(result.isError).toBe(true)
      expect(await fs.readdir(ctx.cwd)).toEqual([file])
      expect(receipts).toEqual([])
      expect(hash(await fs.readFile(target(file))) === book.digest).toBe(change !== 'source')
    })

  it.skipIf(!host)('renders all sheets with native Calc and reads the summary, table cells and chart labels from the PDF', async () => {
    vi.stubEnv('OPENODE_SOFFICE_PATH', host)
    const result = await action().execute(input, ctx)
    expect(result.isError, result.output).toBeFalsy()
    const bytes = await fs.readFile(target(pdf))
    expect(receipts).toEqual([{ path: pdf, bytes: bytes.length, digest: hash(bytes), format: 'pdf' }])
    expect(JSON.parse(result.output)).toEqual({ files: receipts })
    expect(hash(await fs.readFile(target(file)))).toBe(book.digest)
    expect((await fs.readdir(ctx.cwd)).sort()).toEqual([pdf, file])
    if (pdfExtractor()) {
      const { text } = await documentText(pdf, bytes)
      const pages = text.split(/\[PDF · 第 \d+ 页\]\n/).slice(1)
      expect(pages).toHaveLength(3)
      expect(pages[0]).toContain('Work order 7134')
      for (const [i, words] of [['Cost', 'North', 'East', '16147', '16383'], ['Quantity', 'North', 'East', '37', '42']].entries()) {
        for (const word of words) expect(pages[i + 1]!.split(word).length, word + ' in ' + pages[i + 1]).toBeGreaterThanOrEqual(3)
      }
    }
  }, 35_000)
})
