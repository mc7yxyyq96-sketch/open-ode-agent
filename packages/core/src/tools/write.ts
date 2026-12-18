import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { defineTool } from './types'
import { rel, resolvePath, simpleDiff } from './util'
import { writeContent } from './line-endings'
import { fileErrorText } from './fs-errors'
import { externalModifyError, markFileWritten, wasFileRead } from './read-state'
import { replaceFile } from './safe-write'

async function kind(p: string) {
  return fs.stat(p).then((st) => (st.isDirectory() ? 'dir' : 'file'), () => undefined)
}

export const writeTool = defineTool({
  name: 'Write',
  kind: 'edit',
  description: 'Write a file (creates or overwrites). An existing file must be Read first in this session. Prefer Edit for changes to existing files.',
  inputSchema: z.object({
    file_path: z.string().describe('Path to the file'),
    content: z.string().describe('Full file content'),
  }),
  subject: (i, ctx) => ({ tool: 'Write', kind: 'edit', paths: [resolvePath(ctx.cwd, i.file_path)] }),
  async preview(i, ctx) {
    const abs = resolvePath(ctx.cwd, i.file_path)
    const old = await fs.readFile(abs, 'utf8').catch(() => undefined)
    return `${rel(ctx.cwd, abs)}\n${simpleDiff(old ?? '', writeContent(old, i.content))}`
  },
  async execute(i, ctx) {
    const abs = resolvePath(ctx.cwd, i.file_path)
    const was = await kind(abs)
    if (was === 'dir') return { output: fileErrorText({ code: 'EISDIR' }, i.file_path, 'write'), isError: true }
    if (was && !wasFileRead(ctx, abs))
      return { output: `File ${i.file_path} already exists. Read it before overwriting.`, isError: true }
    if (was) {
      const modErr = externalModifyError(ctx, abs, i.file_path)
      if (modErr) return { output: modErr, isError: true }
    }
    // overwriting a \r\n (or BOM) file keeps its line breaks and BOM (line-endings.ts)
    const old = await fs.readFile(abs, 'utf8').catch(() => undefined)
    // no permission, a file where a folder should be, a locked file, a full disk: say so (fs-errors.ts);
    // a failed write leaves the old file whole (safe-write.ts)
    try {
      await fs.mkdir(path.dirname(abs), { recursive: true })
      await replaceFile(abs, writeContent(old, i.content))
    } catch (e) {
      return { output: fileErrorText(e, i.file_path, 'write'), isError: true }
    }
    markFileWritten(ctx, abs)
    // Match Read, which treats a trailing newline as a terminator, not an extra line.
    const lines = i.content ? i.content.split('\n').length - Number(i.content.endsWith('\n')) : 0
    return { output: `Wrote ${lines} ${lines === 1 ? 'line' : 'lines'} to ${rel(ctx.cwd, abs)}` }
  },
})
