import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  discoverLiveFrameworks, frameworkEntry, listLiveEntries, liveStackCommands, loadLiveProject, openLiveBrowser, loadSettings, PermissionEngine, z,
  appendPermissionAudit, auditLogPath, bashTool, launchVisualProject, validLiveStack, visualStackAllowed,
  type LiveStack, type Session,
  type LiveBrowser, type LiveProject, type LiveRequest, type LiveResponse, type LiveSource, type LiveViewport, type SessionStore,
} from '@ode/core'
import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { LiveSession } from './live-session'
import { waitForSessionRebuild } from './live-session-runtime'
import { presetSessionOpts } from './preset-routes'
import { fullAccessGate } from './risk-routes'
import { leafAccess, leafSources, type Leaf } from './leaf-source'

const point = { x: z.number().min(0).lt(1440), y: z.number().min(0).lt(1200) }
const action = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('click'), ...point, expectedSelector: z.string().min(1).max(512).optional() }),
  z.strictObject({ kind: z.literal('pick'), ...point }),
  z.strictObject({ kind: z.literal('scroll'), ...point, deltaY: z.number().min(-4000).max(4000) }),
  z.strictObject({ kind: z.literal('type'), text: z.string().min(1).max(2048) }),
  z.strictObject({ kind: z.literal('locate'), selector: z.string().min(1).max(512) }),
  z.strictObject({ kind: z.literal('key'), key: z.enum(['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) }),
])
const id = z.string().regex(/^[a-f0-9]{64}$/)
const stackSchema = z.custom<LiveStack>(validLiveStack)
const entry = z.string().max(512).regex(/(?:\.html?|(?:^|\/)package\.json|\.py)$/i).refine(p =>
  !/[:\\?#\p{Cc}]/u.test(p) && p.split('/').every(part => part !== '' && !part.startsWith('.')))
const source = z.union([
  z.strictObject({ toolCallId: z.string().min(1).max(512), taskId: z.string().min(1).max(520) }),
  z.strictObject({ checkId: z.uuid() }),
]).optional()
const body = z.strictObject({
  client: z.uuid(),
  request: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('list'), source }),
    z.strictObject({ kind: z.literal('prepare'), source, entry, stack: stackSchema }),
    z.strictObject({ kind: z.literal('open'), source, entry, stack: stackSchema.optional(), approvedDigest: id.optional(), viewport: z.strictObject({
      width: z.number().int().min(320).max(1440), height: z.number().int().min(360).max(1200),
    }) }),
    z.strictObject({ kind: z.literal('frame'), token: id, digest: id, action: action.optional(), refresh: z.literal(true).optional() }),
    z.strictObject({ kind: z.literal('close'), token: id }),
  ]),
})

/** Rebuild the policy at each boundary. An explicit preview does not require
 * access to old conversations. It may only read files already allowed here. */
export function liveReadAccess(l: LiveSession, store: SessionStore, home: string, extra?: 'VisualCheck'): (absolute: string) => boolean {
  try {
    const allow = presetSessionOpts(l, store).toolAllow
    if (allow?.('Read') === false || (extra && allow?.(extra) === false)) return () => false
    const rules = new PermissionEngine({
      cwd: l.cwd, mode: l.mode, fullAccessGate: fullAccessGate(home), rules: loadSettings(l.cwd, home).permissions,
    })
    return absolute => {
      const subject = { kind: 'read' as const, tool: 'Read', paths: [absolute] }
      if (extra) {
        const check = { ...subject, tool: extra }
        if (rules.denyReason(check) || l.session?.permissions.denyReason(check)) return false
      }
      return rules.evaluate(subject).decision === 'allow' && (!l.session || l.session.permissions.evaluate(subject).decision === 'allow')
    }
  } catch { return () => false }
}

