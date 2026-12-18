import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { type BigIntStats, constants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { killCommandTree } from '../sandbox/shell'
import { errCode } from './fs-errors'
import { markFileWritten } from './read-state'
import { defineTool, type AgentTool, type ToolContext } from './types'
import { officeParts, requireDoc } from './work-document-package'
import { checkOfficePayload, officeName, type OfficePayload } from './work-office'
import { reportDocx, reportXlsx } from './work-office-report'
import { chartable } from './work-office-chart'
import { documentText } from './work-document'
import { reportPptx, SlideSizeError } from './work-slides-report'
import { readWorkspaceBytes } from './work-read'

export interface PdfReceipt {
  path: string
  bytes: number
  digest: string
  format: 'pdf'
}

export class DesktopError extends Error {
  constructor(readonly zh: string, en: string) { super(en) }
}

const digestOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const changed = () => new DesktopError('报告或工作区已变更，请重新核对。', 'The reviewed report or workspace changed. Check it again.')
const collision = () => new DesktopError('同名文件已存在，请改用其他名称。', 'The file already exists. Choose a new name.')
const failed = () => new DesktopError('LibreOffice 转换失败。', 'LibreOffice conversion failed.')

/** The host supplies the digest of its own OfficeExport, never a user-selected
 * or model-selected document. Also constrain the OOXML to the passive markup
 * emitted by reportDocx. No external relationships or executable fields. */
function checkReport(bytes: Buffer) {
  const main = 'word/document.xml'
  const parts = officeParts(bytes, main)
  const tags = new Set([
    'document', 'body', 'p', 'pPr', 'keepNext', 'widowControl', 'spacing', 'outlineLvl', 'r', 'rPr', 'rFonts',
    'b', 'color', 'sz', 't', 'br', 'tbl', 'tblPr', 'tblW', 'tblLayout', 'tblCellMar', 'left', 'right', 'tblGrid',
    'gridCol', 'tr', 'trPr', 'cantSplit', 'tblHeader', 'tc', 'tcPr', 'tcW', 'shd', 'vAlign', 'jc', 'sectPr',
    'footerReference', 'pgSz', 'pgMar', 'ftr',
  ])
  const footer = 'word/footer1.xml'
  requireDoc(parts.target('rId1') === footer)
  parts.read(main, 'document', { open(tag) { requireDoc(tags.has(tag)) } })
  parts.read(footer, 'ftr', { open(tag, attrs) {
    requireDoc(tags.has(tag) || (tag === 'fldSimple' && ['PAGE', 'NUMPAGES'].includes(attrs['w:instr'])))
  } })
}

// Only the trusted application host may select a nonstandard installation.
// Do not search the project, a shell environment, or the user's PATH.
async function libreOffice(root: string) {
  const override = process.env.OPENODE_SOFFICE_PATH
  const files = override !== undefined ? [override] : process.platform === 'win32'
    ? ['C:\\Program Files\\LibreOffice\\program\\soffice.com', 'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.com']
    : process.platform === 'darwin' ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice']
    : ['/usr/bin/soffice', '/usr/bin/libreoffice', '/usr/local/bin/soffice']
  const exe = await desktopBinary(root, files)
  if (!exe) throw new DesktopError('未找到 LibreOffice，请安装后重试。', 'LibreOffice is unavailable. Install it to export this report.')
  return exe
}

export async function desktopBinary(root: string, files: string[]) {
  for (const file of files) {
    if (!path.isAbsolute(file) || /^[/\\]{2}/.test(file)) continue
    try {
      const real = await fs.realpath(file)
      const rel = path.relative(root, real)
      if (!(path.isAbsolute(rel) || rel.startsWith('..' + path.sep)) || !(await fs.stat(real)).isFile()) continue
      await fs.access(real, constants.X_OK)
      return real
    } catch { /* Try the next installation. */ }
  }
}

const officeApps = { writer: 'report.docx', impress: 'report.pptx', calc: 'report.xlsx' } as const
type OfficeApp = keyof typeof officeApps
function runOffice(exe: string, dir: string, app: OfficeApp, signal?: AbortSignal) {
  const args = [
    '-env:UserInstallation=' + pathToFileURL(path.join(dir, 'profile')).href,
    '--headless', '--nologo', '--nodefault', '--norestore', '--nofirststartwizard',
    '--convert-to', 'pdf:' + app + '_pdf_Export',
    '--outdir', dir, path.join(dir, officeApps[app]),
  ]
  return runDesktop(exe, args, dir, { SAL_USE_VCLPLUGIN: 'svp', SAL_DISABLE_OPENCL: '1' }, failed(), signal)
}

// The executable and every CLI argument are selected by a fixed host adapter.
// In particular, never inherit the host's profile, credentials or shell PATH.
export function runDesktop(exe: string, args: string[], dir: string, profile: NodeJS.ProcessEnv, failure: DesktopError, signal?: AbortSignal) {
  const env: NodeJS.ProcessEnv = {
    ...profile, HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, LANG: 'C.UTF-8',
    ...(process.platform === 'win32' ? {
      SystemRoot: 'C:\\Windows', PATH: 'C:\\Windows\\System32', USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir,
    } : { PATH: '/usr/bin:/bin' }),
  }
  signal?.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const child = spawn(exe, args, { cwd: dir, stdio: 'ignore', shell: false, detached: process.platform !== 'win32', windowsHide: true, env })
    let stopped = false
    const stop = () => {
      if (stopped) return
      stopped = true
      killCommandTree(child)
    }
    const timer = setTimeout(stop, 30_000)
    signal?.addEventListener('abort', stop, { once: true })
    child.once('error', () => { stopped = true })
    child.once('close', code => {
      signal?.removeEventListener('abort', stop)
      clearTimeout(timer)
      if (stopped || code !== 0) reject(failure)
      else resolve()
    })
  })
}

