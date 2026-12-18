import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import {
  GitError, redactAs, resolveVisualReviewer, runGit, SPEND_LIMIT_CODE, validVisualSpec, verifySplitCandidate, z,
  type AgentEvent, type SplitMergeProof, type VisionReviewer, type VisualSpec,
} from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import { checkStore, type CheckRecord } from './split-check-store'
import { coordinateSplitRepair } from './split-coordinate'
import type { RetryChildDeps } from './split-retry-child'
import { splitSources, type SplitSource } from './split-retry-source'
import { retryStore } from './split-retry-store'
import { runSplitTests, splitTestCommands } from './split-test-runner'
import { inspectSplitVisual, inspectionVerdict, visualPassed } from './split-visual'
import { pinVisualDestination } from './visual-destination'
import type { SplitCheck, SplitCheckEvent, SplitCheckStatus, StartSplitCheckBody } from './protocol-split'

const startSchema = z.object({
  requestId: z.string().regex(/^[a-zA-Z0-9._:-]{1,128}$/),
  toolCallId: z.string().min(1).max(512),
  branches: z.array(z.string().max(128).regex(/^agent\/split-[a-zA-Z0-9_-]+$/)).min(1).max(6),
  command: z.string().refine(c => splitTestCommands.includes(c)),
  maxRepairs: z.number().int().min(0).max(2),
  visual: z.custom<VisualSpec>(validVisualSpec).optional(),
}).strict()
const decisionSchema = z.object({
  approvalId: z.string().uuid(), allow: z.boolean(), visual: z.literal(true).optional(),
  vision: z.literal(true).optional(), stack: z.literal(true).optional(),
}).strict()
type Usage = Extract<AgentEvent, { type: 'usage' }>
type Deps = RetryChildDeps & {
  home: string
  getLive(id: string): LiveSession | undefined
  canSpendVision(): boolean
  usageCost(l: LiveSession, e: Usage): number | undefined
  logUsage(l: LiveSession, e: Usage, costUSD?: number): void
}
type Owner = { taskId: string; branch: string; description: string; prompt: string; subagent_type: string; adaptive?: boolean }
type Job = { row: CheckRecord; controller: AbortController; done: Promise<void>; answer?: (allow: boolean) => void }
type Verified = { row: CheckRecord; proof: SplitMergeProof }
const safe = (text: string) => redactAs(text, 'output').slice(0, 16000)
const diff = (text?: string) => text ? redactAs(text, 'diff').slice(0, 12000) : undefined
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i])
const sameVisual = (a?: VisualSpec, b?: VisualSpec) => a?.entry === b?.entry && same(a?.clicks ?? [], b?.clicks ?? []) &&
  a?.expect?.selector === b?.expect?.selector && a?.expect?.text === b?.expect?.text &&
  a?.vision?.goal === b?.vision?.goal && a?.repairLimit === b?.repairLimit &&
  a?.stack?.frontend === b?.stack?.frontend && a?.stack?.backend === b?.stack?.backend &&
  a?.stack?.framework === b?.stack?.framework && a?.stack?.app === b?.stack?.app &&
  same(a?.stack?.files ?? [], b?.stack?.files ?? [])
const cleared = (c: SplitCheck) => !c.visual || (!!c.candidate && c.visualCandidate === c.candidate &&
  (!c.visual.vision || !!c.visualModel && c.visualReport?.review?.model === c.visualModel) && visualPassed(c.visual, c.visualReport))
const stale = () => new GitError('Verification is no longer current. Verify the selected branches again.', 'verification-stale')
export type WithSplitProof = <T>(cwd: string, branches: string[], id: string | undefined, apply: (proof?: SplitMergeProof) => Promise<T>) => Promise<T>

type Pinned = { expectedBase: string; expectedTips: Record<string, string> }
const handoffRequired = 'Verify original upstream branches before their handoffs.'

/** A downstream branch contains the exact commits it inherited. Omitting one
 * would silently deliver code the user did not select. A retry is a different
 * version, even if it happens to produce the same files. */
