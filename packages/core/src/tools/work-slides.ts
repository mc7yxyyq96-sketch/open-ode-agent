import path from 'node:path'
import { z } from 'zod'
import { exportDeck, type SlideReceipt } from './work-desktop'
import { officeName, type OfficePayload } from './work-office'
import { defineTool, type AgentTool } from './types'

export type { SlideReceipt }

/** Only the filename is model-supplied. Freeze the same vetted evidence that
 * was approved for the other reports and publish just the editable deck. */
export function createWorkSlides(payload: OfficePayload, receipt: (r: SlideReceipt) => void,
  current?: () => Promise<boolean>): AgentTool<{ name: string }> {
  const report = structuredClone(payload)
  const zh = /\p{Script=Han}/u.test(report.title + report.summary)
  const inputSchema = z.strictObject({ name: officeName })
  return defineTool({
    name: 'OfficeSlides', kind: 'edit', source: 'work-desktop', inputSchema,
    description: 'Create an editable widescreen PowerPoint report and check it locally with LibreOffice Impress. Never overwrites files.',
    subject(i, ctx) {
      return { tool: 'OfficeSlides', kind: 'edit', paths: [path.resolve(ctx.cwd, inputSchema.parse(i).name + '.pptx')] }
    },
    preview(i) {
      const info = zh ? report.tables.length + ' 张数据表 · ' + report.sources.length + ' 项来源'
        : report.tables.length + ' data tables · ' + report.sources.length + ' sources'
      return [
        inputSchema.parse(i).name + '.pptx',
        zh ? '创建可编辑演示文稿，用本机 LibreOffice Impress 检查后保存。' : 'Create an editable deck and check it with local LibreOffice Impress.',
        '', report.title, info, report.summary.slice(0, 1000) + (report.summary.length > 1000 ? '…' : ''),
      ].join('\n')
    },
    async execute(i, ctx) {
      const parsed = inputSchema.safeParse(i)
      if (!parsed.success) return { isError: true, output: zh ? '请输入不含目录和扩展名的文件名。' : 'Use a filename without a directory or extension.' }
      return exportDeck(ctx, report, parsed.data.name, zh, receipt, current)
    },
  })
}