async function convert(root: string, bytes: Buffer, app: OfficeApp, signal?: AbortSignal) {
  const exe = await libreOffice(root)
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ode-' + app + '-'))
  try {
    const user = path.join(dir, 'profile', 'user')
    await fs.mkdir(user, { recursive: true, mode: 0o700 })
    await fs.writeFile(path.join(user, 'registrymodifications.xcu'),
      '<oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting">' +
      '<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>' +
      '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>', { flag: 'wx', mode: 0o600 })
    await fs.writeFile(path.join(dir, officeApps[app]), bytes, { flag: 'wx', mode: 0o600, signal })
    await runOffice(exe, dir, app, signal)
    const result = path.join(dir, 'report.pdf')
    const stat = await fs.lstat(result)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024) throw failed()
    const pdf = await fs.readFile(result, { signal })
    if (pdf.length !== stat.size || !pdf.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
        !pdf.subarray(-64).toString('latin1').trimEnd().endsWith('%%EOF')) throw failed()
    return pdf
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }) }
}

const same = (a: BigIntStats, b: BigIntStats) => a.ino === b.ino && a.dev === b.dev

type Source = { file: string; digest: string; workbook?: OfficePayload } | { report: OfficePayload } | { slides: OfficePayload }
type Current = () => Promise<boolean>
export interface SlideReceipt extends Omit<PdfReceipt, 'format'> { format: 'pptx' }

async function snapshot(source: Source, ctx: ToolContext) {
  if ('slides' in source) {
    const bytes = reportPptx(source.slides)
    // Only feed our passive, host-authored OOXML package to Impress.
    await documentText('report.pptx', bytes)
    return { bytes }
  }
  if ('report' in source) {
    try { checkOfficePayload(source.report) }
    catch { throw new DesktopError('请检查报告标题、表格和内容长度。', 'Check the report title, tables and size.') }
    return { bytes: reportDocx(source.report) }
  }
  const { bytes, unchanged } = await readWorkspaceBytes(ctx, source.file, 'Read')
  if (digestOf(bytes) !== source.digest) throw changed()
  if (source.workbook) {
    // ZIP timestamps, references and sheet names are deterministic. Match the
    // entire approved passive package, including charts, before launching Calc.
    // Even a matching receipt cannot introduce macros, formulas or linked files.
    checkOfficePayload(source.workbook)
    if (!bytes.equals(reportXlsx(source.workbook))) throw changed()
  }
  return { bytes, unchanged }
}

async function publish(ctx: ToolContext, source: Source, name: string, current?: Current) {
  const slides = 'slides' in source
  let unchanged: Current | undefined
  return publishDesktop(ctx, name, slides ? 'slides' : 'pdf', async (root, check) => {
    const input = await snapshot(source, ctx)
    unchanged = input.unchanged
    const app = slides ? 'impress' : 'file' in source && source.workbook ? 'calc' : 'writer'
    if (app === 'writer') checkReport(input.bytes)
    await check()
    // For slides the PDF is a disposable rendering check, never a second deliverable.
    const rendered = await convert(root, input.bytes, app, ctx.signal)
    return slides ? input.bytes : rendered
  }, async () => (!current || await current()) && (!unchanged || await unchanged()))
}

/** One publication boundary for all local renderers. The approved source must
 * still be current after rendering, after staging and after reading back. */
