import {
  forkSession,
  type SessionStore,
  reviewList,
  reviewDiff,
  ReviewError,
  type ReviewScope,
  dismissInterrupted,
  onSecretsChanged,
} from '@ode/core'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { ActivityEvent, ReviewListResponse, ReviewDiffResponse, JobOutputResponse, PermissionAnswerBody, QuestionAnswerBody, ForkBody, ForkResponse, SessionDetail, DismissInterruptedResponse, WireEvent } from './protocol'
import { LiveSession, type Listener } from './live-session'
import { rewindRoutes } from './rewind-routes'
import { answerCheck, answerOptions } from './approvals-routes'

/** What session routes need from `createApp` (split out of app.ts, BL-342). */
export interface SessionRouteDeps {
  store: SessionStore
  live: Map<string, LiveSession>
  getLive: (id: string) => LiveSession | undefined
  detail: (l: LiveSession) => SessionDetail
  gitFail: (c: any, e: unknown) => Response
  activityListeners: Set<(a: ActivityEvent) => void>
  heartbeatMs?: number
  home?: string // INV-2e: plain-copy attempts go under `<home>/.ode/attempts`
}

/** review, rewind, fork, approvals / questions, jobs, helpers, abort and the two live event streams */
export function sessionRoutes(app: Hono, d: SessionRouteDeps): void {
  const { store, live, getLive, detail, gitFail, activityListeners } = d
  // ---- review (BL-041): changed files for this turn / this session / the working tree, one diff per file ----
  const reviewFail = (c: any, e: unknown) => {
    if (e instanceof ReviewError) return c.json({ error: e.message, code: e.code }, e.code === 'not-found' ? 404 : 400)
    return gitFail(c, e)
  }
  const reviewArgs = (l: LiveSession, q: (k: string) => string | undefined) => {
    const idx = q('index')
    return {
      store,
      checkpoints: store.checkpoints,
      sessionId: l.id,
      cwd: l.cwd,
      scope: (q('scope') ?? 'turn') as ReviewScope,
      ...(idx !== undefined && idx !== '' ? { index: Number(idx) } : {}),
    }
  }
  app.get('/api/sessions/:id/review', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    try {
      return c.json((await reviewList(reviewArgs(l, (k) => c.req.query(k)))) satisfies ReviewListResponse)
    } catch (e) {
      return reviewFail(c, e)
    }
  })
  app.get('/api/sessions/:id/review/diff', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    try {
      return c.json((await reviewDiff({ ...reviewArgs(l, (k) => c.req.query(k)), path: c.req.query('path') ?? '' })) satisfies ReviewDiffResponse)
    } catch (e) {
      return reviewFail(c, e)
    }
  })
  rewindRoutes(app, { store, getLive, live, home: d.home })

  // fork: a new, independent session with the history up to a user message (the source is untouched)
  app.post('/api/sessions/:id/fork', async (c) => {
    const id = c.req.param('id')
    const src = store.get(id)
    if (!src) return c.json({ error: 'not found' }, 404)
    if (src.meta.parentId) return c.json({ error: 'sub-agent transcripts cannot be forked; fork the parent session' }, 400)
    const b = (await c.req.json().catch(() => ({}))) as Partial<ForkBody>
    const index = b.index === undefined || b.index === null ? undefined : Number(b.index)
    // mid-turn the tail is still being written; earlier user messages are clean boundaries
    if (live.get(id)?.busy && (index === undefined || index >= src.messages.length)) return c.json({ error: 'stop the running turn before forking the whole conversation' }, 409)
    try {
      const r = forkSession({ store, sessionId: id, index, ...(typeof b.title === 'string' && b.title.trim() ? { title: b.title.trim().slice(0, 200) } : {}) })
      if (src.meta.plugins && !r.meta.plugins) store.updateMeta(r.meta.id, { plugins: [...src.meta.plugins] })
      const l = getLive(r.meta.id)!
      const res: ForkResponse = { session: detail(l), prompt: r.prompt, copied: r.copied, checkpoints: r.checkpoints }
      return c.json(res, 201)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
  })

  app.post('/api/sessions/:id/permissions/:requestId', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l?.session) return c.json({ error: 'not found' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as PermissionAnswerBody
    if (!['approve', 'approve_always', 'deny'].includes(b.decision)) return c.json({ error: 'bad decision' }, 400)
    if (b.scope !== undefined && !(['session', 'project', 'local', 'user'] as unknown[]).includes(b.scope)) return c.json({ error: 'scope must be session, project, local or user' }, 400)
    const rid = c.req.param('requestId')
    if (!l.session.pendingRequests().includes(rid)) {
      const done = l.answered.get(rid, 'approval')
      return done ? c.json(done, 409) : c.json({ error: 'no such pending request' }, 404)
    }
    const bad = answerCheck(l, rid, b) // INV-7c/7d: a deny reason, an edited draft
    if (bad) return c.json(bad, 400)
    l.session.respond(rid, b.decision, b.message, answerOptions(b))
    return c.json({ ok: true })
  })

  app.post('/api/sessions/:id/questions/:requestId', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l?.session) return c.json({ error: 'not found' }, 404)
    const b = (await c.req.json().catch(() => null)) as QuestionAnswerBody | null
    const rid = c.req.param('requestId')
    if (!l.session.pendingQuestions().some((q) => q.requestId === rid)) {
      const done = l.answered.get(rid, 'question')
      return done ? c.json(done, 409) : c.json({ error: 'no such pending question' }, 404)
    }
    try {
      l.session.answerQuestion(rid, b as QuestionAnswerBody)
    } catch (e: any) {
      return c.json({ error: e?.message ?? String(e) }, 400)
    }
    return c.json({ ok: true })
  })

  app.get('/api/sessions/:id/jobs', (c) => {
    const l = getLive(c.req.param('id'))
    return l ? c.json(l.jobList()) : c.json({ error: 'not found' }, 404)
  })

  app.get('/api/sessions/:id/jobs/:jobId/output', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const jobId = c.req.param('jobId')
    if (!l.jobs.get(jobId)) return c.json({ error: 'no such job' }, 404)
    const since = Math.max(0, Number(c.req.query('since') ?? 0) || 0)
    const r = l.jobs.read(jobId, { since })
    // cap one response; the client pages with `next`
    const max = 200_000
    const output = r.output.length > max ? r.output.slice(0, max) : r.output
    const start = r.next - r.output.length
    return c.json({ ...r, output, next: start + output.length } satisfies JobOutputResponse)
  })

  app.post('/api/sessions/:id/jobs/:jobId/kill', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const jobId = c.req.param('jobId')
    if (!l.jobs.get(jobId)) return c.json({ error: 'no such job' }, 404)
    return c.json(await l.jobs.kill(jobId))
  })

  // BL-115c: background helpers
  app.get('/api/sessions/:id/helpers', (c) => {
    const l = getLive(c.req.param('id'))
    return l ? c.json(l.helpers.list()) : c.json({ error: 'not found' }, 404)
  })

  app.post('/api/sessions/:id/helpers/:helperId/stop', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const h = await l.helpers.stop(c.req.param('helperId'))
    return h ? c.json(h) : c.json({ error: 'no such helper' }, 404)
  })

  app.post('/api/sessions/:id/helpers/:helperId/steer', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const hid = c.req.param('helperId')
    if (!l.helpers.get(hid)) return c.json({ error: 'no such helper' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as { text?: unknown }
    if (typeof b.text !== 'string' || !b.text.trim()) return c.json({ error: 'text is required' }, 400)
    try {
      return c.json(l.helpers.steer(hid, b.text))
    } catch (e: any) {
      return c.json({ error: e?.message ?? String(e) }, 409)
    }
  })

  /** BL-301b: "Not now" on the Continue card: close the unanswered tool calls and drop the marker (sending a message does the same) */
  app.post('/api/sessions/:id/interrupted/dismiss', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    if (l.busy) return c.json({ ok: true, dismissed: false } satisfies DismissInterruptedResponse)
    return c.json({ ok: true, dismissed: dismissInterrupted(store, l.id, { live: false }) } satisfies DismissInterruptedResponse)
  })

  app.post('/api/sessions/:id/abort', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    l.controller?.abort()
    return c.json({ ok: true, wasBusy: l.busy })
  })

  /** BL-084: every session's turn starts, waits on the user, and finishes (no replay; GET /api/sessions has the current state) */
  app.get('/api/activity', (c) =>
    streamSSE(c, async (stream) => {
      const queue: ActivityEvent[] = []
      let wake: (() => void) | undefined
      let closed = false
      const f = (a: ActivityEvent) => {
        queue.push(a)
        wake?.()
      }
      activityListeners.add(f)
      // INV-7j: a newly saved key → the desktop reloads its secret hints at once
      const offSecrets = onSecretsChanged(() => f({ kind: 'secrets', sessionId: '', cwd: '', at: new Date().toISOString() }))
      stream.onAbort(() => {
        closed = true
        offSecrets()
        activityListeners.delete(f)
        wake?.()
      })
      await stream.writeSSE({ event: 'hello', data: '{}' })
      const hb = setInterval(() => void stream.writeSSE({ event: 'ping', data: '' }).catch(() => {}), d.heartbeatMs ?? 15000)
      try {
        while (!closed) {
          while (queue.length) await stream.writeSSE({ data: JSON.stringify(queue.shift()!) })
          if (closed) break
          await new Promise<void>((r) => (wake = r))
          wake = undefined
        }
      } finally {
        clearInterval(hb)
        offSecrets()
        activityListeners.delete(f)
      }
    }),
  )

  app.get('/api/sessions/:id/events', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const since = Number(c.req.header('last-event-id') ?? c.req.query('since') ?? 0)
    return streamSSE(c, async (stream) => {
      const queue: WireEvent[] = []
      let wake: (() => void) | undefined
      const listener: Listener = (e) => {
        queue.push(e)
        wake?.()
      }
      // Replay the running turn so a client that (re)connects mid-turn sees pending approvals.
      // BL-127: background helpers ask while the chat is idle too; a client that connects then still gets their open approvals
      const open = new Set(l.session?.pendingRequests() ?? [])
      const replay = l.busy || since ? l.buffer.filter((e) => e.seq > since) : l.buffer.filter((e) => e.type === 'permission.request' && open.has(e.requestId))
      l.listeners.add(listener)
      let closed = false
      stream.onAbort(() => {
        closed = true
        l.listeners.delete(listener)
        wake?.()
      })
      await stream.writeSSE({ event: 'message', data: JSON.stringify({ type: 'hello', busy: l.busy, seq: l.seq }) })
      for (const e of replay) await stream.writeSSE({ id: String(e.seq), data: JSON.stringify(e) })
      const hb = setInterval(() => void stream.writeSSE({ event: 'ping', data: '' }).catch(() => {}), d.heartbeatMs ?? 15000)
      try {
        while (!closed) {
          while (queue.length) {
            const e = queue.shift()!
            await stream.writeSSE({ id: String(e.seq), data: JSON.stringify(e) })
          }
          if (closed) break
          await new Promise<void>((r) => (wake = r))
          wake = undefined
        }
      } finally {
        clearInterval(hb)
        l.listeners.delete(listener)
      }
    })
  })
}
