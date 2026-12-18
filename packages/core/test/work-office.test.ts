import { createHash } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PermissionEngine } from '../src/permission/engine'
import type { ToolContext } from '../src/tools/types'
import { createWorkOffice, type OfficePayload, type OfficeReceipt } from '../src/tools/work-office'

function example(): OfficePayload {
  return {
    title: '本月采购 <十二月> & 2026', summary: '优先安排有备用物料的工厂排产。',
    sections: [{ heading: '主要风险', body: '风险一\n风险二\u0000🚚' }],
    sources: [{ label: '采购部', ref: '资料/汇总.csv', digest: 'f'.repeat(64) }],
    tables: [{
      path: '汇总.csv', summary: '上海总额为 128.5 万元。',
      columns: ['地区', '金额', '名称', '备注', '状态', '审批'],
      values: [['上海', 128.5, '=1+1', null, '@审阅', '+1'], ['杭州', -34, '-1', '00001', '123456789012345678', '<f>SUM()</f>']],
    }],
  }
}

// Read the actual deflated XML parts and verify their integrity without an Office dependency.
function parts(data: Buffer) {
  const files: Record<string, string> = {}
  let i = 0
  while (data.readUInt32LE(i) === 0x04034b50) {
    const start = i + 30 + data.readUInt16LE(i + 26)
    const name = data.toString('utf8', i + 30, start)
    const end = start + data.readUInt32LE(i + 18)
    const source = inflateRawSync(data.subarray(start, end))
    expect(crc32(source)).toBe(data.readUInt32LE(i + 14))
    files[name] = source.toString()
    i = end
  }
  expect(data.readUInt32LE(i)).toBe(0x02014b50)
  expect(data.readUInt32LE(data.length - 22)).toBe(0x06054b50)
  expect(data.readUInt32LE(data.length - 6)).toBe(i)
  expect(data.readUInt16LE(data.length - 12)).toBe(Object.keys(files).length)
  return files
}

const input = { name: '采购 报告（十二月）', format: 'both' } as const
const names = [input.name + '.docx', input.name + '.xlsx']
let ctx: ToolContext
let receipts: OfficeReceipt[]
let tool: ReturnType<typeof createWorkOffice>
const target = (name: string) => path.join(ctx.cwd, name)
const record = (r: OfficeReceipt) => receipts.push(r)

