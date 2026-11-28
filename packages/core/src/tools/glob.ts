import fs from 'node:fs'
import { z } from 'zod'
import picomatch from 'picomatch'
import { defineTool } from './types'
import { rel, resolvePath, runRg } from './util'
import { folderProblem } from './fs-errors'

const MAX_RESULTS = 200

export const globTool = defineTool({
  name: 'Glob',
  kind: 'read',
  description: 'Find files by glob pattern (e.g. "**/*.ts"). Respects .gitignore. Returns paths relative to the workspace.',
  inputSchema: z.object({
    pattern: z.string(),
    path: z.string().optional().describe('Directory to search (default: workspace)'),
  }),
  subject: (i, ctx) => ({ tool: 'Glob', kind: 'read', paths: [resolvePath(ctx.cwd, i.path ?? '.')] }),
  async execute(i, ctx) {
    const dir = resolvePath(ctx.cwd, i.path ?? '.')
    // a missing / unreadable folder or a file: ripgrep would fail to start in it ("spawn …/rg ENOENT")
    if (!fs.existsSync(dir)) return { output: `Folder not found: ${i.path ?? ctx.cwd}`, isError: true }
    const bad = await folderProblem(dir, i.path ?? ctx.cwd)
    if (bad) return { output: bad, isError: true }
    const r = await runRg(['--files', '--no-require-git', '--sort', 'path'], dir, ctx.signal)
    if (r.code > 1) return { output: r.stderr || 'glob failed', isError: true }
    const isMatch = picomatch(i.pattern, { dot: true })
    const files = r.stdout.split('\n').filter(Boolean).filter((f) => isMatch(f) || (!i.pattern.includes('/') && isMatch(f.split('/').pop()!)))
    if (!files.length) return { output: 'No files found' }
    const shown = files.slice(0, MAX_RESULTS).map((f) => rel(ctx.cwd, resolvePath(dir, f)))
    return { output: shown.join('\n') + (files.length > MAX_RESULTS ? `\n(${files.length - MAX_RESULTS} more)` : '') }
  },
})
