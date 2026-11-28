import fs from 'node:fs/promises'
import { z } from 'zod'
import { defineTool } from './types'
import { resolvePath } from './util'
import { imageMediaType, imageSize, MAX_IMAGE_BYTES } from '../context/images'
import { readLine } from './line-endings'
import { fileErrorText } from './fs-errors'
import { markFileRead } from './read-state'

export const MAX_READ_LINES = 2000
const MAX_LINE = 2000

export const readTool = defineTool({
  name: 'Read',
  kind: 'read',
  description: `Read a file from the filesystem. Returns up to ${MAX_READ_LINES} lines with line numbers (cat -n format). Use offset/limit for long files. Images (png, jpg, gif, webp) are attached as pictures when your model can see them.`,
  inputSchema: z.object({
    file_path: z.string().describe('Path to the file (absolute or relative to the workspace)'),
    offset: z.number().int().min(1).optional().describe('1-based line to start from'),
    limit: z.number().int().min(1).optional().describe(`Number of lines to read (max ${MAX_READ_LINES})`),
  }),
  subject: (i, ctx) => ({ tool: 'Read', kind: 'read', paths: [resolvePath(ctx.cwd, i.file_path)] }),
  async execute(i, ctx) {
    const abs = resolvePath(ctx.cwd, i.file_path)
    let text: string
    try {
      const st = await fs.stat(abs)
      if (st.isDirectory()) return { output: `${i.file_path} is a directory. Use Glob to list files.`, isError: true }
      const mediaType = imageMediaType(abs)
      if (mediaType) {
        const buf = await fs.readFile(abs)
        const size = imageSize(buf)
        if (size) {
          markFileRead(ctx, abs, st.mtimeMs)
          const kb = Math.max(1, Math.round(buf.byteLength / 1024))
          const big = buf.byteLength > MAX_IMAGE_BYTES ? ' It is too large to attach as a picture.' : ''
          return {
            output: `Image file ${abs} (${mediaType.slice(6)}, ${size.width}×${size.height}, ${kb} KB).${big}`,
            images: [{ path: abs, mediaType, width: size.width, height: size.height, bytes: buf.byteLength }],
          }
        }
      }
      text = await fs.readFile(abs, 'utf8')
      markFileRead(ctx, abs, st.mtimeMs)
    } catch (e) {
      // no permission, a file in the path, a locked file… say which (fs-errors.ts), not always "not found"
      return { output: fileErrorText(e, i.file_path, 'read'), isError: true }
    }
    // \r\n files are shown with plain line breaks and no BOM; Edit / Write put them back (line-endings.ts)
    const all = text.replace(/^\uFEFF/, '').split('\n').map(readLine)
    if (all.length > 1 && all[all.length - 1] === '') all.pop()
    const start = (i.offset ?? 1) - 1
    const limit = Math.min(i.limit ?? MAX_READ_LINES, MAX_READ_LINES)
    const slice = all.slice(start, start + limit)
    if (!slice.length) return { output: text.length === 0 ? '(empty file)' : `(no lines at offset ${i.offset})` }
    let out = slice
      .map((l, n) => `${String(start + n + 1).padStart(6)}\t${l.length > MAX_LINE ? l.slice(0, MAX_LINE) + '…' : l}`)
      .join('\n')
    if (start + limit < all.length) out += `\n\n(${all.length - start - limit} more lines; use offset=${start + limit + 1} to continue)`
    return { output: out }
  },
})
