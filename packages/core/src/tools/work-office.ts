import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { defineTool, type AgentTool, type ToolContext } from './types'
import { markFileWritten } from './read-state'
import { errCode } from './fs-errors'
import { chartable } from './work-office-chart'
import { reportDocx, reportXlsx } from './work-office-report'

export interface OfficePayload {
  chart?: boolean
  title: string
  summary: string
  sections: { heading: string; body: string }[]
  sources: { label: string; ref: string; digest?: string }[]
  tables: { comparison?: true; measure?: string; path: string; columns: string[]; values: (string | number | null)[][]; summary: string }[]
}
export interface OfficeReceipt {
  path: string
  bytes: number
  digest: string
  format: 'docx' | 'xlsx'
}

export const officeName = z.string().min(1).max(80).regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_ ()（）-]*$/u)
  .refine(s => s === s.trim() && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(s.normalize('NFKC')))
  .describe('Base filename without directory or extension. Use letters, digits, spaces, parentheses, hyphens or underscores.')

const inputSchema = z.strictObject({
  name: officeName,
  format: z.enum(['docx', 'xlsx', 'both']),
})
type Input = z.infer<typeof inputSchema>

class OfficeError extends Error {
  constructor(readonly zh: string, en: string) { super(en) }
}

function exportError(e: unknown, zh: boolean, cancelled?: boolean) {
  if (cancelled) return zh ? '已取消导出。' : 'Export cancelled.'
  if (e instanceof OfficeError) return zh ? e.zh : e.message
  const code = errCode(e)
  if (code === 'EEXIST') return zh ? '同名文件已存在，请改用其他名称。' : 'File already exists. Choose a new name.'
  if (code) return zh ? '无法创建 Office 文件（' + code + '）。' : 'Could not create the Office files (' + code + ').'
  return zh ? '未能生成 Office 文件。' : 'Office export failed.'
}

function targets(input: Input) {
  const formats: OfficeReceipt['format'][] = input.format === 'both' ? ['docx', 'xlsx'] : [input.format]
  return formats.map(format => ({ path: input.name + '.' + format, format }))
}

export function checkOfficePayload(p: OfficePayload) {
  if (!p.title.trim() || p.tables.length > 24 || JSON.stringify(p).length > 2_000_000)
    throw new OfficeError('请检查报告标题或缩小报告范围。', 'Invalid or oversized report.')
  for (const table of p.tables) {
    if (!table.columns.length || table.columns.length > 64 || table.columns.some(c => c.length > 32767) || table.values.length > 200 ||
        table.values.some(row => row.length !== table.columns.length || row.some(cell =>
          typeof cell === 'number' ? !Number.isFinite(cell) : cell !== null && (typeof cell !== 'string' || cell.length > 32767))))
      throw new OfficeError('请检查表格行列数及单元格内容。', 'Invalid or oversized data table. Check the row widths, values and limits.')
  }
}

function permit(ctx: ToolContext, target: string) {
  ctx.signal?.throwIfAborted()
  if (ctx.editDenied?.(target) || ctx.readDenied?.(target, 'Write'))
    throw new OfficeError('工作区规则禁止写入此文件。', 'Writing this file is denied by workspace rules.')
  ctx.signal?.throwIfAborted()
}

type Identity = { dev: bigint; ino: bigint }
const same = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino
async function removeOwned(file: string, identity: Identity) {
  try {
    const current = await fs.lstat(file, { bigint: true })
    if (current.isFile() && same(current, identity)) await fs.unlink(file)
  } catch (e) {
    if (errCode(e) !== 'ENOENT') throw e
  }
}

/** Stage all files before exposing any. An exclusive hard link publishes the
 * completed file without replacing even a dangling symlink. On failure remove
 * only our own inodes, never any file concurrently installed by another writer. */