const messages = {
  live_invalid: [400, 'Invalid preview request.'],
  live_denied: [403, 'This project can no longer be read.'],
  live_busy: [409, 'A browser operation is still pending.'],
  live_stale: [409, 'The project changed. Refresh the frame before interacting.'],
  live_closed: [410, 'This preview is no longer open.'],
  live_source: [409, 'This independent preview is not available. Check the task or verification state.'],
  live_project: [422, 'The local project is unavailable or unsupported.'],
  live_stack: [422, 'Check the project, installed dependencies, execution permissions and service health.'],
  live_changed: [409, 'This snapshot is no longer approved. Review both services again.'],
  live_limit: [429, 'Close another preview before starting this one.'],
  live_browser: [503, 'The private browser is unavailable or stopped.'],
} as const
class Failure extends Error {
  constructor(readonly code: keyof typeof messages) { super(messages[code][1]) }
}
const inaccessible = () => new Failure('live_denied')
const closed = () => new Failure('live_closed')
const invalid = () => new Failure('live_invalid')

type Owner = { client: string; l: LiveSession; cwd: string }
type View = Owner & {
  stack?: LiveStack; approvedDigest?: string; session?: Session; runtime?: { close(): Promise<void> }
  source?: LiveSource; leaf?: Leaf
  token: string; entry: string; viewport: LiveViewport; stop: AbortController; timer?: NodeJS.Timeout
  busy: boolean; lastCheck: number; project?: LiveProject; browser?: LiveBrowser; allow: (absolute: string) => boolean
}

type Deps = {
  live: Map<string, LiveSession>
  store: SessionStore
  home: string
  getLive: (id: string) => LiveSession | undefined
  ensureSession: (l: LiveSession) => Promise<Session>
  transcript: (id: string) => boolean
}

const IDLE_MS = 90_000
const MAX_MAIN_VIEWS = 3
const MAX_VIEWS = 6
const CHECK_MS = 950

/** Only the active renderer drives captures. No watchers, personal profile,
 * session transcript, worker tools or background model requests are involved. */