export async function publishDesktop(ctx: ToolContext, name: string, kind: 'slides' | 'pdf' | 'graphic',
  render: (root: string, check: () => Promise<void>) => Promise<Buffer>, current?: Current) {
  const root = path.resolve(ctx.cwd)
  const extension = { slides: '.pptx', pdf: '.pdf', graphic: '.png' }[kind]
  if (!name.endsWith(extension) || !officeName.safeParse(name.slice(0, -extension.length)).success) throw changed()
  const before = await fs.lstat(root, { bigint: true })
  if (!before.isDirectory() || await fs.realpath(root) !== root) throw changed()
  const target = path.join(root, name)
  const permit = () => {
    if (ctx.editDenied?.(target) || ctx.readDenied?.(target, 'Write') || ctx.readDenied?.(target, 'Read'))
      throw new DesktopError('工作区规则禁止写入或核对此文件。', 'Writing or verifying this file is denied by workspace rules.')
    ctx.signal?.throwIfAborted()
  }
  permit()
  try {
    await fs.lstat(target)
    throw collision()
  } catch (e) { if (errCode(e) !== 'ENOENT') throw e }
  const check = async () => {
    permit()
    if ((current && !await current()) ||
        !same(before, await fs.lstat(root, { bigint: true })) || await fs.realpath(root) !== root) throw changed()
    ctx.signal?.throwIfAborted()
  }
  const output = await render(root, check)
  await check()

  // The renderer profile may be on another drive. Stage on the target filesystem,
  // using an exclusive link so a racing writer (even a dangling link) wins.
  const temp = path.join(root, '.ode-' + kind + '-' + randomUUID() + '.tmp')
  const handle = await fs.open(temp, 'wx', 0o600)
  let own: BigIntStats | undefined
  let linked = false
  const removeOwned = async (file: string) => {
    try {
      if (own && same(own, await fs.lstat(file, { bigint: true }))) await fs.unlink(file)
    } catch (e) { if (errCode(e) !== 'ENOENT') throw e }
  }
  try {
    try {
      own = await handle.stat({ bigint: true })
      await handle.writeFile(output, { signal: ctx.signal })
      await handle.sync()
    } finally { await handle.close() }
    await check()
    const staged = await fs.lstat(temp, { bigint: true })
    if (!same(own, staged) || staged.nlink !== 1n) throw changed()
    await fs.link(temp, target)
    linked = true
    await removeOwned(temp)
    const saved = await fs.lstat(target, { bigint: true })
    if (!same(own, saved) || saved.nlink !== 1n) throw changed()
    const validated = await readWorkspaceBytes(ctx, name, 'Read')
    await check()
    if (!validated.bytes.equals(output) || !await validated.unchanged()) throw changed()
    permit()
    return { path: name, bytes: output.length, digest: digestOf(output) }
  } catch (e) {
    try { if (linked) await removeOwned(target) } finally { await removeOwned(temp) }
    throw e
  }
}

async function exportOffice(ctx: ToolContext, source: Source, name: string, zh: boolean, current?: Current) {
  const slides = 'slides' in source
  const ext = slides ? 'PPTX' : 'PDF'
  try {
    const file = await publish(ctx, source, name, current)
    markFileWritten(ctx, path.resolve(ctx.cwd, name))
    return { file }
  } catch (e) {
    if (ctx.signal?.aborted) return { error: zh ? '已取消 ' + ext + ' 导出。' : ext + ' export cancelled.' }
    if (e instanceof SlideSizeError) return { error: zh ? '内容过多，无法完整放入演示文稿。请缩小范围。' : 'Too much content for this presentation. Narrow the report.' }
    const error = e instanceof DesktopError ? e : errCode(e) === 'EEXIST' ? collision() :
      new DesktopError('无法生成 ' + ext + '，请检查报告、文件权限和 LibreOffice。', 'Could not create ' + ext + '. Check the report, file permissions and LibreOffice.')
    return { error: zh ? error.zh : error.message }
  }
}

async function exportPdf(ctx: ToolContext, source: Exclude<Source, { slides: OfficePayload }>, name: string, zh: boolean,
  receipt?: (r: PdfReceipt) => void, current?: Current) {
  const result = await exportOffice(ctx, source, name, zh, current)
  if (!result.file) return { isError: true, output: result.error }
  const pdf = { ...result.file, format: 'pdf' as const }
  receipt?.({ ...pdf })
  return { output: JSON.stringify({ files: [pdf] }) }
}

export async function exportDeck(ctx: ToolContext, slides: OfficePayload, stem: string, zh: boolean,
  receipt: (r: SlideReceipt) => void, current?: Current) {
  const name = officeName.parse(stem) + '.pptx'
  const result = await exportOffice(ctx, { slides }, name, zh, current)
  if (!result.file) return { isError: true, output: result.error }
  const deck = { ...result.file, format: 'pptx' as const }
  receipt({ ...deck })
  return { output: JSON.stringify({ files: [deck] }) }
}

