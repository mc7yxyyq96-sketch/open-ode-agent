import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { defineTool, truncate } from './types'
import { resolvePath, runRg } from './util'
import { folderProblem } from './fs-errors'

export const grepTool = defineTool({
  name: 'Grep',
  kind: 'read',
  description: 'Search file contents with a regex (ripgrep). Respects .gitignore. output_mode: files_with_matches (default), content, or count.',
  inputSchema: z.object({
    pattern: z.string().describe('Regular expression'),
    path: z.string().optional(),
    glob: z.string().optional().describe('Only search files matching this glob, e.g. "*.ts"'),
    output_mode: z.enum(['content', 'files_with_matches', 'count']).optional(),
    case_insensitive: z.boolean().optional(),
  }),
  subject: (i, ctx) => ({ tool: 'Grep', kind: 'read', paths: [resolvePath(ctx.cwd, i.path ?? '.')] }),
  async execute(i, ctx) {
    const target = resolvePath(ctx.cwd, i.path ?? '.')
    const relTarget = path.relative(ctx.cwd, target)
    const inWorkspace = relTarget === '' || (!relTarget.startsWith('..') && !path.isAbsolute(relTarget))
    const rgTarget = inWorkspace ? (relTarget || '.') : target
    const args = ['--no-require-git', '--color', 'never', '--path-separator', '/', '--sort', 'path']
    const mode = i.output_mode ?? 'files_with_matches'
    if (mode === 'files_with_matches') args.push('-l')
    else if (mode === 'count') args.push('-c')
    else args.push('-n')
    if (i.case_insensitive) args.push('-i')
    if (i.glob) args.push('--glob', i.glob)
    args.push('--', i.pattern, rgTarget)
    // ripgrep runs in the workspace: when that folder was moved or deleted it could not even start
    if (!fs.existsSync(ctx.cwd)) return { output: `Folder not found: ${ctx.cwd}`, isError: true }
    const gone = await folderProblem(ctx.cwd, ctx.cwd)
    if (gone) return { output: gone, isError: true }
    const r = await runRg(args, ctx.cwd, ctx.signal)
    if (r.code === 1) return { output: 'No matches found' }
    if (r.code > 1) return { output: r.stderr.trim() || 'grep failed', isError: true }
    const cleaned = inWorkspace
      ? r.stdout
          .trimEnd()
          .split('\n')
          .map((line) => line.replace(/^\.\//, ''))
          .join('\n')
      : r.stdout.trimEnd()
    return { output: truncate(cleaned) }
  },
})
