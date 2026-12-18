import { randomUUID } from 'node:crypto'
import { DEFAULT_TASK_LIMITS, loadSettings, redactAs, rerunSplitChildToEnd, sessionTaskLimits, z, type SplitTaskState } from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import type { SplitRetry, SplitRetryList } from './protocol-split'
import { retryChild, type RetryChildDeps } from './split-retry-child'
import { splitSources, type SplitBrief } from './split-retry-source'
import { retryStore, type StoredRetry } from './split-retry-store'

const request = z.object({
  toolCallId: z.string().min(1).max(512),
  taskId: z.string().min(1).max(520),
  requestId: z.string().regex(/^[a-zA-Z0-9._:-]{1,128}$/),
}).strict()

type Running = { row: StoredRetry; controller: AbortController; done: Promise<void> }

function visible({ source: _source, ...row }: StoredRetry): SplitRetry { return row }
function clean(task: SplitTaskState, id: string): SplitRetry['task'] {
  const { prompt: _prompt, ...rest } = task
  return {
    ...rest, id, description: redactAs(task.description, 'reply'),
    ...(task.diff ? { diff: redactAs(task.diff, 'diff') } : {}),
    ...(task.report ? { report: redactAs(task.report, 'output').slice(0, 32_000) } : {}),
    ...(task.error ? { error: redactAs(task.error, 'output').slice(0, 4096) } : {}),
  }
}