/** One permission prompt for one reviewed, host-issued DOCX receipt. */
export function createWorkPdf(doc: { path: string; digest: string }, receipt?: (r: PdfReceipt) => void, chinese?: boolean, current?: Current): AgentTool<{ file_path: string }> {
  return filePdf(doc, undefined, receipt, chinese, current)
}

/** The coordinator passes a receipt from this turn and the same frozen
 * evidence used for OfficeExport. Approval of the workbook does not print it. */
export function createWorkbookPdf(book: { path: string; digest: string }, payload: OfficePayload,
  receipt: (r: PdfReceipt) => void, chinese?: boolean, current?: Current): AgentTool<{ file_path: string }> {
  return filePdf(book, structuredClone(payload), receipt, chinese, current)
}

function filePdf({ path: file, digest }: { path: string; digest: string }, workbook: OfficePayload | undefined,
  receipt?: (r: PdfReceipt) => void, chinese?: boolean, current?: Current): AgentTool<{ file_path: string }> {
  const name = file.slice(0, -5) + '.pdf'
  const zh = chinese ?? /\p{Script=Han}/u.test(file)
  const inputSchema = z.strictObject({
    file_path: z.literal(file).refine(s => s.endsWith(workbook ? '.xlsx' : '.docx') && officeName.safeParse(s.slice(0, -5)).success),
  })
  return defineTool({
    name: 'OfficePDF', kind: 'edit', source: 'work-desktop', inputSchema,
    description: workbook ? 'Create a PDF from this turn’s reviewed workbook with local LibreOffice Calc. Does not overwrite files.'
      : 'Use LibreOffice locally to create a PDF from this turn’s reviewed Word report. Does not overwrite files.',
    subject(i, ctx) {
      inputSchema.parse(i)
      return { tool: 'OfficePDF', kind: 'edit', paths: [path.resolve(ctx.cwd, name)] }
    },
    preview() {
      const lines = [file + ' → ' + name]
      if (workbook) {
        const sheets = workbook.tables.length + 1
        const charts = workbook.chart ? workbook.tables.filter(chartable).length : 0
        lines.push(zh ? '本机 LibreOffice Calc · ' + sheets + ' 张工作表 · ' + charts + ' 张图表'
          : 'Local LibreOffice Calc · ' + sheets + ' sheets · ' + charts + ' charts')
      } else lines.push(zh ? '使用本机 LibreOffice 转换，保留原文件。' : 'Convert with local LibreOffice. Keep the original.')
      return [...lines, 'SHA-256  ' + digest].join('\n')
    },
    async execute(i, ctx) {
      if (!inputSchema.safeParse(i).success) return { isError: true, output: workbook
        ? zh ? '仅可转换本次导出的 Excel 工作簿。' : 'Only this turn’s workbook may be converted.'
        : zh ? '仅可转换本次导出的 Word 报告。' : 'Only this turn’s Word report may be converted.' }
      return exportPdf(ctx, { file, digest, workbook }, name, zh, receipt, current)
    },
  })
}

/** The host supplies the reviewed payload. For PDF-only requests a DOCX
 * exists solely in the isolated Writer profile and never in the project. */
export function createDirectPdf(payload: OfficePayload, receipt: (r: PdfReceipt) => void, current?: Current): AgentTool<{ name: string }> {
  const report = structuredClone(payload)
  const zh = /\p{Script=Han}/u.test(report.title + report.summary)
  const inputSchema = z.strictObject({ name: officeName })
  return defineTool({
    name: 'OfficePDF', kind: 'edit', source: 'work-desktop', inputSchema,
    description: 'Create only the reviewed PDF report with local LibreOffice. Does not overwrite files.',
    subject(i, ctx) {
      const target = inputSchema.parse(i).name + '.pdf'
      return { tool: 'OfficePDF', kind: 'edit', paths: [path.resolve(ctx.cwd, target)] }
    },
    preview(i) {
      const target = inputSchema.parse(i).name + '.pdf'
      const details = zh ? report.tables.length + ' 张数据表 · ' + report.sources.length + ' 项来源'
        : report.tables.length + ' data tables · ' + report.sources.length + ' sources'
      return [
        target, zh ? '使用本机 LibreOffice，仅保存 PDF。' : 'Use local LibreOffice. Save only the PDF.',
        '', report.title, details, report.summary.slice(0, 1000) + (report.summary.length > 1000 ? '…' : ''),
      ].join('\n')
    },
    async execute(i, ctx) {
      const parsed = inputSchema.safeParse(i)
      if (!parsed.success) return { isError: true, output: zh ? '请输入不含目录和扩展名的安全文件名。' : 'Use a safe filename without a directory or file extension.' }
      return exportPdf(ctx, { report }, parsed.data.name + '.pdf', zh, receipt, current)
    },
  })
}