type Fresh = () => Promise<boolean>
async function publish(p: OfficePayload, input: Input, ctx: ToolContext, fresh?: Fresh) {
  const verify = async () => {
    if (fresh && !await fresh()) throw new OfficeError('来源或权限已变更，已停止导出。', 'Sources or permissions changed during export.')
  }
  const root = path.resolve(ctx.cwd)
  const first = await fs.lstat(root, { bigint: true })
  if (!first.isDirectory() || await fs.realpath(root) !== root)
    throw new OfficeError('工作区必须是实际目录。', 'Choose a real workspace directory.')
  const checkRoot = async () => {
    const current = await fs.lstat(root, { bigint: true })
    if (!current.isDirectory() || !same(first, current))
      throw new OfficeError('工作区已变更，请重新检查目标。', 'The workspace changed. Review the destination again.')
  }
  const files = targets(input)
  for (const file of files) {
    const target = path.join(root, file.path)
    permit(ctx, target)
    try {
      await fs.lstat(target)
      throw new OfficeError('同名文件已存在，请改用其他名称。', 'File already exists. Choose a new name.')
    } catch (e) {
      if (errCode(e) !== 'ENOENT') throw e
    }
  }
  const staged: { temp: string; target: string; identity: Identity; published: boolean }[] = []
  const results: OfficeReceipt[] = []
  try {
    for (const file of files) {
      const target = path.join(root, file.path)
      const temp = path.join(root, '.ode-export-' + randomUUID() + '.tmp')
      permit(ctx, target)
      const bytes = file.format === 'docx' ? reportDocx(p) : reportXlsx(p)
      await checkRoot()
      const handle = await fs.open(temp, 'wx', 0o600)
      try {
        const identity = await handle.stat({ bigint: true })
        staged.push({ temp, target, identity, published: false })
        await handle.writeFile(bytes, { signal: ctx.signal })
        await handle.sync()
      } finally { await handle.close() }
      results.push({ ...file, bytes: bytes.length, digest: createHash('sha256').update(bytes).digest('hex') })
    }
    for (const entry of staged) {
      await verify()
      await checkRoot()
      const st = await fs.lstat(entry.temp, { bigint: true })
      if (!st.isFile() || !same(entry.identity, st) || st.nlink !== 1n)
        throw new OfficeError('临时文件已变更。', 'The staged Office file changed.')
      permit(ctx, entry.target)
      await fs.link(entry.temp, entry.target)
      entry.published = true
    }
    await checkRoot()
    for (const entry of staged) {
      const st = await fs.lstat(entry.target, { bigint: true })
      if (!st.isFile() || !same(entry.identity, st) || st.nlink !== 2n)
        throw new OfficeError('导出目标已变更。', 'The Office export destination changed.')
      await removeOwned(entry.temp, entry.identity)
    }
    await verify()
    ctx.signal?.throwIfAborted()
    return results
  } catch (e) {
    // Attempt every cleanup even if one of the files is now locked.
    const cleanup = await Promise.allSettled(staged.flatMap(entry => {
      const paths = entry.published ? [entry.target, entry.temp] : [entry.temp]
      return paths.map(file => removeOwned(file, entry.identity))
    }))
    if (cleanup.some(item => item.status === 'rejected'))
      throw new OfficeError('未能清理所有导出文件，请检查工作区。', 'Could not clean up all export files. Check the workspace.')
    throw e
  }
}

/** The coordinator supplies the actual results. A model may pick the name and
 * file types, never substitute a table or provide raw Office markup. */
export function createWorkOffice(payload: OfficePayload, receipt: (r: OfficeReceipt) => void, fresh?: Fresh): AgentTool<Input> {
  const report = structuredClone(payload)
  const zh = /\p{Script=Han}/u.test(report.title + report.summary)
  const charts = report.chart ? report.tables.filter(chartable).length : 0
  return defineTool({
    name: 'OfficeExport',
    description: 'Create the reviewed Word report, Excel workbook or both in the current workspace. Does not overwrite files.',
    kind: 'edit', inputSchema,
    subject: (i, ctx) => ({ tool: 'OfficeExport', kind: 'edit', paths: targets(inputSchema.parse(i)).map(f => path.resolve(ctx.cwd, f.path)) }),
    preview(i) {
      const names = targets(inputSchema.parse(i)).map(f => f.path)
      const details = zh ? report.tables.length + ' 张数据表 · ' + report.sources.length + ' 项来源'
        : report.tables.length + ' data tables · ' + report.sources.length + ' sources'
      const chart = report.chart ? [charts && i.format !== 'docx'
        ? zh ? 'Excel 包含 ' + charts + ' 张可编辑图表' : 'Excel includes ' + charts + ' editable chart(s)'
        : zh ? '无法生成所需的 Excel 图表' : 'Cannot create the requested Excel chart'] : []
      return [...names, '', report.title, details, ...chart, report.summary.slice(0, 1000) + (report.summary.length > 1000 ? '…' : '')].join('\n')
    },
    async execute(i, ctx) {
      const parsed = inputSchema.safeParse(i)
      if (!parsed.success) return { isError: true, output: zh ? '请输入不含目录和扩展名的安全文件名。' : 'Use a safe filename without a directory or file extension.' }
      let files: OfficeReceipt[]
      try {
        checkOfficePayload(report)
        if (report.chart && (parsed.data.format === 'docx' || !charts))
          throw new OfficeError('无法生成 Excel 图表。请导出 Excel，提供 2 至 20 行完整分组数据，首列为短名称，第二列为数值。',
            'Excel charts need an Excel export and 2–20 complete groups with short labels and numeric values.')
        files = await publish(report, parsed.data, ctx, fresh)
      } catch (e) {
        return { isError: true, output: exportError(e, zh, ctx.signal?.aborted) }
      }
      for (const file of files) {
        markFileWritten(ctx, path.resolve(ctx.cwd, file.path))
        receipt({ ...file })
      }
      return { output: JSON.stringify({ files }) }
    },
  })
}