async function pinHandoffs(cwd: string, src: SplitSource, owners: Owner[]): Promise<Pinned | undefined> {
  const git = async (...args: string[]) => (await runGit(cwd, ['--no-replace-objects', ...args])).trim()
  const expectedBase = await git('rev-parse', '--verify', 'HEAD')
  const expectedTips: Record<string, string> = {}
  const chosen = new Map(owners.map((o, i) => [o.taskId, i]))
  const needed = new Set<string>()
  for (const [i, owner] of owners.entries()) {
    const brief = src.tasks.get(owner.taskId)!
    if (owner.branch !== brief.branch) {
      // Only a new attempt of an independent assignment may replace its original.
      if (brief.from?.length) return
      expectedTips[owner.branch] = await git('show-ref', '--verify', '--hash', 'refs/heads/' + owner.branch)
      continue
    }
    expectedTips[owner.branch] = brief.headSha!
    needed.add(owner.taskId)
    let previous = -1
    for (const id of brief.from ?? []) {
      const position = chosen.get(id)
      if (position === undefined) continue
      if (position >= i || position <= previous) return
      previous = position
    }
  }
  // Walk through already-integrated ancestors too. Only an exact original SHA
  // in the current target can stand in for an unselected parent.
  for (const id of needed) {
    const task = src.tasks.get(id)!
    const position = chosen.get(id)
    if (position !== undefined && owners[position]!.branch !== task.branch) return
    const tip = await git('show-ref', '--verify', '--hash', 'refs/heads/' + task.branch)
    if (tip !== task.headSha) throw stale()
    if (position === undefined && await git('merge-base', expectedBase, tip) !== tip) return
    await git('merge-base', '--is-ancestor', task.baseSha!, tip)
    for (const upstream of task.from ?? []) {
      needed.add(upstream)
      await git('merge-base', '--is-ancestor', src.tasks.get(upstream)!.headSha!, task.baseSha!)
    }
  }
  return { expectedBase, expectedTips }
}

