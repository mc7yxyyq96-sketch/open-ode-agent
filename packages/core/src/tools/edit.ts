import fs from 'node:fs/promises'
import { z } from 'zod'
import { defineTool } from './types'
import { rel, resolvePath, simpleDiff } from './util'
import { editStrings } from './line-endings'
import { resolveEditMatch } from './edit-fuzzy'
import { fileErrorText } from './fs-errors'
import { externalModifyError, markFileWritten, wasFileRead } from './read-state'
import { replaceFile } from './safe-write'

function countOccurrences(haystack: string, needle: string) {
  if (!needle) return 0
  let n = 0
  let i = haystack.indexOf(needle)
  while (i !== -1) { n++; i = haystack.indexOf(needle, i + needle.length) }
  return n
}

export const editTool = defineTool({
  name: 'Edit',
  kind: 'edit',
  description: 'Replace an exact string in a file. old_string must be unique in the file unless replace_all is true. The file must be Read first.',
  inputSchema: z.object({
    file_path: z.string(),
    old_string: z.string().describe('Exact text to replace'),
    new_string: z.string().describe('Replacement text'),
    replace_all: z.boolean().optional().describe('Replace every occurrence'),
  }),
  subject: (i, ctx) => ({ tool: 'Edit', kind: 'edit', paths: [resolvePath(ctx.cwd, i.file_path)] }),
  async preview(i, ctx) {
    const abs = resolvePath(ctx.cwd, i.file_path)
    const old = await fs.readFile(abs, 'utf8').catch(() => undefined)
    if (old === undefined) return `${rel(ctx.cwd, abs)}\n- ${i.old_string}\n+ ${i.new_string}`
    const e = editStrings(old, i.old_string, i.new_string, countOccurrences)
    const resolved = resolveEditMatch(old, e.oldString, e.newString, i.old_string, i.new_string)
    if (!resolved.count) return `${rel(ctx.cwd, abs)}\n- ${i.old_string}\n+ ${i.new_string}`
    const next = i.replace_all ? old.split(resolved.oldString).join(resolved.newString) : old.replace(resolved.oldString, () => resolved.newString)
    return `${rel(ctx.cwd, abs)}\n${simpleDiff(old, next)}`
  },
  async execute(i, ctx) {
    const abs = resolvePath(ctx.cwd, i.file_path)
    if (!wasFileRead(ctx, abs)) return { output: `Read ${i.file_path} before editing it.`, isError: true }
    const modErr = externalModifyError(ctx, abs, i.file_path)
    if (modErr) return { output: modErr, isError: true }
    let text: string
    try {
      text = await fs.readFile(abs, 'utf8')
    } catch (e) {
      return { output: fileErrorText(e, i.file_path, 'read'), isError: true }
    }
    if (i.old_string === i.new_string) return { output: 'old_string and new_string are identical.', isError: true }
    // a \r\n file: the model's \n breaks are matched and written as \r\n (line-endings.ts), with unambiguous fuzzy fallback
    const exact = editStrings(text, i.old_string, i.new_string, countOccurrences)
    const { oldString, newString, count: n } = resolveEditMatch(text, exact.oldString, exact.newString, i.old_string, i.new_string)
    if (n === 0) return { output: `old_string not found in ${i.file_path}.`, isError: true }
    if (n > 1 && !i.replace_all)
      return { output: `old_string occurs ${n} times in ${i.file_path}. Add more context to make it unique, or set replace_all.`, isError: true }
    const next = i.replace_all ? text.split(oldString).join(newString) : text.replace(oldString, () => newString)
    // a read-only or locked file, a full disk: say so (fs-errors.ts); a failed write leaves the file as it was (safe-write.ts)
    try {
      await replaceFile(abs, next)
    } catch (e) {
      return { output: fileErrorText(e, i.file_path, 'write'), isError: true }
    }
    markFileWritten(ctx, abs)
    return { output: `Edited ${rel(ctx.cwd, abs)} (${i.replace_all ? n : 1} replacement${(i.replace_all ? n : 1) > 1 ? 's' : ''})\n${simpleDiff(text, next)}` }
  },
})
