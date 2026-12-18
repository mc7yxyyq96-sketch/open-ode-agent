
import fs from 'node:fs'
import path from 'node:path'
import {
  gitStatus,
  gitStage,
  gitUnstage,
  gitDiff,
  gitCommit,
  GitError,
  listWorktrees,
  createWorktree,
  mergeWorktree,
  removeWorktree,
  getWorktree,
  MERGE_STRATEGIES,
  type MergeStrategy,
} from '@ode/core'
import { Hono } from 'hono'
import type {
  GitStatusResponse,
  GitPathsBody,
  GitCommitBody,
  GitCommitResponse,
  WorktreesResponse,
  CreateWorktreeBody,
  MergeWorktreeBody,
  MergeWorktreeResponse,
  RemoveWorktreeBody,
  RemoveWorktreeResponse,
} from './protocol'
import type { LiveSession } from './live-session'

/** git status / stage / diff / commit and task worktrees (never pushes). Returns the helpers other routes share. */
export function gitRoutes(app: Hono, d: { live: Map<string, LiveSession> }) {
  const { live } = d
  // ---- git: local status / stage / unstage / diff / commit; there is no push endpoint ----
  const dirOf = (q: unknown): string | { error: string } => {
    if (typeof q !== 'string' || !path.isAbsolute(q)) return { error: 'cwd must be an absolute path' }
    const cwd = path.resolve(q)
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return { error: `not a directory: ${cwd}` }
    return cwd
  }
  const gitFail = (c: any, e: unknown) => {
    if (e instanceof GitError) {
      const status =
        e.code === 'not-a-repo' || e.code === 'not-found'
          ? 404
          : ['nothing-staged', 'conflicts', 'no-commits', 'dirty', 'dirty-target', 'unmerged', 'nothing-to-merge', 'busy', 'verification-required', 'verification-stale'].includes(e.code)
            ? 409
            : e.code === 'failed'
              ? 500
              : 400
      return c.json({ error: e.message, code: e.code, ...(e.files ? { files: e.files } : {}) }, status)
    }
    return c.json({ error: (e as Error)?.message ?? String(e) }, 500)
  }
  app.get('/api/git/status', async (c) => {
    const cwd = dirOf(c.req.query('cwd'))
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    try {
      return c.json({ cwd, status: await gitStatus(cwd) } satisfies GitStatusResponse)
    } catch (e) {
      if (e instanceof GitError && e.code === 'not-a-repo') return c.json({ cwd, status: null } satisfies GitStatusResponse)
      return gitFail(c, e)
    }
  })
  for (const op of ['stage', 'unstage'] as const)
    app.post(`/api/git/${op}`, async (c) => {
      const b = (await c.req.json().catch(() => ({}))) as GitPathsBody
      const cwd = dirOf(b.cwd)
      if (typeof cwd !== 'string') return c.json(cwd, 400)
      try {
        const status = await (op === 'stage' ? gitStage : gitUnstage)(cwd, b.paths)
        return c.json({ cwd, status } satisfies GitStatusResponse)
      } catch (e) {
        return gitFail(c, e)
      }
    })
  app.get('/api/git/diff', async (c) => {
    const cwd = dirOf(c.req.query('cwd'))
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    const file = c.req.query('path')
    if (!file) return c.json({ error: 'path is required' }, 400)
    try {
      return c.json(await gitDiff(cwd, file, c.req.query('staged') === '1'))
    } catch (e) {
      return gitFail(c, e)
    }
  })
  app.post('/api/git/commit', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as GitCommitBody
    const cwd = dirOf(b.cwd)
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    if (typeof b.message !== 'string') return c.json({ error: 'message is required' }, 400)
    try {
      const r = await gitCommit(cwd, { message: b.message, all: b.all === true })
      return c.json(r satisfies GitCommitResponse)
    } catch (e) {
      return gitFail(c, e)
    }
  })
  // ---- task worktrees: list / create / merge back / remove; never pushes ----
  app.get('/api/worktrees', async (c) => {
    const cwd = dirOf(c.req.query('cwd'))
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    try {
      return c.json((await listWorktrees(cwd)) satisfies WorktreesResponse)
    } catch (e) {
      if (e instanceof GitError && e.code === 'not-a-repo') return c.json({ root: null, worktrees: [] } satisfies WorktreesResponse)
      return gitFail(c, e)
    }
  })
  app.post('/api/worktrees', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as CreateWorktreeBody
    const cwd = dirOf(b.cwd)
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    try {
      return c.json(await createWorktree(cwd, { name: typeof b.name === 'string' ? b.name : undefined, base: typeof b.base === 'string' ? b.base : undefined }), 201)
    } catch (e) {
      return gitFail(c, e)
    }
  })
  /** a worktree that a running turn is using can't be merged (rebase rewrites it) or removed */
  const busyIn = (wtPath: string) => [...live.values()].some((l) => l.busy && (l.cwd === wtPath || l.cwd.startsWith(wtPath + path.sep)))
  app.post('/api/worktrees/:id/merge', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as MergeWorktreeBody
    const cwd = dirOf(b.cwd)
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    if (b.strategy !== undefined && !MERGE_STRATEGIES.includes(b.strategy as MergeStrategy)) return c.json({ error: `bad strategy ${b.strategy}` }, 400)
    try {
      const w = await getWorktree(cwd, c.req.param('id'))
      if (busyIn(w.path)) throw new GitError('a session is still working in this worktree; wait for it or stop it first', 'busy')
      const r = await mergeWorktree(cwd, w.id, { strategy: b.strategy, message: typeof b.message === 'string' ? b.message : undefined, commitPending: b.commitPending === true })
      return c.json(r satisfies MergeWorktreeResponse)
    } catch (e) {
      return gitFail(c, e)
    }
  })
  app.post('/api/worktrees/:id/remove', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as RemoveWorktreeBody
    const cwd = dirOf(b.cwd)
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    try {
      const w = await getWorktree(cwd, c.req.param('id'))
      if (busyIn(w.path)) throw new GitError('a session is still working in this worktree; wait for it or stop it first', 'busy')
      const r = await removeWorktree(cwd, w.id, { force: b.force === true })
      for (const l of live.values()) if (!l.busy && (l.cwd === w.path || l.cwd.startsWith(w.path + path.sep))) l.session = undefined
      return c.json(r satisfies RemoveWorktreeResponse)
    } catch (e) {
      return gitFail(c, e)
    }
  })

  return { dirOf, gitFail }
}
