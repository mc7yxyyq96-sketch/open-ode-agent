/** merge / discard / ordered-merge for retained Split branches (never pushes). */
import {
  splitBranchStates,
  mergeSplitBranch,
  discardSplitBranch,
  mergeSplitOrdered,
  checkSplitRerun,
  rerunSplitChildToEnd,
  type IsolatedTask,
} from '@ode/core'
import { Hono } from 'hono'
import type {
  SplitBranchStatesBody,
  SplitBranchStatesResponse,
  MergeSplitBranchBody,
  MergeSplitBranchResponse,
  DiscardSplitBranchBody,
  DiscardSplitBranchResponse,
  MergeSplitOrderedBody,
  MergeSplitOrderedResponse,
  RerunSplitChildBody,
  RerunSplitChildResponse,
  CreateSessionBody,
} from './protocol'
import type { WithSplitProof } from './split-checks'
import type { LiveSession } from './live-session'

/** Builds the child runner for a re-run (live session or an injected fake); `null` = no runner wired (501). */
export type SplitRerunRunner = (b: RerunSplitChildBody) => IsolatedTask | null

/** (tests/embedding): createApp option to run re-run children with a fake instead of a live session. */
export interface SplitRerunOptions {
  splitRerunTask?: IsolatedTask
}

/** Live runner: a re-run child is a fresh chat session in the new worktree (like best-of runs); its
 *  transcript stays in the session list so approvals and the full log remain reachable. */
export function splitRerunner(d: {
  inject?: IsolatedTask
  hasProvider: () => boolean
  openSession: (b: CreateSessionBody) => Promise<{ l: LiveSession } | { error: Record<string, unknown>; status: number }>
  runTurn: (l: LiveSession, text: string) => Promise<string | undefined>
}): SplitRerunRunner {
  return (b) => {
    if (d.inject) return d.inject
    if (!d.hasProvider()) return null
    return async function* liveRerun(_id, task, wt) {
      const r = await d.openSession({ cwd: wt.path, ...(b.mode ? { mode: b.mode } : {}) })
      if ('error' in r) return { output: String(r.error.error ?? 'could not start the re-run session'), isError: true }
      const l = r.l
      if (l.mode === 'plan') return { output: 'the workspace default mode is plan, which cannot change files; pick another mode to re-run', isError: true }
      l.busy = true
      const reason = await d.runTurn(l, task.prompt)
      yield* []
      const answer = l.lastAnswer.trim()
      return { output: answer || l.lastError || `the turn ended (${reason ?? 'unknown'})`, isError: reason !== 'stop' }
    }
  }
}

export function splitRoutes(
  app: Hono,
  d: {
    dirOf: (q: unknown) => string | { error: string }
    gitFail: (c: any, e: unknown) => Response | Promise<Response>
    withProof: WithSplitProof
    /** how a re-run child executes (same IsolatedTask shape Split uses) */
    rerunner?: SplitRerunRunner
  },
) {
  const { dirOf, gitFail } = d
  const rerunning = new Set<string>()
  app.post('/api/split/states', async (c) => {
    const b = (await c.req.json().catch(() => undefined)) as SplitBranchStatesBody | undefined
    const cwd = dirOf(b?.cwd)
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    if (!Array.isArray(b?.branches)) return c.json({ error: 'branches array required' }, 400)
    try {
      return c.json(await splitBranchStates(cwd, b.branches) satisfies SplitBranchStatesResponse)
    } catch (e) {
      return gitFail(c, e)
    }
  })
  app.post('/api/split/merge', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as MergeSplitBranchBody
    const cwd = dirOf(b.cwd)
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    if (typeof b.branch !== 'string' || !b.branch.trim()) return c.json({ error: 'branch required' }, 400)
    try {
      const branch = b.branch.trim()
      const response = await d.withProof(cwd, [branch], b.checkId, proof => mergeSplitBranch(cwd, branch, { proof }))
      return c.json(response satisfies MergeSplitBranchResponse)
    } catch (e) {
      return gitFail(c, e)
    }
  })
  app.post('/api/split/discard', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as DiscardSplitBranchBody
    const cwd = dirOf(b.cwd)
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    if (typeof b.branch !== 'string' || !b.branch.trim()) return c.json({ error: 'branch required' }, 400)
    try {
      return c.json(await discardSplitBranch(cwd, b.branch.trim()) satisfies DiscardSplitBranchResponse)
    } catch (e) {
      return gitFail(c, e)
    }
  })
  app.post('/api/split/merge-ordered', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as MergeSplitOrderedBody
    const cwd = dirOf(b.cwd)
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    if (!Array.isArray(b.branches) || !b.branches.length || b.branches.some((x) => typeof x !== 'string' || !x.trim()))
      return c.json({ error: 'branches must be a non-empty string array' }, 400)
    try {
      const branches = b.branches.map(x => x.trim())
      const response = await d.withProof(cwd, branches, b.checkId, proof => mergeSplitOrdered(cwd, branches, { proof }))
      return c.json(response satisfies MergeSplitOrderedResponse)
    } catch (e) {
      return gitFail(c, e)
    }
  })
  app.post('/api/split/rerun', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as RerunSplitChildBody
    const cwd = dirOf(b.cwd)
    if (typeof cwd !== 'string') return c.json(cwd, 400)
    const bad = checkSplitRerun(b)
    if (bad) return c.json({ error: bad, code: 'bad-request' }, 400)
    if ((b.mode as string) === 'plan') return c.json({ error: 'plan mode cannot change files; pick another mode to re-run', code: 'bad-request' }, 400)
    const runTask = d.rerunner?.(b) ?? null
    if (!runTask) return c.json({ error: 'Re-run needs a model provider; set an API key first', code: 'no-runner' }, 501)
    const key = `${cwd}\0${b.branch ?? b.id ?? b.prompt.slice(0, 200)}`
    if (rerunning.has(key)) return c.json({ error: 'this task is already re-running', code: 'busy' }, 409)
    rerunning.add(key)
    try {
      const r = await rerunSplitChildToEnd(cwd, { prompt: b.prompt, ...(b.description ? { description: b.description } : {}), ...(b.branch ? { branch: b.branch.trim() } : {}), ...(b.id ? { id: b.id } : {}) }, runTask, { signal: c.req.raw.signal })
      return c.json(r satisfies RerunSplitChildResponse)
    } catch (e) {
      return gitFail(c, e)
    } finally {
      rerunning.delete(key)
    }
  })
}