export function splitCheckRoutes(app: Hono, d: Deps) {
  const db = checkStore(d.store)
  const retries = retryStore(d.store)
  const running = new Map<string, Job>()
  const verified = new Map<string, Verified>()
  const merging = new Set<Promise<unknown>>()
  let closing = false
  const source = (sid: string, id: string) => {
    const history = d.store.get(sid)
    return history && splitSources(history, id).get(id)
  }
  const matches = (row: CheckRecord) => source(row.check.sessionId, row.check.toolCallId)?.fingerprint === row.source
  const expose = (row: CheckRecord): SplitCheck => {
    const c = row.check
    if (c.status === 'passed' && !verified.has(c.id)) return { ...c, status: 'stale' }
    return c
  }
  function ownersFor(sid: string, body: StartSplitCheckBody, src: SplitSource) {
    const byBranch = new Map<string, Owner>()
    function add(id: string, branch: string) {
      const brief = src.tasks.get(id)
      if (brief) byBranch.set(branch, { branch, taskId: id, prompt: brief.prompt, description: brief.description, subagent_type: brief.subagent_type, ...(src.adaptive ? { adaptive: true } : {}) })
    }
    for (const [id, b] of src.tasks) if (b.eligible && b.branch) add(id, b.branch)
    for (const r of retries.list(sid, body.toolCallId)) {
      if (r.source === src.fingerprint && r.status === 'done' && r.task.cleaned !== false && r.task.branch)
        add(r.taskId, r.task.branch)
    }
    const owners = body.branches.map(b => byBranch.get(b)).filter((v): v is Owner => !!v)
    if (new Set(owners.map(o => o.taskId)).size !== body.branches.length) return
    return owners
  }

  function record(row: CheckRecord, status: SplitCheckStatus, event: Partial<SplitCheckEvent> = {}) {
    const c = row.check
    const at = Date.now()
    c.status = status
    c.updatedAt = at
    // Complete the in-flight test row in place, preserving its start time.
    const last = c.events.at(-1)
    if ((status === 'testing' || status === 'retesting') && last?.status === status &&
      last.attempt === event.attempt && last.exitCode == null && event.exitCode != null)
      Object.assign(last, event)
    else {
      // Repair numbers and test numbers are distinct. A final verdict covers the entire check.
      const duringRepair = status === 'coordinating' || status === 'repairing' || status === 'awaiting_tool'
      c.events.push({ at, status, attempt: duringRepair ? c.repairs : 0, ...event })
    }
    if (c.events.length > 64) c.events.splice(0, c.events.length - 64)
    db.save(row)
  }
  function expire(sid: string) {
    for (const [id, v] of verified) {
      if (v.row.check.sessionId !== sid) continue
      verified.delete(id)
      record(v.row, 'stale')
    }
  }
  function validParent(parent: LiveSession, row: CheckRecord) {
    if (closing || parent.busy || parent.mode === 'plan' || !matches(row)) throw stale()
  }

  // Candidate inspections run outside a chat turn. Charge the reviewer through
  // the same usage ledger as foreground model calls, including rejected results.
  function metered(parent: LiveSession, reviewer: VisionReviewer) {
    const destination = pinVisualDestination(reviewer.id, d.home)
    let billed = false
    const model: VisionReviewer = { ...reviewer, onUsage(inputTokens, outputTokens) {
      billed = true
      const usage: Usage = { type: 'usage', model: reviewer.id, inputTokens, outputTokens }
      const costUSD = d.usageCost(parent, usage)
      d.logUsage(parent, usage, costUSD)
      parent.spend.inputTokens += inputTokens
      parent.spend.outputTokens += outputTokens
      if (costUSD !== undefined) parent.spend.costUSD = (parent.spend.costUSD ?? 0) + costUSD
      parent.emit(usage, costUSD === undefined ? {} : { costUSD }, false)
    } }
    // A new request may not start once the hard stop holds. A completed
    // model call can still return its receipt if its charge crossed the cap.
    return { reviewer: model, canReview: () => destination() && (billed || d.canSpendVision()) }
  }
  function approval(job: Job, attempt: number): Promise<boolean> {
    const { row, controller: { signal } } = job
    if (signal.aborted) return Promise.resolve(false)
    const c = row.check
    c.approvalId = randomUUID()
    record(row, 'awaiting_test', { attempt })
    return new Promise(resolve => {
      function cancel() { answer(false) }
      function answer(allow: boolean) {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        job.answer = undefined
        c.approvalId = undefined
        resolve(allow)
      }
      const timer = setTimeout(cancel, 10 * 60_000)
      job.answer = answer
      signal.addEventListener('abort', cancel, { once: true })
    })
  }

  async function execute(job: Job, parent: LiveSession, owners: Owner[], pinned?: Pinned) {
    const { row, controller } = job
    const c = row.check
    const signal = controller.signal
    let final: SplitCheckStatus = 'error'
    try {
      const session = await d.ensureSession(parent)
      validParent(parent, row)
      signal.throwIfAborted()
      let review: ReturnType<typeof metered> | undefined
      let sandbox = session.sandbox().policy
      const result = await verifySplitCandidate(parent.cwd, c.branches, {
        signal, maxRepairs: c.maxRepairs, ...pinned,
        progress(e) {
          if (signal.aborted) return
          if (e.branch) c.branch = e.branch
          if (e.files) c.files = e.files.slice(0, 100)
          if (e.diff) c.diff = diff(e.diff)
          if (e.candidate) c.candidate = e.candidate
          if (e.output) c.output = safe(e.output)
          // A command is only running once its one-time approval has been received.
          if (e.phase !== 'testing' && e.phase !== 'retesting' && e.phase !== 'repairing')
            record(row, e.phase, { branch: e.branch, files: e.files?.slice(0, 40) })
        },
        async run(ctx) {
          validParent(parent, row)
          c.candidate = ctx.candidate
          c.files = ctx.files.slice(0, 100)
          c.diff = diff(ctx.diff)
          c.childSessionId = undefined
          c.exitCode = null
          c.visualCandidate = c.visualReport = c.visualRunning = undefined
          // Resolve before asking. Never switch the destination for rendered
          // frames between approval and use, even on an automatic retest.
          const reviewer = c.visual?.vision ? await resolveVisualReviewer(session) : undefined
          c.visualModel = reviewer?.id
          review = reviewer && metered(parent, reviewer)
          sandbox = session.sandbox().policy
          signal.throwIfAborted()
          validParent(parent, row)
          if (parent.session !== session) throw stale()
          const { attempt } = ctx
          const phase = attempt > 1 ? 'retesting' : 'testing'
          const result = await runSplitTests({
            parent, session, signal, worktree: ctx.worktree, command: c.command, home: d.home,
            assertClean: async () => { validParent(parent, row); await ctx.assertClean() },
            approve: async () => {
              const ok = await approval(job, attempt)
              if (ok && !signal.aborted) record(row, phase, { attempt })
              return ok && !signal.aborted
            },
          })
          c.output = safe(result.output)
          c.exitCode = result.exitCode
          if (!signal.aborted && result.exitCode !== null)
            record(row, phase, { attempt, exitCode: result.exitCode, message: c.output.slice(-1800) })
          return { ...result, output: c.output }
        },
        inspect: c.visual ? async ctx => {
          const spec = c.visual!
          validParent(parent, row)
          if (parent.session !== session || c.candidate !== ctx.candidate || c.exitCode !== 0) throw stale()
          c.visualRunning = true
          c.updatedAt = Date.now()
          db.save(row)
          const report = await inspectSplitVisual(ctx, spec, parent, d.store, d.home, { sandbox, ...review })
          signal.throwIfAborted()
          validParent(parent, row)
          if (parent.session !== session) throw stale()
          c.visualRunning = undefined
          c.visualCandidate = ctx.candidate
          c.visualReport = report
          const verdict = inspectionVerdict(spec, report)
          record(row, ctx.attempt > 1 ? 'retesting' : 'testing', {
            attempt: ctx.attempt, candidate: ctx.candidate, visualReport: report, message: verdict.output.slice(0, 1800),
          })
          return verdict
        } : undefined,
        repair: c.maxRepairs ? async ctx => {
          validParent(parent, row)
          c.repairs++
          c.branch = ctx.branch
          c.files = ctx.files.slice(0, 100)
          record(row, 'coordinating', { branch: ctx.branch, files: c.files, exitCode: c.exitCode })
          await coordinateSplitRepair(d, parent, ctx, owners, controller, e => {
            const taskId = owners.find(o => o.branch === e.branch)?.taskId ?? c.taskIds[0]!
            if (e.childSessionId) db.link(e.childSessionId, { sessionId: parent.id, toolCallId: c.toolCallId, taskId, source: row.source })
            if (signal.aborted) return
            c.childSessionId = e.childSessionId
            c.branch = e.branch
            record(row, e.status, { branch: e.branch, childSessionId: e.childSessionId, message: e.message ? safe(e.message).slice(0, 1200) : undefined })
          }, c.visualCandidate === ctx.candidate && c.visualReport?.passed === false ? c.visual : undefined)
          c.childSessionId = undefined
        } : undefined,
      })
      Object.assign(c, {
        candidate: result.candidate, base: result.base, into: result.into, branch: result.branch ?? c.branch,
        recoveryPath: result.recoveryPath, diff: diff(result.diff) ?? c.diff, files: result.files.slice(0, 100),
        output: safe(result.output || c.output), exitCode: result.exitCode, repairs: result.repairs,
        error: result.error ? safe(result.error) : undefined,
      })
      final = result.status
      if (final === 'passed') {
        signal.throwIfAborted()
        validParent(parent, row)
        if (!result.proof || result.exitCode !== 0 || !cleared(c)) throw stale()
        verified.set(c.id, { row, proof: result.proof })
      }
    } catch (e) {
      final = e instanceof GitError && e.code === 'verification-stale' ? 'stale' : 'error'
      c.error = safe(e instanceof Error ? e.message : String(e))
    } finally {
      if (signal.aborted) { final = 'stopped'; verified.delete(c.id) }
      c.active = false
      c.visualRunning = undefined
      c.approvalId = c.childSessionId = undefined
      running.delete(c.id)
      record(row, final, { exitCode: c.exitCode, message: c.error, files: c.files.slice(0, 40) })
    }
  }

  const path = '/api/sessions/:id/split-checks'
  app.get(path, c => {
    const sid = c.req.param('id')
    const history = d.store.get(sid)
    if (!history) return c.json({ error: 'Session not found' }, 404)
    const records = db.list(sid)
    const sources = records.length ? splitSources(history) : undefined
    return c.json({ checks: records.filter(r => sources?.get(r.check.toolCallId)?.fingerprint === r.source).map(expose), commands: splitTestCommands })
  })
  app.post(path, async c => {
    const sid = c.req.param('id')
    const req = startSchema.safeParse(await c.req.json().catch(() => null))
    if (!req.success) return c.json({ error: 'Invalid verification request', code: 'bad-request' }, 400)
    const body = req.data
    const src = source(sid, body.toolCallId)
    if (!src || d.store.get(sid)?.meta.parentId || retries.parent(sid) || db.parent(sid))
      return c.json({ error: 'Original parallel task not found', code: 'not-found' }, 404)
    if (body.visual && !sameVisual(body.visual, src.visual))
      return c.json({ error: 'The visual checks must match the development turn.', code: 'bad-request' }, 400)
    // A retry or older client must not accidentally turn a visual check off.
    if (src.visual) body.visual = src.visual
    const replay = () => {
      const previous = db.find(sid, body.requestId)
      if (!previous) return
      const old = previous.check
      if (old.toolCallId !== body.toolCallId || !same(old.branches, body.branches) || old.command !== body.command ||
        old.maxRepairs !== body.maxRepairs || !sameVisual(old.visual, body.visual) || src.fingerprint !== previous.source)
        return c.json({ error: 'Request id already used', code: 'request-conflict' }, 409)
      return c.json(expose(previous))
    }
    const previous = replay()
    if (previous) return previous
    const parent = d.getLive(sid)
    const busy = () => closing || parent?.busy || parent?.mode === 'plan' || db.busy(sid) || retries.busy(sid)
    if (!parent || busy())
      return c.json({ error: 'Finish active work before verification.', code: 'busy' }, 409)
    const owners = ownersFor(sid, body, src)
    if (!owners) return c.json({ error: 'Select completed branches of the original task.', code: 'bad-request' }, 400)
    let pinned: Pinned | undefined
    if (src.adaptive) {
      const outdated = () => c.json({ error: 'The verified checkout or branch tips changed. Verify again.', code: 'verification-stale' }, 409)
      try { pinned = await pinHandoffs(parent.cwd, src, owners) }
      catch { return outdated() }
      if (!pinned) return c.json({ error: handoffRequired, code: 'handoff-required' }, 409)
      // Git checks yield to the event loop. Read the current receipt and
      // re-validate the parent before consuming a request id or spending budget.
      if (d.getLive(sid) !== parent || source(sid, body.toolCallId)?.fingerprint !== src.fingerprint) return outdated()
      const duplicate = replay()
      if (duplicate) return duplicate
      if (busy()) return c.json({ error: 'Finish active work before verification.', code: 'busy' }, 409)
    }
    if (body.maxRepairs || body.visual?.vision) {
      const refused = d.spendRefusal?.(c, parent)
      if (refused) return refused
      if (body.visual?.vision && !d.canSpendVision())
        return c.json({ error: 'Spending limit reached for the vision reviewer.', code: SPEND_LIMIT_CODE }, 402)
    }
    const now = Date.now()
    const row: CheckRecord = { source: src.fingerprint, check: {
      ...body, id: randomUUID(), sessionId: sid, status: 'preparing', active: true, createdAt: now, updatedAt: now,
      taskIds: owners.map(o => o.taskId), repairs: 0, events: [], files: [], exitCode: null, output: '',
    } }
    if (!db.insert(row)) return c.json({ error: 'Another verification is active.', code: 'busy' }, 409)
    expire(sid)
    const job: Job = { row, controller: new AbortController(), done: Promise.resolve() }
    running.set(row.check.id, job)
    job.done = execute(job, parent, owners, pinned).catch(() => { verified.delete(row.check.id) })
    return c.json(row.check, 202)
  })
  app.post('/api/sessions/:id/split-checks/:checkId/answer', async c => {
    const req = decisionSchema.safeParse(await c.req.json().catch(() => null))
    if (!req.success) return c.json({ error: 'Expected a single approval', code: 'bad-request' }, 400)
    const job = running.get(c.req.param('checkId'))
    if (!job || job.row.check.sessionId !== c.req.param('id') || job.row.check.approvalId !== req.data.approvalId || !job.answer)
      return c.json({ error: 'No such pending request.', code: 'inactive' }, 409)
    // A legacy client only showed the command. Do not take that as consent
    // to start a browser and replay actions on candidate code.
    const visual = job.row.check.visual
    if (req.data.allow && (!!visual !== !!req.data.visual || !!visual?.vision !== !!req.data.vision || !!visual?.stack !== !!req.data.stack))
      return c.json({ error: 'Confirm all visual checks, service launches and screenshot sharing for this attempt.', code: 'visual-consent' }, 409)
    job.answer(req.data.allow)
    return c.json(job.row.check, 202)
  })
  app.post('/api/sessions/:id/split-checks/:checkId/stop', c => {
    const job = running.get(c.req.param('checkId'))
    if (!job || job.row.check.sessionId !== c.req.param('id')) return c.json({ error: 'Verification no longer active.', code: 'inactive' }, 409)
    job.controller.abort()
    return c.json(job.row.check, 202)
  })

  const withProof: WithSplitProof = async (cwd, branches, id, apply) => {
    if (!id) return apply()
    const v = verified.get(id)
    if (!v) throw stale()
    const { row, proof } = v
    const c = row.check
    const parent = d.getLive(c.sessionId)
    if (!parent || resolve(parent.cwd) !== resolve(cwd) || !same(branches, c.branches) || c.status !== 'passed' || !cleared(c)) throw stale()
    validParent(parent, row)
    if (db.busy(c.sessionId) || retries.busy(c.sessionId)) throw new GitError('Another task is running.', 'busy')
    if (db.list(c.sessionId)[0]?.check.id !== id) throw stale()
    verified.delete(id)
    c.active = true
    record(row, 'merging')
    const operation = apply(proof)
    merging.add(operation)
    try {
      const result = await operation
      c.active = false
      record(row, 'merged')
      return result
    } catch (error) {
      c.active = false
      record(row, 'stale')
      throw error
    } finally { merging.delete(operation) }
  }
  app.delete('/api/sessions/:id', async (c, next) => {
    const sid = c.req.param('id')
    if (db.busy(db.parent(sid)?.sessionId ?? sid)) return c.json({ error: 'Stop verification before deleting this chat.', code: 'busy' }, 409)
    await next()
    if (c.res.ok) {
      for (const [key, v] of verified) if (v.row.check.sessionId === sid) verified.delete(key)
      db.deleted(sid)
    }
  })
  for (const action of ['messages', 'plan/execute', 'goal', 'fork', 'compact', 'rewind', 'rewind/undo', 'split-retries']) {
    app.post('/api/sessions/:id/' + action, async (c, next) => {
      const sid = c.req.param('id')!
      if (db.parent(sid)) return c.json({ error: 'This execution record is read-only.', code: 'busy' }, 409)
      if (action !== 'fork' && db.busy(sid))
        return c.json({ error: 'Finish verification before starting a new turn.', code: 'busy' }, 409)
      await next()
    })
  }
  return {
    withProof, children: db.children, parent: db.parent,
    async close() {
      closing = true
      for (const job of running.values()) job.controller.abort()
      await Promise.allSettled([...running.values()].map(j => j.done).concat([...merging].map(p => p.then(() => {}))))
      verified.clear()
    },
  }
}
