/** BL-070: `RepoMap` tool — a ranked, token-budgeted skeleton of the codebase. */
import { z } from 'zod'
import fs from 'node:fs'
import path from 'node:path'
import { defineTool } from './types'
import { rel, resolvePath } from './util'
import { buildRepoMap, renderRepoMap, REPO_MAP_LIMITS } from '../codeintel/repo-map'

export const REPO_MAP_TOOL = 'RepoMap'

export const repoMapTool = defineTool({
  name: REPO_MAP_TOOL,
  kind: 'read',
  description:
    'Map of the codebase: the most connected source files (ranked by imports and references) with key declarations and line numbers, within a token budget. Use it first in an unfamiliar repo or before a change across files, then Read the lines you need. `focus` centers the map. Covers TS/JS, Python, Go, Rust, Java, C/C++.',
  inputSchema: z.object({
    path: z.string().optional().describe('Folder to map (default: the workspace)'),
    focus: z.array(z.string()).max(20).optional().describe('Files, folders or symbol names to rank first and around'),
    max_tokens: z.number().int().min(REPO_MAP_LIMITS.minTokens).max(REPO_MAP_LIMITS.maxTokens).optional().describe(`Size budget (default ${REPO_MAP_LIMITS.defaultTokens})`),
  }),
  subject: (i, ctx) => ({ tool: REPO_MAP_TOOL, kind: 'read', paths: [resolvePath(ctx.cwd, i.path ?? '.')] }),
  async execute(i, ctx) {
    const dir = resolvePath(ctx.cwd, i.path ?? '.')
    let st: fs.Stats
    try {
      st = fs.statSync(dir)
    } catch {
      return { output: `No such folder: ${i.path}`, isError: true }
    }
    if (!st.isDirectory()) return { output: `${i.path} is a file — RepoMap maps folders. Use Read for a single file.`, isError: true }
    const focus = (i.focus ?? []).map((f) => (path.isAbsolute(f) ? f : f.includes('/') || /\.\w+$/.test(f) ? path.relative(dir, path.resolve(ctx.cwd, f)) || f : f))
    const map = await buildRepoMap(dir, { focus, signal: ctx.signal, ...(ctx.readDenied ? { exclude: (f: string) => ctx.readDenied!(path.join(dir, f), REPO_MAP_TOOL) } : {}) })
    const label = rel(ctx.cwd, dir) === '.' ? path.basename(dir) : rel(ctx.cwd, dir)
    return { output: renderRepoMap(map, { maxTokens: i.max_tokens, label }).text }
  },
})