beforeEach(async () => {
  ctx = { cwd: await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ode-office-'))), readFiles: new Set() }
  receipts = []
  tool = createWorkOffice(example(), record)
})
afterEach(async () => { await fs.rm(ctx.cwd, { recursive: true, force: true }) })

describe('OfficeExport', () => {
  it.each([1, 2, 3])('rolls back owned files when evidence changes at publication check %i', async stop => {
    let checks = 0
    const guarded = createWorkOffice(example(), record, async () => ++checks !== stop)
    const result = await guarded.execute(input, ctx)
    expect(result.isError).toBe(true)
    expect(checks).toBe(stop)
    expect(receipts).toEqual([])
    expect(await fs.readdir(ctx.cwd)).toEqual([])
  })
  it('previews and publishes the reviewed snapshot with verifiable relative receipts', async () => {
    const p = example()
    const exportTool = createWorkOffice(p, record)
    const subject = exportTool.subject(input, ctx)
    expect(subject).toMatchObject({ tool: 'OfficeExport', kind: 'edit', paths: names.map(target) })
    expect(exportTool.kind).toBe('edit')
    const preview = await exportTool.preview!(input, ctx)
    expect(preview).toContain(names.join('\n'))
    expect(preview).toContain(p.summary)
    expect(await fs.readdir(ctx.cwd)).toEqual([])
    p.summary = 'mutated after approval'
    const result = await exportTool.execute(input, ctx)
    expect(JSON.parse(result.output)).toEqual({ files: receipts })
    expect(receipts.map(r => r.path)).toEqual(names)
    expect((await fs.readdir(ctx.cwd)).sort()).toEqual(names)
    for (const r of receipts) {
      const bytes = await fs.readFile(target(r.path))
      expect(r.bytes).toBe(bytes.length)
      expect(r.digest).toBe(createHash('sha256').update(bytes).digest('hex'))
      expect(ctx.readFiles.has(target(r.path))).toBe(true)
      const files = parts(bytes)
      expect(files['[Content_Types].xml']).toContain('main+xml')
      expect(files['_rels/.rels']).toContain('/officeDocument')
      const overview = files[r.format === 'docx' ? 'word/document.xml' : 'xl/worksheets/sheet1.xml']
      expect(overview).toContain('本月采购 &lt;十二月&gt; &amp; 2026')
      expect(overview).toContain(example().summary)
      expect(overview).not.toContain(p.summary)
      expect(overview).toContain('风险二🚚')
      expect(overview).toContain(p.sources[0].ref)
      expect(overview).toContain(p.sources[0].digest)
      expect(overview).toContain(p.tables[0].summary)
      if (r.format === 'docx') {
        expect(files['word/footer1.xml']).toContain('w:instr="PAGE"')
        expect(overview.match(/<w:tblHeader\/>/g)).toHaveLength(2)
        expect(overview.match(/>地区</g)).toHaveLength(2)
        expect(overview).toContain('审批')
      } else {
        const table = files['xl/worksheets/sheet2.xml']
        expect(table).toContain('<autoFilter ref="A1:F3"/>')
        expect(files['xl/workbook.xml']).toContain("'数据表 1'!$1:$1,'数据表 1'!$A:$A")
        expect(table).toContain('topLeftCell="B2"')
        expect(table).toContain('state="frozen"')
        expect(table).toContain('t="n"><v>128.5</v>')
        expect(table).toContain('t="n"><v>-34</v>')
        for (const text of ['=1+1', '+1', '-1', '@审阅', '00001', '123456789012345678', '&lt;f&gt;SUM()&lt;/f&gt;']) {
          expect(table).toContain('t="inlineStr"><is><t xml:space="preserve">' + text + '</t>')
        }
        expect(table).not.toContain('<f>')
      }
    }
  })

  it.each(['docx', 'xlsx'] as const)('exports just %s with no tables or sources', async format => {
    const summary = { title: 'Notes', summary: 'December', sections: [], sources: [], tables: [] }
    const result = await createWorkOffice(summary, record).execute({ name: 'Notes', format }, ctx)
    expect(result.isError).toBeFalsy()
    expect(await fs.readdir(ctx.cwd)).toEqual(['Notes.' + format])
    expect(receipts.map(f => f.format)).toEqual([format])
  })

  it('uses separate tabs for multiple tables and correct column labels past Z', async () => {
    const p = example()
    const columns = Array.from({ length: 64 }, (_, i) => '字段 ' + i)
    p.tables.push({ path: p.tables[0].path, columns, values: [columns.map((_, i) => i)], summary: '宽表' })
    await createWorkOffice(p, record).execute({ ...input, format: 'xlsx' }, ctx)
    const sheets = parts(await fs.readFile(target(names[1])))
    expect(sheets['xl/workbook.xml']).toContain('数据表 2')
    expect(sheets['xl/worksheets/sheet3.xml']).toContain('ref="A1:BL2"')
    expect(sheets['xl/worksheets/sheet3.xml']).not.toContain('fitToWidth="1"')
  })

  it('keeps short comparisons on one page and prints identical source labels and references only once', async () => {
    const p = example()
    p.sources[0].label = p.sources[0].ref
    p.tables[0].columns = ['供应商', '金额']
    p.tables[0].values = [['木川', 560], ['青屿', 800], ['栖木', 1480]]
    await createWorkOffice(p, record).execute(input, ctx)
    const doc = parts(await fs.readFile(target(names[0])))['word/document.xml']
    const xls = parts(await fs.readFile(target(names[1])))['xl/worksheets/sheet1.xml']
    const rows = doc.split('<w:tr>').slice(1)
    expect(rows).toHaveLength(4)
    for (const row of rows.slice(0, -1)) expect(row).toContain('<w:keepNext/>')
    expect(rows.at(-1)!.split('</w:tr>')[0]).not.toContain('<w:keepNext/>')
    for (const xml of [doc, xls]) {
      expect(xml.split(p.sources[0].ref)).toHaveLength(2)
      expect(xml).toContain(p.sources[0].digest)
    }
  })

  it('rejects directory traversal, extensions, reserved filenames and injected options', async () => {
    for (const name of ['', '.', '..', 'x.xlsx', 'a/b', '..\\x', '/report', '~', 'out:', 'x\n', ' x', 'X\u0000', 'PRN', 'LPT1', 'x\u202e']) {
      expect(tool.inputSchema.safeParse({ name, format: 'both' }).success).toBe(false)
    }
    expect(tool.inputSchema.safeParse({ ...input, format: 'xlsm' }).success).toBe(false)
    const injected = { ...input, path: '/tmp/other.docx' }
    expect((await tool.execute(injected, ctx)).isError).toBe(true)
    expect(await fs.readdir(ctx.cwd)).toEqual([])
  })

  it('honors Write and Edit deny rules on every output', async () => {
    const engine = new PermissionEngine({ cwd: ctx.cwd, rules: { deny: ['Write(*.xlsx)'] } })
    ctx.readDenied = (file, op) => !!engine.denyReason({ tool: op, kind: 'read', paths: [file] })
    expect((await tool.execute(input, ctx)).output).toMatch(/禁止/)
    ctx.readDenied = undefined
    ctx.editDenied = file => file === target(names[0]) ? 'blocked' : undefined
    expect((await tool.execute(input, ctx)).output).toMatch(/禁止/)
    expect(await fs.readdir(ctx.cwd)).toEqual([])
    expect(receipts).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('rejects symlink destinations, including dangling links and linked workspace roots', async () => {
    await fs.symlink('missing', target(names[1]))
    expect((await tool.execute(input, ctx)).isError).toBe(true)
    expect(await fs.readlink(target(names[1]))).toBe('missing')
    await fs.symlink('.', target('alias'))
    expect((await tool.execute({ name: 'test', format: 'docx' }, { ...ctx, cwd: target('alias') })).isError).toBe(true)
    expect((await fs.readdir(ctx.cwd)).sort()).toEqual(['alias', names[1]])
    expect(receipts).toEqual([])
  })

  it('refuses to overwrite an existing second output before creating the first', async () => {
    await fs.writeFile(target(names[1]), 'owner')
    expect((await tool.execute(input, ctx)).output).toMatch(/已存在/)
    expect(await fs.readdir(ctx.cwd)).toEqual([names[1]])
    expect(await fs.readFile(target(names[1]), 'utf8')).toBe('owner')
    expect(receipts).toEqual([])
  })

  it.each(['cancel', 'conflict'])('rolls both exports back on a late %s without removing someone else’s file', async event => {
    const controller = new AbortController()
    ctx.signal = controller.signal
    ctx.editDenied = file => {
      if (file === target(names[1]) && existsSync(target(names[0]))) {
        if (event === 'cancel') controller.abort()
        else writeFileSync(file, 'owner', { flag: 'wx' })
      }
      return undefined
    }
    expect((await tool.execute(input, ctx)).isError).toBe(true)
    expect(await fs.readdir(ctx.cwd)).toEqual(event === 'cancel' ? [] : [names[1]])
    if (event === 'conflict') expect(await fs.readFile(target(names[1]), 'utf8')).toBe('owner')
    expect(receipts).toEqual([])
    expect(ctx.readFiles.size).toBe(0)
  })

  it('allows only one writer per destination in a race', async () => {
    const result = await Promise.all([tool.execute(input, ctx), tool.execute(input, ctx)])
    expect(result.filter(r => !r.isError)).toHaveLength(1)
    expect(receipts.map(r => r.path)).toEqual(names)
    expect((await fs.readdir(ctx.cwd)).sort()).toEqual(names)
  })

  it('fails safely on invalid numbers or rows before producing any files', async () => {
    const p = example()
    p.tables[0].values[0][1] = Infinity
    expect((await createWorkOffice(p, record).execute(input, ctx)).isError).toBe(true)
    p.tables[0].values[0] = ['missing fields']
    expect((await createWorkOffice(p, record).execute(input, ctx)).isError).toBe(true)
    expect(await fs.readdir(ctx.cwd)).toEqual([])
  })
})
