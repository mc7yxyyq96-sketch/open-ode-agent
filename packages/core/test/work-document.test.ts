import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pdf } from './work-pdf-fixture'
import type { ToolContext } from '../src/tools/types'
import { pdfExtractor } from '../src/tools/work-document'
import { officePackage } from '../src/tools/work-office-xml'
import { createWorkOffice } from '../src/tools/work-office'
import { createWorkRead } from '../src/tools/work-read'
import { createWorkTable } from '../src/tools/work-table'

// Independently build uncompressed ZIP32 test entries, including malformed cases.
function zip(fields: Record<string, string>) {
  const body: Buffer[] = [], index: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(fields)) {
    const bytes = Buffer.from(content)
    const header = Buffer.alloc(30 + name.length)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt32LE(crc32(bytes), 14)
    header.writeUInt32LE(bytes.length, 18)
    header.writeUInt32LE(bytes.length, 22)
    header.writeUInt16LE(name.length, 26)
    header.write(name, 30)
    const central = Buffer.alloc(46 + name.length)
    central.writeUInt32LE(0x02014b50)
    header.copy(central, 6, 4, 30)
    central.writeUInt32LE(offset, 42)
    central.write(name, 46)
    body.push(header, bytes)
    index.push(central)
    offset += header.length + bytes.length
  }
  const footer = Buffer.alloc(22)
  footer.writeUInt32LE(0x06054b50)
  footer.writeUInt16LE(index.length, 8)
  footer.writeUInt16LE(index.length, 10)
  footer.writeUInt32LE(Buffer.concat(index).length, 12)
  footer.writeUInt32LE(offset, 16)
  return Buffer.concat([...body, ...index, footer])
}

const root = (target: string) => ({
  '[Content_Types].xml': '<Types/>',
  '_rels/.rels': '<Relationships><Relationship Id="main" Target="' + target + '"/></Relationships>',
})

function deck() {
  const slide = (s: string) => '<p:sld><a:p><a:r><a:t>' + s + '</a:t></a:r></a:p></p:sld>'
  return zip({
    ...root('ppt/presentation.xml'),
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId r:id="b"/><p:sldId r:id="a"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide2.xml"/></Relationships>',
    'ppt/slides/slide1.xml': slide('上市日'),
    'ppt/slides/slide2.xml': slide('生产计划'),
    'ppt/printerSettings/printerSettings1.bin': 'ignored',
  })
}

function xlsx(value = '<v>0.10</v>', headings = '金额') {
  const main = '<workbook><sheets><sheet name="说明" r:id="rId1"/><sheet name="报价" r:id="rId2"/><sheet state="hidden" name="旧版" r:id="rId1"/></sheets></workbook>'
  const sheet = (s: string) => '<worksheet><sheetData>' + s + '</sheetData></worksheet>'
  const inline = (ref: string, s: string) => '<c r="' + ref + '" t="inlineStr"><is><t>' + s + '</t></is></c>'
  const row1 = '<row r="1">' + inline('A1', '供应商') + inline('B1', '空列') + inline('C1', headings) + '</row>'
  const row2 = '<row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2">' + value + '</c></row>'
  const row3 = '<row r="3">' + inline('A3', '青屿') + '<c r="C3"><v>0.20</v></c></row>'
  return officePackage('xl', main, [
    ['worksheet', 'worksheets/sheet1.xml', sheet('<row>' + inline('A1', '注意事项') + '</row>')],
    ['worksheet', 'worksheets/sheet2.xml', sheet(row1 + row2 + row3)],
    ['sharedStrings', 'sharedStrings.xml', '<sst><si><r><t>青</t></r><rPh><t>ignore</t></rPh><r><t>屿</t></r></si></sst>'],
  ])
}

let ctx: ToolContext
const receipts: unknown[] = []
const checks: (() => Promise<boolean>)[] = []
const read = createWorkRead(s => receipts.push(s), f => checks.push(f))
const analyze = createWorkTable(s => receipts.push(s), f => checks.push(f))
const put = (name: string, bytes: Buffer) => fs.writeFileSync(path.join(ctx.cwd, name), bytes)
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const load = (file_path: string, options = {}) => read.execute({ file_path, ...options }, ctx)
const aggregate = (opts = {}) => analyze.execute({
  file_path: '报价.xlsx', sheet: '报价', operation: 'sum', groupBy: '供应商', value: '金额', ...opts,
}, ctx)