export function livePreviewRoutes(app: Hono, { store, home, getLive, live, transcript, ensureSession }: Deps) {
  const resolve = leafSources(store)
  async function lookup(l: LiveSession, ref: LiveSource, signal: AbortSignal) {
    const leaf = await resolve(l, ref, signal).catch(() => undefined)
    if (!leaf) throw new Failure('live_source')
    return leaf
  }
  const views = new Map<string, View>()
  const pending = new Set<Promise<unknown>>()
  let quitting = false
  let listing = 0

  function track<T>(task: Promise<T>): Promise<T> {
    pending.add(task)
    return task.finally(() => pending.delete(task))
  }

  // Release ownership before any await. Old close requests cannot close a
  // replacement view, even in a second window on the same conversation.
  function drop(v: View) {
    if (!views.delete(v.token)) return
    clearTimeout(v.timer)
    v.stop.abort()
    if (v.runtime) void track(v.runtime.close().catch(() => undefined))
    if (v.browser) void track(v.browser.close().catch(() => undefined))
    if (![...views.values()].some(other => other.l === v.l)) v.l.closePreviews = undefined
  }

  function assertOwner(owner: Owner) {
    const { l, cwd } = owner
    if (quitting || live.get(l.id) !== l || cwd !== l.cwd) throw closed()
    const meta = store.get(l.id)?.meta
    if (!meta || meta.cwd !== cwd || meta.archivedAt || meta.parentId) throw closed()
  }

  function recheck(v: View, project?: LiveProject) {
    if (v.stop.signal.aborted) throw closed()
    assertOwner(v)
    if (v.stack) {
      const s = v.session
      v.l.rulesFollower?.check()
      const opts = presetSessionOpts(v.l, store)
      const fresh = new PermissionEngine({ cwd: v.cwd, mode: v.l.mode, rules: loadSettings(v.cwd, home).permissions })
      if (!s || v.l.session !== s || s.tools.get('Bash') !== bashTool || !s.sandbox().policy.network ||
          !visualStackAllowed(fresh, v.stack, opts) || !visualStackAllowed(s.permissions, v.stack, opts)) throw inaccessible()
    }
    v.allow = liveReadAccess(v.l, store, home, v.stack ? 'VisualCheck' : undefined)
    const folder = v.leaf?.cwd ?? v.cwd
    const allowed = leafAccess(v.cwd, folder, v.allow)
    if (!allowed(path.join(folder, v.entry))) throw inaccessible()
    if (project) {
      for (const file of project.assets.keys()) if (!allowed(path.join(folder, file))) throw inaccessible()
    }
  }

  async function snapshot(v: View, passive: boolean): Promise<LiveProject> {
    // An editor may unlink then replace a dependency, or a build may update
    // the HTML before writing its new assets. Only retry a passive read.
    // No browser or previously rendered image is returned in the meantime.
    for (const ms of passive ? [0, 100, 240] : [0]) {
      if (ms) await delay(ms, undefined, { signal: v.stop.signal })
      recheck(v, v.project)
      let denied = false
      const folder = v.leaf?.cwd ?? v.cwd
      const project = await loadLiveProject(folder, v.entry, absolute => {
        const allowed = leafAccess(v.cwd, folder, v.allow)(absolute)
        if (!allowed) denied = true
        return allowed
      }, v.leaf?.read, v.stack, v.stack?.framework ? await v.leaf?.names?.() : undefined).catch(() => undefined)
      if (denied) throw inaccessible()
      if (!project) continue
      recheck(v, project)
      if (await project.current()) return project
      if (denied) throw inaccessible()
    }
    throw new Failure('live_project')
  }

  async function restart(v: View, passive: boolean) {
    // Close before starting a replacement. Detect a concurrent edit before
    // running a new page and again before exposing its first frame.
    const prior = v.browser
    v.browser = undefined
    if (prior) await prior.close()
    const snapshotView = await snapshot(v, passive)
    let project = snapshotView
    recheck(v, project)
    if (v.stack && v.session) {
      // A passive refresh, file save or branch switch may never run new
      // project code. Stop and ask for the revised file list and digest.
      if (v.approvedDigest !== project.digest || v.runtime) throw new Failure('live_changed')
      const signal = v.stop.signal
      const commands = liveStackCommands(v.stack)
      const blocked = await v.session.goalCheckHookBlocks(commands, { signal })
      if (blocked.length) throw inaccessible()
      recheck(v, project)
      if (v.source && (await lookup(v.l, v.source, signal)).key !== v.leaf?.key) throw new Failure('live_changed')
      for (const command of commands) appendPermissionAudit({ file: auditLogPath(home) }, {
        at: new Date().toISOString(), sessionId: v.l.id, mode: v.l.mode, toolCallId: randomUUID(),
        tool: 'Bash', kind: 'exec', subject: command, asked: true, answer: 'once',
        by: 'user', outcome: 'allowed', reason: 'Preview snapshot ' + project.digest,
      })
      if (v.stack.framework) project.frameworkRoot = v.cwd
      const pair = await launchVisualProject(project, signal, v.session.sandbox().policy).catch(() => { throw new Failure('live_stack') })
      if (signal.aborted) { await pair.close(); throw closed() }
      v.runtime = pair
      project = pair.project
    }
    v.project = project
    const browser = await openLiveBrowser(v.cwd, project, v.viewport, v.stop.signal)
    if (v.stop.signal.aborted) {
      await browser.close()
      throw closed()
    }
    v.browser = browser
  }

  async function render(v: View, request: Extract<LiveRequest, { kind: 'open' | 'frame' }>): Promise<LiveResponse> {
    const input = request.kind === 'frame' ? request.action : undefined
    if (input && 'x' in input && (input.x >= v.viewport.width || input.y >= v.viewport.height)) throw invalid()
    recheck(v, v.project)
    if (request.kind === 'frame' && input && request.digest !== v.project?.digest) throw new Failure('live_stale')
    const refresh = request.kind === 'frame' && request.refresh
    const check = !!input || Date.now() - v.lastCheck >= CHECK_MS
    const active = v.source ? await lookup(v.l, v.source, v.stop.signal) : undefined
    const changed = v.leaf?.key !== active?.key || (check && v.project && !await v.project.current())
    if (v.stack && v.project && changed) throw new Failure('live_changed')
    const reload = !v.project || refresh || changed
    if (reload) {
      // A click on the previous layout may hit a completely different control.
      if (input) {
        v.lastCheck = 0
        throw new Failure('live_stale')
      }
      v.leaf = active
      if (v.stack && v.project && refresh) {
        // Reload the document without executing the launchers a second time.
        await v.browser?.close()
        v.browser = await openLiveBrowser(v.cwd, v.project, v.viewport, v.stop.signal)
      } else await restart(v, request.kind === 'frame' && !refresh)
    }
    if (v.stop.signal.aborted || !v.browser || !v.project) throw closed()
    const frame = await v.browser.frame(input)
    recheck(v, v.project)
    if (check || reload) {
      v.lastCheck = Date.now()
      if (!await v.project.current() || (v.source && (await lookup(v.l, v.source, v.stop.signal)).key !== v.leaf?.key)) {
        v.lastCheck = 0
        throw new Failure(request.kind === 'open' ? 'live_project' : 'live_stale')
      }
    }
    if (v.stop.signal.aborted) throw closed()
    return {
      ...frame, kind: 'view', token: v.token, digest: v.project.digest,
      entry: v.project.entry, files: [...v.project.assets.keys()],
      ...(v.stack && { stack: v.stack }),
      ...(v.leaf ? { source: v.source, revision: v.leaf.revision } : {}),
    }
  }

  async function capture(v: View, request: Extract<LiveRequest, { kind: 'open' | 'frame' }>) {
    try {
      return await render(v, request)
    } catch (e) {
      // Split removes a working directory just before it publishes the saved
      // tip. A cold Chromium launch can straddle this boundary. Recover once
      // for a read-only frame; never repeat a click, key, or explicit refresh.
      if (v.stack || v.leaf?.revision !== 'working' || !v.source || v.stop.signal.aborted ||
          (request.kind === 'frame' && (request.action || request.refresh)) ||
          !(e instanceof Failure) || !['live_project', 'live_stale', 'live_source'].includes(e.code)) throw e
      await delay(120, undefined, { signal: v.stop.signal })
      return render(v, request)
    }
  }

  async function run(sid: string, client: string, req: LiveRequest, signal: AbortSignal): Promise<LiveResponse> {
    const existing = 'token' in req ? views.get(req.token) : undefined
    const own = existing?.client === client && existing.l.id === sid ? existing : undefined
    if (req.kind === 'close') {
      if (own) drop(own)
      return { kind: 'closed' }
    }
    if (quitting || signal.aborted || (req.kind === 'frame' && !own)) throw closed()
    if (req.kind !== 'frame' && transcript(sid)) throw inaccessible()
    const l = getLive(sid)
    if (!l) throw closed()
    const owner = { l, client, cwd: l.cwd }
    await waitForSessionRebuild(l)
    if (signal.aborted) throw closed()
    assertOwner(owner)
    if (req.kind === 'prepare' || req.kind === 'open') {
      if (req.stack?.framework ? req.entry !== frameworkEntry(req.stack) : !/\.html?$/i.test(req.entry)) throw invalid()
    }
    if (req.kind === 'prepare') {
      if (listing >= MAX_VIEWS) throw new Failure('live_limit')
      listing++
      try {
        const leaf = req.source ? await lookup(l, req.source, signal) : undefined
        const folder = leaf?.cwd ?? l.cwd
        const permitted = () => leafAccess(l.cwd, folder, liveReadAccess(l, store, home, 'VisualCheck'))
        const project = await loadLiveProject(folder, req.entry, permitted(), leaf?.read, req.stack,
          req.stack.framework ? await leaf?.names?.() : undefined)
          .catch(() => { throw new Failure('live_project') })
        if (req.source && (await lookup(l, req.source, signal)).key !== leaf?.key) throw new Failure('live_source')
        assertOwner(owner)
        const allowed = permitted()
        const files = [...project.assets.keys()]
        if (!await project.current() || files.some(file => !allowed(path.join(folder, file)))) throw inaccessible()
        return { kind: 'prepared', digest: project.digest, files, ...(leaf && { source: req.source, revision: leaf.revision }) }
      } finally { listing-- }
    }
    if (req.kind === 'list') {
      if (listing >= MAX_VIEWS) throw new Failure('live_limit')
      listing++
      try {
        const leaf = req.source ? await lookup(l, req.source, signal) : undefined
        const folder = leaf?.cwd ?? l.cwd
        const mayRead = () => leafAccess(l.cwd, folder, liveReadAccess(l, store, home))
        const indexed = await leaf?.names?.().catch(() => { throw new Failure('live_source') })
        const names = indexed && Array.from(indexed)
        const files = await listLiveEntries(folder, mayRead(), names).catch(() => { throw new Failure('live_project') })
        const detected = await discoverLiveFrameworks(folder, mayRead(), names, leaf?.read).catch(() => [])
        if (req.source && (await lookup(l, req.source, signal)).key !== leaf?.key) throw new Failure('live_source')
        assertOwner(owner)
        const allowed = mayRead()
        const frameworks = detected.filter(({ entry, stack }) => [entry, stack.frontend, stack.backend]
          .filter(Boolean).every(f => allowed(path.join(folder, f))))
        return { kind: 'list', entries: files.filter(f => entry.safeParse(f).success && allowed(path.join(folder, f))),
          ...(frameworks.length ? { frameworks } : {}),
          ...(leaf ? { source: req.source, revision: leaf.revision } : {}) }
      } finally { listing-- }
    }
    let view: View
    if (req.kind === 'open') {
      if (!!req.stack !== !!req.approvedDigest) throw invalid()
      const session = req.stack ? await ensureSession(l).catch(() => { throw inaccessible() }) : undefined
      assertOwner(owner)
      if (signal.aborted) throw closed()
      if (views.size >= MAX_VIEWS || (!req.source && [...views.values()].filter(v => !v.source).length >= MAX_MAIN_VIEWS))
        throw new Failure('live_limit')
      view = {
        ...owner, token: randomBytes(32).toString('hex'), stop: new AbortController(), busy: false, lastCheck: 0,
        entry: req.entry, viewport: req.viewport, source: req.source, allow: () => false,
        stack: req.stack, approvedDigest: req.approvedDigest, session,
      }
      views.set(view.token, view)
      l.closePreviews = () => { for (const v of views.values()) if (v.l === l) drop(v) }
    } else {
      if (req.action && req.refresh) throw invalid()
      if (!own || own.l !== l || views.get(own.token) !== own) throw closed()
      if (own.busy) throw new Failure('live_busy')
      view = own
    }
    const abort = () => drop(view)
    view.busy = true
    clearTimeout(view.timer)
    // Browser commands impose their own shorter deadlines. A lost caller
    // cannot keep a pending launch or an orphaned view alive indefinitely.
    view.timer = setTimeout(abort, req.kind === 'open' && view.stack?.framework ? 115_000 : 25_000)
    view.timer.unref()
    if (req.kind === 'open') signal.addEventListener('abort', abort, { once: true })
    try {
      const result = await capture(view, req)
      if (view.stop.signal.aborted) throw closed()
      return result
    } catch (e) {
      if (view.stop.signal.aborted) throw closed()
      if (!(e instanceof Failure) || req.kind === 'open' || !['live_stale', 'live_invalid'].includes(e.code)) drop(view)
      throw e
    } finally {
      signal.removeEventListener('abort', abort)
      clearTimeout(view.timer)
      view.busy = false
      if (!view.stop.signal.aborted) {
        view.timer = setTimeout(abort, IDLE_MS)
        view.timer.unref()
      }
    }
  }

  app.post('/api/sessions/:id/live-preview', bodyLimit({
    maxSize: 16_384,
    onError: c => c.json({ code: 'live_invalid', error: messages.live_invalid[1] }, 413),
  }), async c => {
    c.header('Cache-Control', 'no-store')
    const data = body.safeParse(await c.req.json().catch(() => null))
    if (!data.success) return c.json({ code: 'live_invalid', error: messages.live_invalid[1] }, 400)
    try {
      return c.json(await track(run(c.req.param('id'), data.data.client, data.data.request, c.req.raw.signal)))
    } catch (e) {
      // Browser, parser and filesystem messages can include local paths or typed content.
      const code = e instanceof Failure ? e.code : 'live_browser'
      return c.json({ code, error: messages[code][1] }, messages[code][0])
    }
  })
  return {
    async close() {
      quitting = true
      for (const v of views.values()) drop(v)
      await Promise.allSettled(pending)
    },
  }
}
