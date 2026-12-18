import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { z } from 'zod'
import { decodePng } from '../context/image-resize'
import { errCode } from './fs-errors'
import { markFileWritten } from './read-state'
import { defineTool, type AgentTool } from './types'
import { desktopBinary, DesktopError, publishDesktop, runDesktop } from './work-desktop'
import { graphicChart } from './work-graphic-chart'
import { officeName, type OfficePayload } from './work-office'

export interface GraphicReceipt {
  path: string
  bytes: number
  digest: string
  format: 'png'
}

type Chart = ReturnType<typeof graphicChart>
const failed = () => new DesktopError('Inkscape 未能生成有效的 PNG 图表。', 'Inkscape did not produce a valid PNG chart.')

// Bound dimensions before decoding. Verify all CRCs, require one complete
// image and reject any bytes after IEND. The generic decoder also checks
// the DEFLATE stream and scanline filters.
function validatePng(png: Buffer, { width, height }: Chart) {
  if (png.length < 45 || png.toString('latin1', 12, 16) !== 'IHDR' ||
    png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) throw failed()
  let offset = 8, end = false
  while (offset < png.length) {
    if (end || offset + 12 > png.length) throw failed()
    const size = png.readUInt32BE(offset)
    const tag = png.toString('latin1', offset + 4, offset + 8)
    const tail = offset + 8 + size
    if (tail + 4 > png.length || crc32(png.subarray(offset + 4, tail)) !== png.readUInt32BE(tail)) throw failed()
    if (tag === 'IHDR' && (offset !== 8 || size !== 13)) throw failed()
    if (tag === 'IEND') {
      if (size !== 0) throw failed()
      end = true
    }
    offset = tail + 4
  }
  if (!end || !decodePng(png)) throw failed()
}

async function render(root: string, chart: Chart, signal?: AbortSignal) {
  const override = process.env.OPENODE_INKSCAPE_PATH
  const files = override !== undefined ? [override] : process.platform === 'win32'
    ? ['C:\\Program Files\\Inkscape\\bin\\inkscape.com', 'C:\\Program Files\\Inkscape\\bin\\inkscape.exe']
    : process.platform === 'darwin' ? ['/Applications/Inkscape.app/Contents/MacOS/inkscape']
    : ['/usr/bin/inkscape', '/usr/local/bin/inkscape']
  const exe = await desktopBinary(root, files)
  if (!exe) throw new DesktopError('未找到 Inkscape，请安装后重试。', 'Inkscape is unavailable. Install it to export a PNG.')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ode-inkscape-'))
  try {
    await fs.writeFile(path.join(dir, 'chart.svg'), chart.svg, { flag: 'wx', mode: 0o600, signal })
    await runDesktop(exe, ['--export-type=png', '--export-area-page', '--export-filename=chart.png', 'chart.svg'], dir, {
      INKSCAPE_PROFILE_DIR: path.join(dir, 'profile'), XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir, XDG_DATA_HOME: dir,
    }, failed(), signal)
    const result = path.join(dir, 'chart.png')
    const stat = await fs.lstat(result)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) throw failed()
    const png = await fs.readFile(result, { signal })
    if (png.length !== stat.size) throw failed()
    validatePng(png, chart)
    return png
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }) }
}

/** Build once from the host receipt, so approval and rendering use exactly
 * the same data. The only model input is a project-local filename stem. */
export function createWorkGraphic(payload: OfficePayload, receipt: (r: GraphicReceipt) => void,
  current?: () => Promise<boolean>): AgentTool<{ name: string }> {
  const zh = /\p{Script=Han}/u.test(payload.title + payload.summary)
  const inputSchema = z.strictObject({ name: officeName })
  const prepared = (() => {
    try { return graphicChart(payload, zh) }
    catch (e) { return e instanceof DesktopError ? e : failed() }
  })()
  const explain = (error: DesktopError) => zh ? error.zh : error.message
  return defineTool({
    name: 'OfficeGraphic', kind: 'edit', source: 'work-desktop', inputSchema,
    description: 'Export one reviewed data chart as PNG with local Inkscape. Never overwrites files.',
    subject(i, ctx) {
      return { tool: 'OfficeGraphic', kind: 'edit', paths: [path.resolve(ctx.cwd, inputSchema.parse(i).name + '.png')] }
    },
    preview(i) {
      const file = inputSchema.parse(i).name + '.png'
      if (prepared instanceof DesktopError) return file + '\n' + explain(prepared)
      return [file, (zh ? '本机 Inkscape · 仅保存 PNG · ' : 'Local Inkscape · PNG only · ') +
        prepared.width + ' × ' + prepared.height, '', ...prepared.preview].join('\n')
    },
    async execute(i, ctx) {
      const parsed = inputSchema.safeParse(i)
      if (!parsed.success) return { isError: true, output: zh ? '请输入不含目录和扩展名的文件名。' : 'Use a filename without a directory or extension.' }
      if (prepared instanceof DesktopError) return { isError: true, output: explain(prepared) }
      const name = parsed.data.name + '.png'
      try {
        const saved = await publishDesktop(ctx, name, 'graphic', async (root, check) => {
          await check()
          return render(root, prepared, ctx.signal)
        }, current)
        markFileWritten(ctx, path.resolve(ctx.cwd, name))
        const png = { ...saved, format: 'png' as const }
        receipt({ ...png })
        return { output: JSON.stringify({ files: [png] }) }
      } catch (e) {
        if (ctx.signal?.aborted) return { isError: true, output: zh ? '已取消 PNG 导出。' : 'PNG export cancelled.' }
        const error = e instanceof DesktopError ? e : errCode(e) === 'EEXIST'
          ? new DesktopError('同名文件已存在，请改用其他名称。', 'The file already exists. Choose a new name.')
          : new DesktopError('请检查文件权限和 Inkscape。', 'Check file permissions and Inkscape.')
        return { isError: true, output: explain(error) }
      }
    },
  })
}
