import { createHash } from 'node:crypto'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../src/tools/types'
import { createDirectPdf, createWorkPdf, type PdfReceipt } from '../src/tools/work-desktop'
import { documentText, pdfExtractor } from '../src/tools/work-document'
import { createWorkOffice, type OfficeReceipt } from '../src/tools/work-office'
import { officePackage } from '../src/tools/work-office-xml'

const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const name = '采购报告 12'
const input = { file_path: name + '.docx' }
const pdf = name + '.pdf'
let temp: string
let ctx: ToolContext
let doc: OfficeReceipt
let tool: ReturnType<typeof createWorkPdf>
const receipts: PdfReceipt[] = []
const target = (s: string) => path.join(ctx.cwd, s)
const execute = () => tool.execute(input, ctx)
const host = process.env.OPENODE_SOFFICE_PATH
const windows = process.platform === 'win32'

beforeEach(async () => {
  temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ode-pdf-test-')))
  ctx = { cwd: path.join(temp, 'workspace'), readFiles: new Set() }
  await fs.mkdir(ctx.cwd)
  const report = {
    title: '供应商对比', summary: 'Order 2026, budget 3000.', sections: [{ heading: '风险', body: '文本 <标签>\n二行' }],
    sources: [{ label: '汇总', ref: 'data.csv', digest: '8'.repeat(64) }],
    tables: [{ path: 'data.csv', summary: '总金额', columns: ['供应商', '金额'], values: [['甲', 1250], ['乙', 1750]] }],
  }
  const output = await createWorkOffice(report, r => { doc = r }).execute({ name, format: 'docx' }, ctx)
  expect(output.isError).toBeFalsy()
  receipts.length = 0
  tool = createWorkPdf(doc, r => receipts.push(r))
  vi.stubEnv('OPENODE_SOFFICE_PATH', path.join(temp, 'missing'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await fs.rm(temp, { recursive: true, force: true })
})

async function writer(script: string) {
  const exe = path.join(temp, 'mock-writer')
  await fs.writeFile(exe, '#!/bin/sh\nset -eu\n' + script + '\n', { mode: 0o700 })
  vi.stubEnv('OPENODE_SOFFICE_PATH', exe)
}

describe('Desktop OfficePDF', () => {
  it('binds the exact source to one PDF subject, with the original SHA in its preview', async () => {
    const hash = doc.digest
    doc.path = 'malicious.docx'
    doc.digest = 'a'.repeat(64)
    expect(tool.subject(input, ctx)).toEqual({ tool: 'OfficePDF', kind: 'edit', paths: [target(pdf)] })
    const preview = await tool.preview!(input, ctx)
    expect(preview).toContain(hash)
    expect(preview).toContain(input.file_path + ' → ' + pdf)
    for (const file_path of ['other.docx', '../' + input.file_path, '/absolute.docx', '--help', 'a/b.docx']) {
      expect(tool.inputSchema.safeParse({ file_path }).success).toBe(false)
      expect((await tool.execute({ file_path }, ctx)).isError).toBe(true)
    }
    expect(tool.inputSchema.safeParse({ ...input, executable: '/bin/sh' }).success).toBe(false)
    expect(await fs.readdir(ctx.cwd)).toEqual([input.file_path])
  })

  it('rejects a changed digest and a source modified after export', async () => {
    await fs.appendFile(target(input.file_path), ' ')
    expect((await execute()).output).toMatch(/已变更/)
    expect(receipts).toEqual([])
  })

  it('rejects field instructions even with an erroneously trusted digest', async () => {
    const bytes = officePackage('word', '<w:document><w:body><w:instrText>LINK</w:instrText></w:body></w:document>',
      [['footer', 'footer1.xml', '<w:ftr/>']])
    await fs.writeFile(target(input.file_path), bytes)
    const result = await createWorkPdf({ ...doc, digest: digest(bytes) }).execute(input, ctx)
    expect(result.isError).toBe(true)
    expect(result.output).not.toContain('未找到 LibreOffice')
  })

  it('applies live read, write and edit restrictions before conversion', async () => {
    ctx.readDenied = (p, op) => p === target(input.file_path) && op === 'Read'
    const denied = await execute()
    expect(denied.isError).toBe(true)
    expect(denied.output).not.toContain('未找到 LibreOffice')
    ctx.readDenied = (p, op) => p === target(pdf) && op === 'Write'
    expect((await execute()).output).toMatch(/禁止/)
    ctx.readDenied = (p, op) => p === target(pdf) && op === 'Read'
    expect((await execute()).output).toMatch(/禁止/)
    ctx.readDenied = undefined
    ctx.editDenied = p => p === target(pdf) ? 'denied' : undefined
    expect((await execute()).output).toMatch(/禁止/)
    expect(await fs.readdir(ctx.cwd)).toEqual([input.file_path])
  })

  it('reports a missing installation, rejects relative paths and workspace executables', async () => {
    expect((await execute()).output).toMatch(/未找到 LibreOffice/)
    await fs.writeFile(target('soffice'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    for (const exe of ['./soffice', target('soffice')]) {
      vi.stubEnv('OPENODE_SOFFICE_PATH', exe)
      expect((await execute()).output).toMatch(/未找到 LibreOffice/)
    }
    expect(receipts).toEqual([])
  })

  it.skipIf(windows)('refuses linked documents and dangling output links', async () => {
    await fs.symlink('missing', target(pdf))
    expect((await execute()).output).toMatch(/已存在/)
    expect(await fs.readlink(target(pdf))).toBe('missing')
    await fs.unlink(target(pdf))
    await fs.rename(target(input.file_path), path.join(temp, 'owner.docx'))
    await fs.symlink('../owner.docx', target(input.file_path))
    expect((await execute()).output).not.toContain('未找到 LibreOffice')
    expect(receipts).toEqual([])
  })

  it.skipIf(windows)('rejects corrupt output even if the process reports success', async () => {
    await writer('echo invalid > report.pdf')
    expect((await execute()).output).toMatch(/转换失败/)
    expect(await fs.readdir(ctx.cwd)).toEqual([input.file_path])
  })

  it.skipIf(windows)('kills the isolated conversion on abort and removes the temporary profile', async () => {
    const controller = new AbortController()
    ctx.signal = controller.signal
    await writer('pwd > "$(dirname "$0")/started"\nexec sleep 20')
    const pending = execute()
    try { await vi.waitFor(() => expect(existsSync(path.join(temp, 'started'))).toBe(true), { timeout: 2500 }) }
    finally { controller.abort() }
    expect((await pending).output).toMatch(/已取消/)
    const dir = (await fs.readFile(path.join(temp, 'started'), 'utf8')).trim()
    expect(existsSync(dir)).toBe(false)
    expect(await fs.readdir(ctx.cwd)).toEqual([input.file_path])
  })

  it.skipIf(windows)('does not leak credentials and preserves another writer racing publication', async () => {
    vi.stubEnv('OFFICE_TEST_CREDENTIAL', 'must-stay-private')
    await writer('test -z "$(printenv OFFICE_TEST_CREDENTIAL || true)"' +
      '\ntest "$HOME" = "$PWD"\ntest -f report.docx\ntest -f profile/user/registrymodifications.xcu\necho "%PDF-1.4" > report.pdf\necho "%%EOF" >> report.pdf')
    ctx.editDenied = file => {
      if (file === target(pdf) && fsStaged()) writeFileSync(file, 'owner', { flag: 'wx' })
      return undefined
    }
    function fsStaged() { return readdirSync(ctx.cwd).some(s => s.startsWith('.ode-pdf-')) }
    expect((await execute()).output).toMatch(/已存在/)
    expect(await fs.readFile(target(pdf), 'utf8')).toBe('owner')
    expect((await fs.readdir(ctx.cwd)).sort()).toEqual([input.file_path, pdf])
    expect(receipts).toEqual([])
  })

  it.skipIf(windows)('rolls back only the PDF if the Word report changes before final verification', async () => {
    await writer('echo "%PDF-1.4" > report.pdf\\necho "%%EOF" >> report.pdf')
    ctx.editDenied = file => {
      if (file === target(pdf) && existsSync(file)) writeFileSync(target(input.file_path), 'new report')
      return undefined
    }
    expect((await execute()).output).toMatch(/已变更/)
    expect(await fs.readFile(target(input.file_path), 'utf8')).toBe('new report')
    expect(await fs.readdir(ctx.cwd)).toEqual([input.file_path])
    expect(receipts).toEqual([])
  })

  it.skipIf(!host)('runs native LibreOffice and verifies the PDF receipt, text, amount and source', async () => {
    vi.stubEnv('OPENODE_SOFFICE_PATH', host)
    const result = await execute()
    expect(result.isError, result.output).toBeFalsy()
    const bytes = await fs.readFile(target(pdf))
    expect(receipts).toEqual([{ path: pdf, bytes: bytes.length, digest: digest(bytes), format: 'pdf' }])
    expect(JSON.parse(result.output)).toEqual({ files: receipts })
    expect(ctx.readFiles.has(target(pdf))).toBe(true)
    expect(digest(await fs.readFile(target(input.file_path)))).toBe(doc.digest)
    if (pdfExtractor()) {
      const { text } = await documentText(pdf, bytes)
      for (const value of ['Order 2026', '3000', '1250', '1750', 'data.csv']) expect(text).toContain(value)
    }
    expect((await execute()).output).toMatch(/已存在/)
    expect(receipts).toHaveLength(1)
  }, 35_000)
})

describe('Direct OfficePDF', () => {
  const example = () => ({
    title: '采购摘要', summary: 'Reviewed order 4567', sections: [], sources: [{ label: '采购', ref: 'line.csv' }],
    tables: [{ path: 'line.csv', summary: '总金额', columns: ['金额'], values: [[4567]] }],
  })
  const direct = (report = example()) => createDirectPdf(report, r => receipts.push(r))
  beforeEach(async () => {
    await fs.unlink(target(input.file_path))
    ctx.readFiles.clear()
  })

  it('freezes the approved content and the PDF-only action, without requesting any DOCX path', async () => {
    const report = example()
    const action = direct(report)
    report.summary = 'unreviewed'
    expect(action.subject({ name }, ctx)).toEqual({ tool: 'OfficePDF', kind: 'edit', paths: [target(pdf)] })
    const preview = await action.preview!({ name }, ctx)
    for (const text of [pdf, '仅保存 PDF', '采购摘要', 'Reviewed order 4567', '1 张数据表', '1 项来源']) expect(preview).toContain(text)
    expect(preview).not.toContain('unreviewed')
    expect(action.inputSchema.safeParse({ name, file_path: 'other.docx' }).success).toBe(false)
    expect(action.inputSchema.safeParse({ name, summary: 'other' }).success).toBe(false)
    for (const bad of ['../draft', 'draft.pdf', 'NUL', 'bad/name', '-help', '']) {
      expect((await action.execute({ name: bad }, ctx)).isError).toBe(true)
    }
    expect(await fs.readdir(ctx.cwd)).toEqual([])
  })

  it('leaves no Word report and makes no claims about retaining one on failed conversion', async () => {
    const result = await direct().execute({ name }, ctx)
    expect(result.isError).toBe(true)
    expect(result.output).toContain('未找到 LibreOffice')
    expect(result.output).not.toContain('Word')
    expect(await fs.readdir(ctx.cwd)).toEqual([])
    expect(receipts).toEqual([])
  })

  it('checks table bounds and live permissions before generating anything', async () => {
    const report = example()
    report.tables[0].values[0].push(123)
    expect((await direct(report).execute({ name }, ctx)).output).toContain('表格')
    ctx.editDenied = p => p === target(pdf) ? 'blocked' : undefined
    expect((await direct().execute({ name }, ctx)).output).toContain('禁止')
    expect(await fs.readdir(ctx.cwd)).toEqual([])
  })

  it('does not overwrite an existing PDF or modify an unrelated Word document', async () => {
    await fs.writeFile(target(pdf), 'original PDF')
    await fs.writeFile(target(input.file_path), 'private')
    expect((await direct().execute({ name }, ctx)).output).toContain('已存在')
    expect(await fs.readFile(target(pdf), 'utf8')).toBe('original PDF')
    expect(await fs.readFile(target(input.file_path), 'utf8')).toBe('private')
    expect(receipts).toEqual([])
  })

  it.skipIf(!host)('runs native PDF-only export without touching DOCX files in the workspace', async () => {
    vi.stubEnv('OPENODE_SOFFICE_PATH', host)
    const checked: string[] = []
    ctx.readDenied = p => { checked.push(p); return p.endsWith('.docx') }
    const report = example()
    const action = direct(report)
    report.summary = 'unreviewed'
    const result = await action.execute({ name }, ctx)
    expect(result.isError, result.output).toBeFalsy()
    expect(new Set(checked)).toEqual(new Set([target(pdf)]))
    expect(await fs.readdir(ctx.cwd)).toEqual([pdf])
    expect(ctx.readFiles).toEqual(new Set([target(pdf)]))
    const bytes = await fs.readFile(target(pdf))
    expect(receipts).toEqual([{ path: pdf, bytes: bytes.length, digest: digest(bytes), format: 'pdf' }])
    expect(JSON.parse(result.output)).toEqual({ files: receipts })
    if (pdfExtractor()) {
      const { text } = await documentText(pdf, bytes)
      expect(text).toContain('Reviewed order 4567')
      expect(text).not.toContain('unreviewed')
      expect(text).toContain('line.csv')
    }
  }, 35_000)
})
