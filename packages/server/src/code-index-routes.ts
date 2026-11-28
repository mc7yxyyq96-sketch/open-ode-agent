import fs from 'node:fs'
import path from 'node:path'
import { clearCodeIndex, codeIndexStatus, rebuildCodeIndex, warmCodeIndex } from '@ode/core'
import type { Hono } from 'hono'
import type { CodeIndexClearResponse, CodeIndexResponse, CodeIndexWarmResponse } from './protocol'

/**
 * BL-070c: Code index — the RepoMap / code-tools index of a folder (status, rebuild, clear its cache).
 * BL-MODE-6: `POST /api/code-index/warm` starts loading it in the background when a coding chat opens a project.
 * (Split out of app.ts, routes unchanged.)
 */
/** an absolute, existing folder from a query / body value, or the error to answer with (400) */
export const indexDir = (q: string | undefined): string | { error: string } => {
  if (!q || !path.isAbsolute(q)) return { error: 'cwd must be an absolute path' }
  const dir = path.resolve(q)
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return { error: `not a directory: ${dir}` }
  return dir
}

export function codeIndexRoutes(app: Hono, d: { home: string; env: NodeJS.ProcessEnv }) {
  const bodyDir = async (c: { req: { json(): Promise<unknown> } }) => {
    const b = (await c.req.json().catch(() => ({}))) as { cwd?: unknown } | null
    return indexDir(typeof b?.cwd === 'string' ? b.cwd : undefined)
  }
  app.get('/api/code-index', async (c) => {
    const dir = indexDir(c.req.query('cwd'))
    if (typeof dir !== 'string') return c.json(dir, 400)
    return c.json((await codeIndexStatus(dir)) satisfies CodeIndexResponse)
  })
  app.post('/api/code-index/rebuild', async (c) => {
    const dir = await bodyDir(c)
    if (typeof dir !== 'string') return c.json(dir, 400)
    try {
      return c.json((await rebuildCodeIndex(dir)) satisfies CodeIndexResponse)
    } catch (e: any) {
      return c.json({ error: `couldn’t index ${dir}: ${e?.message ?? e}` }, 500)
    }
  })
  app.post('/api/code-index/warm', async (c) => {
    const dir = await bodyDir(c)
    if (typeof dir !== 'string') return c.json(dir, 400)
    return c.json(warmCodeIndex(dir, { env: d.env, home: d.home }) satisfies CodeIndexWarmResponse)
  })
  app.delete('/api/code-index', async (c) => {
    if (c.req.query('all') === '1') return c.json((await clearCodeIndex()) satisfies CodeIndexClearResponse)
    const dir = indexDir(c.req.query('cwd'))
    if (typeof dir !== 'string') return c.json(dir, 400)
    const r = await clearCodeIndex(dir)
    return c.json({ ...r, status: await codeIndexStatus(dir) } satisfies CodeIndexClearResponse)
  })
}