export function splitRetryRoutes(app: Hono, d: RetryChildDeps & {
  home: string
  checkParent?(id: string): Pick<StoredRetry, 'sessionId' | 'toolCallId' | 'taskId' | 'source'> | undefined
  getLive(id: string): LiveSession | undefined
  spendRefusal(c: { json(b: unknown, status: 402): Response }, parent: LiveSession): Response | undefined
}) {
  const log = retryStore(d.store)
  const jobs = new Map<string, Running>()
  let closing = false

  const update = ({ row }: Running, patch: Partial<StoredRetry>) => {
    Object.assign(row, patch, { updatedAt: Date.now() })
    log.update(row)
  }
  function stop(job: Running) {
    job.controller.abort()
    update(job, { status: 'stopping' })
  }
  async function run(job: Running, parent: LiveSession, brief: SplitBrief) {
    const { row, controller } = job
    const signal = controller.signal
    const worker = retryChild(d, parent, row.taskId, brief.prompt, controller, (childSessionId, waiting) => {
      if (!signal.aborted) update(job, { childSessionId, status: waiting ? 'awaiting' : 'running' })
    })
    try {
      // The previous branch is a receipt, not a prerequisite. The new worktree
      // comes from committed HEAD even if that branch was merged or discarded.
      const result = await rerunSplitChildToEnd(parent.cwd, {
        id: row.taskId, description: brief.description.trim() || 'Split task', prompt: brief.prompt, subagent_type: brief.subagent_type,
      }, worker, {
        signal,
        onEvent(event) {
          if (event.type !== 'split.task' || event.task.status !== 'running') return
          update(job, { status: signal.aborted ? 'stopping' : 'running', task: clean(event.task, row.taskId) })
        },
      })
      const task = clean(result.task, row.taskId)
      if (signal.aborted) {
        task.status = 'interrupted'
        if (task.tests === 'passed') task.tests = 'not-reported'
      }
      update(job, { task, status: task.status })
    } catch (e) {
      const status = signal.aborted ? 'interrupted' : 'failed'
      update(job, { status, task: clean({ ...row.task, status, error: e instanceof Error ? e.message : String(e) }, row.taskId) })
    } finally {
      jobs.delete(row.id)
    }
  }

  const path = '/api/sessions/:id/split-retries'
  app.get(path, c => {
    const sessionId = c.req.param('id')
    const session = d.store.get(sessionId)
    if (!session) return c.json({ error: 'Session not found' }, 404)
    const call = c.req.query('toolCallId') || undefined
    const rows = log.list(sessionId, call)
    const current = rows.length ? splitSources(session, call) : undefined
    const result: SplitRetryList = { retries: rows.filter(row => current?.get(row.toolCallId)?.fingerprint === row.source).map(visible) }
    const check = d.checkParent?.(sessionId)
    const parent = check ?? log.parent(sessionId)
    const original = parent && d.store.get(parent.sessionId)
    if (parent && original && splitSources(original, parent.toolCallId).get(parent.toolCallId)?.fingerprint === parent.source)
      result.parent = { sessionId: parent.sessionId, toolCallId: parent.toolCallId, taskId: parent.taskId, ...(check ? { check: true } : {}) }
    return c.json(result)
  })

  app.post(path, async c => {
    const parsed = request.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'Expected toolCallId, taskId and requestId', code: 'bad-request' }, 400)
    const { toolCallId, taskId, requestId } = parsed.data
    const sessionId = c.req.param('id')
    const session = d.store.get(sessionId)
    if (!session || session.meta.parentId) return c.json({ error: 'Parent session not found' }, 404)
    const source = splitSources(session, toolCallId).get(toolCallId)
    const brief = source?.tasks.get(taskId)
    if (!source || !brief) return c.json({ error: 'Original Split task not found', code: 'not-found' }, 404)
    if (brief.from?.length) return c.json({ error: 'Replan this handoff with its original upstream changes.', code: 'handoff-required' }, 409)
    const existing = log.find(sessionId, requestId)
    if (existing) {
      if (existing.taskId !== taskId || existing.toolCallId !== toolCallId || existing.source !== source.fingerprint)
        return c.json({ error: 'Request id used for a different task', code: 'request-conflict' }, 409)
      return c.json(visible(existing))
    }
    if (closing) return c.json({ error: 'Server shutting down' }, 503)
    const parent = d.getLive(sessionId)!
    if (parent.mode === 'plan' || parent.busy || log.parent(sessionId))
      return c.json({ error: 'Choose an idle main chat outside plan mode.', code: 'busy' }, 409)
    const refused = d.spendRefusal(c, parent)
    if (refused) return refused
    const max = sessionTaskLimits(loadSettings(parent.cwd, d.home).subagentParallel).taskLimits?.maxWriters ?? DEFAULT_TASK_LIMITS.maxWriters
    const previous = log.list(sessionId, toolCallId).find(r => r.source === source.fingerprint && r.taskId === taskId && r.task.branch)?.task.branch ?? brief.branch
    const now = Date.now()
    const row: StoredRetry = {
      sessionId, toolCallId, taskId, requestId, id: randomUUID(), source: source.fingerprint,
      previous, status: 'queued', createdAt: now, updatedAt: now,
      task: { id: taskId, status: 'queued', description: redactAs(brief.description, 'reply'), tests: 'not-reported' },
    }
    // The cap and duplicate check share the SQLite insert, including across desktop and CLI servers.
    if (!log.insert(row, max)) {
      const same = log.find(sessionId, requestId)
      if (same?.taskId === taskId && same.toolCallId === toolCallId && same.source === source.fingerprint) return c.json(visible(same))
      return c.json({ error: 'Task already retrying or concurrent retry limit reached', code: 'busy' }, 409)
    }
    const job: Running = { row, controller: new AbortController(), done: Promise.resolve() }
    jobs.set(row.id, job)
    // The server owns this task past the lifetime of the originating HTTP request.
    job.done = run(job, parent, brief)
    return c.json(visible(row), 202)
  })

  app.post('/api/sessions/:id/split-retries/:retryId/stop', c => {
    const sessionId = c.req.param('id')
    const retryId = c.req.param('retryId')
    const job = jobs.get(retryId)
    if (job?.row.sessionId !== sessionId) {
      const found = log.list(sessionId).some(row => row.id === retryId)
      return found ? c.json({ error: 'Retry is no longer active here', code: 'inactive' }, 409) : c.json({ error: 'Retry not found' }, 404)
    }
    if (!job.controller.signal.aborted) stop(job)
    return c.json(visible(job.row), 202)
  })

  // Retry checkouts are temporary. Never start another turn there, even through a reopened transcript.
  for (const action of ['messages', 'plan/execute', 'goal', 'fork', 'compact', 'rewind', 'rewind/undo']) {
    app.post(`/api/sessions/:id/${action}`, async (c, next) => {
      const id = c.req.param('id')
      if (log.parent(id)) return c.json({ error: 'This retry transcript is read-only. Use the original chat.' }, 409)
      if ((action.startsWith('rewind') || action === 'compact') && log.busy(id))
        return c.json({ error: 'Stop active retries before changing the original history.' }, 409)
      await next()
    })
  }
  app.delete('/api/sessions/:id', async (c, next) => {
    const id = c.req.param('id')
    if (log.busy(id))
      return c.json({ error: 'Stop active retries before deleting this chat.' }, 409)
    await next()
    if (c.res.ok) log.unlink(id)
  })
  async function close() {
    closing = true
    const running = [...jobs.values()]
    for (const job of running) stop(job)
    await Promise.allSettled(running.map(job => job.done))
  }
  return { close, children: log.children, isTranscript: (id: string) => !!log.parent(id) }
}