beforeEach(() => {
  receipts.length = checks.length = 0
  ctx = { cwd: fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-docs-'))), readFiles: new Set() }
})
afterEach(() => fs.rmSync(ctx.cwd, { recursive: true, force: true }))

describe('general task binary documents', () => {
  it('round-trips actual Office exports with their original byte hashes', async () => {
    const tool = createWorkOffice({
      title: '采购比价', summary: '预算 13,000 元', sections: [{ heading: '要求', body: '不拆单' }],
      sources: [], tables: [{ path: 'quotes.csv', columns: ['供应商', '金额'], values: [['甲', 230], ['甲', 40]], summary: '含税' }],
    }, () => {})
    const result = await tool.execute({ name: '采购', format: 'both' }, ctx)
    expect(result.isError, result.output).toBeFalsy()
    const word = await load('采购.docx')
    expect(word.output).toContain('预算 13,000 元')
    expect(word.output).toContain('不拆单')
    expect(receipts[0]).toEqual({ ref: '采购.docx', label: '采购.docx', detail: 'DOCX · 正文', digest: digest(fs.readFileSync(path.join(ctx.cwd, '采购.docx'))) })
    const excel = await aggregate({ file_path: '采购.xlsx', sheet: '数据表 1' })
    expect(excel.isError, excel.output).toBeFalsy()
    expect(JSON.parse(excel.output).values).toEqual([['甲', 270]])
  })

  it('keeps slide order, page selection and the file-level source digest', async () => {
    const bytes = deck()
    put('计划.pptx', bytes)
    const first = await load('计划.pptx', { page: 1 })
    expect(first.output).toContain('生产计划')
    expect(first.output).not.toContain('上市日')
    expect(receipts[0]).toMatchObject({ detail: 'PPTX · 第 1 张', digest: digest(bytes) })
    expect((await load('计划.pptx', { page: 2 })).output).toContain('上市日')
    expect((await load('计划.pptx', { page: 3 })).isError).toBe(true)
  })

  it('selects a worksheet, preserves sparse columns and groups inline and shared values together', async () => {
    const bytes = xlsx()
    put('报价.xlsx', bytes)
    const first = await load('报价.xlsx')
    expect(first.output).toContain('注意事项')
    expect(first.output).not.toContain('青屿')
    expect(first.output).not.toContain('旧版')
    const second = await load('报价.xlsx', { sheet: '报价', offset: 2, limit: 1 })
    expect(second.output).toContain('青屿\t\t0.10')
    expect(second.output).toContain('offset=3')
    const result = await aggregate()
    expect(result.isError, result.output).toBeFalsy()
    expect(JSON.parse(result.output)).toMatchObject({ sheet: '报价', rows: 2, values: [['青屿', 0.3]], digest: digest(bytes), detail: 'XLSX · 报价' })
    expect(await checks[2]()).toBe(true)
    put('报价.xlsx', xlsx('<v>123</v>'))
    expect(await checks[2]()).toBe(false)
  })

  it('never falls back to another sheet or publishes invalid argument receipts', async () => {
    put('报价.xlsx', xlsx())
    expect((await aggregate({ sheet: '缺失' })).isError).toBe(true)
    expect((await aggregate({ sheet: '旧版' })).isError).toBe(true)
    expect((await load('报价.xlsx', { page: 2 })).isError).toBe(true)
    expect((await load('报价.xlsx', { sheet: '旧版' })).isError).toBe(true)
    expect(receipts).toEqual([])
  })

  it('rejects cached formula values and sensitive columns in both readers', async () => {
    for (const bytes of [xlsx('<f>SUM(99,2)</f><v>101</v>'), xlsx('<v>1</v>', 'API_KEY')]) {
      put('报价.xlsx', bytes)
      expect((await load('报价.xlsx', { sheet: '报价' })).isError).toBe(true)
      expect((await aggregate()).isError).toBe(true)
    }
    expect(receipts).toEqual([])
  })

  it('refuses unsafe paths, hidden payloads, active content, external resources and malformed XML', async () => {
    const base = { ...root('word/document.xml'), 'word/document.xml': '<w:document><w:p><w:t>quote</w:t></w:p></w:document>' }
    const cases: Record<string, string>[] = [
      { '../word/extra.xml': 'bad' }, { 'word/vbaProject.bin': 'bad' }, { 'word/embeddings/item': 'bad' },
      { 'word/Document.xml': 'other' }, { '[Content_Types].xml': '<Types><Override ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>' },
      { 'word/_rels/document.xml.rels': '<Relationships><Relationship Id="a" Target="https://example.org/" TargetMode="External"/></Relationships>' },
      { 'word/document.xml': '<!DOCTYPE document [<!ENTITY test "bad">]><document>&test;</document>' },
      { 'word/document.xml': '<document><p><t>broken</p></document>' },
      { 'word/document.xml': '<document>' + '<p>'.repeat(150) + 'bad' + '</p>'.repeat(150) + '</document>' },
    ]
    for (const extra of cases) {
      put('bad.docx', zip({ ...base, ...extra }))
      expect((await load('bad.docx')).isError).toBe(true)
    }
    expect(receipts).toEqual([])
    expect(fs.readdirSync(ctx.cwd)).toEqual(['bad.docx'])
  })

  it('rejects altered compressed data, bombs, source permission changes and oversized snapshots', async () => {
    const corrupted = xlsx()
    corrupted[50] ^= 1
    put('报价.xlsx', corrupted)
    expect((await aggregate()).isError).toBe(true)
    put('bad.docx', officePackage('word', '<document>' + 'x'.repeat(8 * 1024 * 1024) + '</document>', []))
    expect((await load('bad.docx')).output).toMatch(/limits/)
    put('bad.docx', Buffer.alloc(8 * 1024 * 1024 + 1))
    expect((await load('bad.docx')).output).toMatch(/8 MiB/)
    put('报价.xlsx', xlsx())
    ctx.readDenied = () => true
    expect((await aggregate()).isError).toBe(true)
    expect(receipts).toEqual([])
  })

  it('handles PDFs without shell or workspace executable lookup and supports individual pages', async () => {
    put('要求.pdf', pdf())
    put('pdftotext', Buffer.from('#!/bin/sh\ntouch unsafe'))
    const result = await load('要求.pdf', { page: 2 })
    if (!pdfExtractor()) {
      expect(result.output).toMatch(/Poppler/)
      expect(receipts).toEqual([])
      return
    }
    expect(result.isError, result.output).toBeFalsy()
    expect(result.output).toContain('Freight 157')
    expect(result.output).not.toContain('Budget 1234')
    expect(receipts[0]).toMatchObject({ detail: 'PDF · 第 2 页', digest: digest(pdf()) })
    expect((await load('要求.pdf')).output).toContain('Budget 1234')
    expect((await load('要求.pdf', { page: 3 })).isError).toBe(true)
    expect(fs.existsSync(path.join(ctx.cwd, 'unsafe'))).toBe(false)
  })
})
