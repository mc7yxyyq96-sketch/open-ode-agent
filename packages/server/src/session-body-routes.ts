import { isDeepStrictEqual } from 'node:util'
import { checkLiveBase, validLiveBase } from './live-base'
import { fullAccessGate, riskConsentNeeded } from './risk-routes'
import { presetSessionOpts } from './preset-routes'
import { workLibraryRoutes } from './work-library-routes'
import { workflowRoutes } from './workflow-routes'
import { serveSessionImage, waitForSessionRebuild, withSessionRebuild } from './live-session-runtime'
import { agentTree, childAgentRoutes, childExtras, childMessages, childNow, rootAgentOf } from './child-agent-routes'
import {
  type AgentEvent,
  type ModelOptions,
  type PlanExecuteMode,
  type ProviderId,
  type ResolvedConnection,
  type Session,
  type SessionMeta,
  type SessionStore,
  type SpendLimitStatus,
  type ThinkingLevel,
  AttachmentError,
  PLAN_EXECUTE_MODES,
  PERMISSION_MODES,
  PermissionEngine,
  workHistory,
  workModeError,
  validVisualSpec,
  resolveVisualReviewer,
  visualStackAllowed,
  bashTool,
  validWorkReference,
  createModel,
  decodeAttachments,
  saveAttachments,
  draftCommitMessage,
  runGit,
  exportSession,
  chatPictureFolders,
  deleteChatTree,
  removeChatAttachments,
  normalizeGoal,
  goalDenialMessage,
  readPlan,
  executePlanMessage,
  checkSideChat,
  SIDE_CHAT_PROBLEM_TEXT,
  streamSideChat,
  removeHelperSnapshot,
  isProviderId,
  defaultModelFor,
  loadSettings,
} from '@ode/core'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { LiveSession } from './live-session'
import { ensureFailed } from './settings-problem'
import { removeQueue } from './queue-store'
import type {
  ActivityEvent,
  AttentionKind,
  AttachedImage,
  CompactBody,
  CreateSessionBody,
  ExecutePlanBody,
  ExecutePlanResponse,
  ExportResponse,
  GitDraftResponse,
  QueueItem,
  SendBody,
  SendResponse,
  SessionDetail,
  SessionSearchResponse,
  SessionSummary,
  SideChatBody,
  SideChatStreamEvent,
  StartGoalBody,
  StartGoalResponse,
  SubagentSummary,
  SubagentTranscript,
  UpdateQueueBody,
  UpdateSessionBody,
  WireEvent,
  ServerEvent,
} from './protocol'

/** What session CRUD / turn / queue / compact routes need from `createApp` (extract). */
export interface SessionBodyRouteDeps {
  retryChildren?: (id: string) => string[]
  home: string
  env: NodeJS.ProcessEnv
  store: SessionStore
  live: Map<string, LiveSession>
  getLive: (id: string) => LiveSession | undefined
  detail: (l: LiveSession) => SessionDetail
  attentionOf: (l?: LiveSession) => AttentionKind | undefined
  ensureSession: (l: LiveSession) => Promise<Session>
  openSession: (
    b: CreateSessionBody,
    extraMeta?: Partial<SessionMeta>,
    prepare?: (l: LiveSession) => void,
  ) => Promise<{ l: LiveSession } | { error: Record<string, unknown>; status: number }>
  runTurn: (
    l: LiveSession,
    text: string,
    start?: (signal: AbortSignal) => AsyncGenerator<AgentEvent>,
    images?: AttachedImage[],
    remember?: boolean,
    context?: string[],
    team?: SendBody['team'],
    interactive?: boolean,
    planFirst?: true,
    developHead?: string,
    workResume?: string,
    workRetry?: string,
    workResearch?: true,
    workLong?: true,
    workMode?: SendBody['workMode'],
    visual?: SendBody['visual'],
  ) => Promise<string | undefined>
  runCompact: (l: LiveSession, instructions?: string) => Promise<void>
  gitFail: (c: any, e: unknown) => Response
  spendRefusal: (c: { json: (b: unknown, s: 402) => Response }, l: LiveSession) => Response | undefined
  pendingItems: (l: LiveSession) => QueueItem[]
  emitQueue: (l: LiveSession) => void
  steerable: (l: LiveSession) => boolean
  pickPlugins: (v: unknown, allowNull: boolean) => { picked?: string[] | null; error?: string }
  announce: (l: LiveSession, a: Record<string, unknown> & { kind: ActivityEvent['kind'] }) => void
  settingsEvent: (l: LiveSession) => ServerEvent
  makeModel: typeof createModel
  modelOptions: Partial<ModelOptions> | undefined
  levelsFor: (p: ProviderId, model?: string) => ThinkingLevel[]
  modelEnv: () => NodeJS.ProcessEnv
  resolveConnection: (id: string) => ResolvedConnection | undefined
  usageCost: (l: LiveSession, e: Extract<AgentEvent, { type: 'usage' }>) => number | undefined
  logUsage: (l: LiveSession, e: Extract<AgentEvent, { type: 'usage' }>, costUSD?: number) => void
  spendFiles: () => string[]
  spendNow: () => SpendLimitStatus
  maxText: number
  maxPending: number
  sideChatTimeoutMs?: number
  splitModelId: (id: string) => { provider: ProviderId; model: string }
  validThinking: (p: ProviderId, t: unknown, model?: string) => t is ThinkingLevel
}

/** Shared with the running engine so a pending selection or checkpoint cannot outlive
 * a privacy setting change. Do not start MCP or make a model request here. */
export function allowProjectWork(l: LiveSession, store: SessionStore, home: string, file?: string, lessons = false) {
  try {
    const settings = loadSettings(l.cwd, home)
    if (!(l.memory ?? settings.memory?.enabled ?? true) || settings.memory?.pastChats === false) return false
    if (lessons && !(l.experience ?? settings.experience?.enabled ?? true)) return false
    const allow = presetSessionOpts(l, store).toolAllow
    if (allow?.('PastChats') === false || (file !== undefined && allow?.('Read') === false)) return false
    const rules = new PermissionEngine({ cwd: l.cwd, mode: l.mode, fullAccessGate: fullAccessGate(home), rules: settings.permissions })
    return rules.evaluate({ tool: 'PastChats', kind: 'read', paths: [] }).decision === 'allow' &&
      (file === undefined || rules.evaluate({ tool: 'Read', kind: 'read', paths: [file] }).decision === 'allow')
  } catch { return false }
}

/**
 * Session list/CRUD, agents, forecast, image, export, search, messages, plan/goal, queue, compact,
 * git draft, and side-chat (extract from createApp). `openSession` / `detail` / turn runners stay in createApp.
 */
export function sessionBodyRoutes(app: Hono, d: SessionBodyRouteDeps): void {
  const {
    home,
    env,
    store,
    live,
    getLive,
    detail,
    attentionOf,
    ensureSession,
    openSession,
    runTurn,
    runCompact,
    gitFail,
    spendRefusal,
    pendingItems,
    emitQueue,
    steerable,
    pickPlugins,
    settingsEvent,
    makeModel,
    modelOptions: oModelOptions,
    levelsFor,
    modelEnv,
    resolveConnection,
    usageCost,
    logUsage,
    maxText: MAX_TEXT,
    maxPending: MAX_PENDING,
    sideChatTimeoutMs,
    validThinking,
  } = d
  // alias used by moved route bodies that referenced `o.modelOptions` / `o.sideChatTimeoutMs`
  const o = { modelOptions: oModelOptions, sideChatTimeoutMs }

  app.get('/api/sessions', (c) => {
    const q = c.req.query('q')?.trim()
    // sub-agent sessions live under their parent's Task card, not in the sidebar
    const rows = (q ? store.search(q, 200) : store.list()).filter((m) => !m.parentId)
    // the goal history is only needed when a session is opened, not in the list
    const list: SessionSummary[] = rows.map(({ pastGoals: _past, ...m }) => ({ ...m, updatedAt: m.updatedAt ?? m.createdAt, busy: !!live.get(m.id)?.busy, ...(attentionOf(live.get(m.id)) ? { attention: attentionOf(live.get(m.id)) } : {}) }))
    if (!q) list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return c.json(list)
  })

  /** a sub-agent session as the Agents panel shows it */
  const agentSummary = (m: SessionMeta, parentBusy: boolean): SubagentSummary => {
    const r = m.agentRun
    const now = childNow(live.get(rootAgentOf(store, m) ?? '')?.session, m.id) // a woken-up child runs while the parent is idle
    return {
      id: m.id,
      toolCallId: m.parentToolCallId,
      role: m.agentRole ?? 'sub',
      description: m.title ?? '',
      model: m.model,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt ?? m.createdAt,
      // no result recorded: still working while the parent's turn runs, otherwise cut off (crash or restart)
      status: now ? 'running' : (r?.status ?? (parentBusy ? 'running' : 'interrupted')),
      ...childExtras(m, now),
      ...(r ? { steps: r.steps, toolCalls: r.toolCalls, tokens: r.inputTokens + r.outputTokens, durationMs: r.durationMs } : {}),
      ...(m.agentCostUSD !== undefined ? { costUSD: m.agentCostUSD } : {}),
      messageCount: m.messageCount,
    }
  }

  workflowRoutes(app, { store, getLive, ensureSession }) // multi-stage gated workflow state & actions

  /** sub-agents a session started, oldest first */
  app.get('/api/sessions/:id/agents', (c) => {
    const id = c.req.param('id')
    const parent = store.get(id)
    if (!parent) return c.json({ error: 'not found' }, 404)
    const busy = !!live.get(id)?.busy
    const list = agentTree(store.list(), id).map((m) => {
      const summary = agentSummary(m, busy)
      if (m.parentId === id && m.cwd === parent.meta.cwd && m.agentReadPaths?.length) summary.readPaths = m.agentReadPaths
      return summary
    })
    return c.json(list)
  })

  /** one sub-agent's transcript (read-only; only through its parent) */
  app.get('/api/sessions/:id/agents/:childId', (c) => {
    const id = c.req.param('id')
    const s = store.get(c.req.param('childId'))
    if (!s || rootAgentOf(store, s.meta) !== id) return c.json({ error: 'not found' }, 404)
    const res: SubagentTranscript = { agent: agentSummary(s.meta, !!live.get(id)?.busy), messages: childMessages(s.messages) }
    return c.json(res)
  })

  childAgentRoutes(app, { store, getLive, ensureSession }) // talk to / stop a sub-agent

  function deleteSession(id: string) {
    const l = live.get(id)
    const pictures = chatPictureFolders(home, store, id) // a fork's pictures can live in its (deleted) original's folder
    const [existed, ...kids] = deleteChatTree(store, id) // sub-agent transcripts go too, sub-agents of sub-agents as well
    if (existed) removeChatAttachments(home, store, [id, ...kids], pictures) // and the pictures attached to them (not ones a fork or another chat still uses)
    // and its saved helper list (dispose stops saving first)
    l?.helperSaves?.dispose()
    removeHelperSnapshot(home, id)
    removeQueue(home, id)
    if (l) {
      void l.dispose()
      for (const fn of l.listeners) fn({ type: 'error', message: 'session deleted', seq: ++l.seq } as WireEvent)
      live.delete(id)
    }
    return !!existed
  }

  app.delete('/api/sessions/:id', (c) => {
    const id = c.req.param('id')
    // Retries have independently openable sessions. Capture their ids before the FK cascade.
    const retries = d.retryChildren?.(id) ?? []
    if ([id, ...retries].some(key => live.get(key)?.busy)) return c.json({ error: 'stop the running turn before deleting' }, 409)
    if (!deleteSession(id)) return c.json({ error: 'not found' }, 404)
    for (const child of retries) deleteSession(child)
    return c.json({ ok: true })
  })

  app.post('/api/sessions/:id/git/draft', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    let m: ReturnType<typeof createModel>
    try {
      m = makeModel({
        ...o.modelOptions,
        provider: l.provider,
        model: l.model,
        thinking: levelsFor(l.provider, l.model).includes('off') ? 'off' : undefined,
        env: modelEnv(),
        resolveConnection,
        mockScript: l.provider === 'mock' ? (o.modelOptions?.mockScript ?? env.ODE_MOCK_SCRIPT) : undefined,
      })
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    try {
      const r = await draftCommitMessage(l.cwd, m.model, { signal: c.req.raw.signal })
      let costUSD: number | undefined
      if (r.usage) {
        const e = { type: 'usage' as const, ...r.usage }
        costUSD = usageCost(l, e)
        logUsage(l, e, costUSD)
      }
      return c.json({ message: r.message, scope: r.scope, model: m.id, ...(costUSD !== undefined ? { costUSD } : {}) } satisfies GitDraftResponse)
    } catch (e) {
      return gitFail(c, e)
    }
  })

  /**
   * side chat: one tool-less call with the chat as reference; nothing is stored and the running turn
   * (if any) is not touched. Spend is ledgered and the hard spend stop applies.
   */
  app.post('/api/sessions/:id/side-chat', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as SideChatBody
    const problem = checkSideChat(b)
    if (problem) return c.json({ error: SIDE_CHAT_PROBLEM_TEXT[problem], code: problem }, 400)
    const refused = spendRefusal(c, l)
    if (refused) return refused
    let m: ReturnType<typeof createModel>
    try {
      m = makeModel({
        ...o.modelOptions,
        provider: l.provider,
        model: l.model,
        thinking: levelsFor(l.provider, l.model).includes('off') ? 'off' : undefined,
        env: modelEnv(),
        resolveConnection,
        mockScript: l.provider === 'mock' ? (o.modelOptions?.mockScript ?? env.ODE_MOCK_SCRIPT) : undefined,
      })
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    const s = store.get(l.id)
    const ctx = { messages: s?.messages ?? [], compactions: s?.meta.compactions, running: l.busy, title: s?.meta.title, cwd: l.cwd }
    return streamSSE(c, async (stream) => {
      const ac = new AbortController()
      stream.onAbort(() => ac.abort())
      const timer = setTimeout(() => ac.abort(new Error('timeout')), o.sideChatTimeoutMs ?? 180_000)
      const send = (e: SideChatStreamEvent) => stream.writeSSE({ data: JSON.stringify(e) })
      let costUSD: number | undefined
      let tokens: { inputTokens: number; outputTokens: number } | undefined
      try {
        const gen = streamSideChat(m.model, ctx, { question: b.question, history: b.history }, { signal: ac.signal })
        for (;;) {
          const r = await gen.next()
          if (r.done) {
            const timedOut = ac.signal.reason instanceof Error && ac.signal.reason.message === 'timeout'
            if (timedOut) await send({ type: 'error', error: 'The side answer took too long and was stopped.' })
            else await send({ type: 'done', text: r.value.text, model: m.id, ...(r.value.aborted ? { aborted: true } : {}), ...(costUSD !== undefined ? { costUSD } : {}), ...tokens })
            break
          }
          const e = r.value
          if (e.type === 'delta') await send({ type: 'delta', text: e.text })
          else if (e.type === 'usage') {
            const u = { ...e, type: 'usage' as const }
            costUSD = usageCost(l, u)
            logUsage(l, u, costUSD)
            tokens = { inputTokens: e.inputTokens, outputTokens: e.outputTokens }
          }
        }
      } catch (e: any) {
        await send({ type: 'error', error: String(e?.message ?? e).slice(0, 500) }).catch(() => {})
      } finally {
        clearTimeout(timer)
      }
    })
  })

  app.post('/api/sessions', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as CreateSessionBody
    const r = await openSession(b, {})
    if ('error' in r) return c.json(r.error, r.status as 400)
    return c.json(detail(r.l), 201)
  })

  /** An image a tool returned or user attached in this session (or its sub-agents), streamed asynchronously. */
  app.get('/api/sessions/:id/image', (c) => serveSessionImage(c, { store, live, pendingItems }))

  app.get('/api/sessions/:id', (c) => {
    const l = getLive(c.req.param('id'))
    return l ? c.json(detail(l)) : c.json({ error: 'not found' }, 404)
  })

  app.patch('/api/sessions/:id', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as UpdateSessionBody
    return withSessionRebuild(l, async () => {
    // list fields (title, pin, archive) first: validated up front so a bad value changes nothing
    if (b.title !== undefined && (typeof b.title !== 'string' || !b.title.trim() || b.title.trim().length > 200)) return c.json({ error: 'title must be 1-200 characters' }, 400)
    if (b.pinned !== undefined && typeof b.pinned !== 'boolean') return c.json({ error: 'pinned must be a boolean' }, 400)
    if (b.archived !== undefined && typeof b.archived !== 'boolean') return c.json({ error: 'archived must be a boolean' }, 400)
    if (b.pinned && b.archived) return c.json({ error: 'a session cannot be pinned and archived' }, 400)
    if (b.keepOutOfPastChats !== undefined && typeof b.keepOutOfPastChats !== 'boolean') return c.json({ error: 'keepOutOfPastChats must be true or false' }, 400)
    // change which plugins the session loads (null = every enabled plugin); takes effect from the next turn
    let plugPick: { picked?: string[] | null } | undefined
    if (b.plugins !== undefined) {
      const r = pickPlugins(b.plugins, true)
      if (r.error) return c.json({ error: r.error }, 400)
      if (l.busy) return c.json({ error: 'cannot change plugins during a turn' }, 409)
      plugPick = r
    }
    // memory on/off for this session (null = follow the setting)
    if (b.memory !== undefined) {
      if (b.memory !== null && typeof b.memory !== 'boolean') return c.json({ error: 'memory must be true, false or null' }, 400)
      // during a turn the switch reaches the running chat before the agent's next step (no rebuild)
      if (l.busy && !l.session) return c.json({ error: 'cannot change memory during a turn' }, 409)
    }
    // learned lessons on/off for this session (null = follow the experience.enabled setting)
    if (b.experience !== undefined) {
      if (b.experience !== null && typeof b.experience !== 'boolean') return c.json({ error: 'experience must be true, false or null' }, 400)
      if (l.busy && !l.session) return c.json({ error: 'cannot change lessons during a turn' }, 409)
    }
    const listPatch: Partial<SessionMeta> = {}
    if (b.title !== undefined) listPatch.title = b.title.replace(/\s+/g, ' ').trim()
    const at = new Date().toISOString(), wasArchived = !!store.get(l.id)?.meta.archivedAt, back = wasArchived ? { archivedAt: undefined, archivedBy: undefined, restoredAt: at } : { archivedAt: undefined } // restoring restarts the idle clock
    if (b.pinned !== undefined) Object.assign(listPatch, b.pinned ? { pinnedAt: at, ...back } : { pinnedAt: undefined })
    if (b.archived !== undefined) Object.assign(listPatch, b.archived ? { archivedAt: at, archivedBy: undefined, pinnedAt: undefined } : back) // by hand = not 自动归档's
    if (b.keepOutOfPastChats !== undefined && b.keepOutOfPastChats !== !!store.get(l.id)?.meta.keepOutOfPastChats) listPatch.keepOutOfPastChats = b.keepOutOfPastChats ? at : undefined // keeps the first time it was kept out of past chats
    if (Object.keys(listPatch).length) store.updateMeta(l.id, listPatch)
    if (listPatch.archivedAt) l.closePreviews?.()
    if (plugPick) {
      l.plugins = plugPick.picked ?? undefined
      store.updateMeta(l.id, { plugins: plugPick.picked ?? undefined })
      // rebuild now with the new skills, roles and MCP tools (a failure, e.g. a missing key, waits for the next turn)
      l.session = undefined
      await ensureSession(l).catch(() => {})
    }
    let learnMoved = false
    if (b.memory !== undefined && (b.memory ?? undefined) !== l.memory) {
      l.memory = b.memory ?? undefined
      store.updateMeta(l.id, { memory: l.memory })
      learnMoved = true
    }
    if (b.experience !== undefined && (b.experience ?? undefined) !== l.experience) {
      l.experience = b.experience ?? undefined
      store.updateMeta(l.id, { experience: l.experience })
      learnMoved = true
    }
    if (learnMoved) {
      if (l.busy && l.session) {
        // the running chat switches before its next step (same values ensureSession would use)
        const st = loadSettings(l.cwd, home)
        l.learnAsked = true
        l.session.setLearning({ memory: l.memory ?? st.memory?.enabled ?? true, experience: l.experience ?? st.experience?.enabled ?? true })
      } else {
        l.session = undefined
        await ensureSession(l).catch(() => {})
      }
    }
    if (b.mode) {
      if (!PERMISSION_MODES.includes(b.mode)) return c.json({ error: `bad mode ${b.mode}` }, 400)
      const consent = riskConsentNeeded(home, b.mode, l.mode) // Full access needs its risk switch on
      if (consent) return c.json(consent, 409)
      l.mode = b.mode
      l.session?.setMode(b.mode)
      store.updateMeta(l.id, { mode: b.mode })
    }
    if (b.provider || b.model || b.thinking !== undefined) {
      if (l.busy) return c.json({ error: 'cannot switch models during a turn' }, 409)
      const provider = b.provider ?? l.provider
      if (!isProviderId(provider)) return c.json({ error: `unknown provider ${provider}` }, 400)
      const nextModel = b.model || (b.provider ? defaultModelFor(provider, resolveConnection) : l.model)
      if (b.thinking != null && !validThinking(provider, b.thinking, nextModel)) return c.json({ error: `${provider} does not support thinking level ${b.thinking}` }, 400)
      const prev = { provider: l.provider, model: l.model, session: l.session, thinking: l.thinking }
      l.provider = provider
      l.model = nextModel
      // an explicit level wins; otherwise keep the current one only when the target model accepts it
      l.thinking = b.thinking === null ? undefined : (b.thinking ?? (validThinking(provider, l.thinking, nextModel) ? l.thinking : undefined))
      l.session = undefined
      let built: Awaited<ReturnType<typeof ensureSession>>
      try {
        built = await ensureSession(l)
      } catch (e: any) {
        Object.assign(l, prev)
        return c.json(ensureFailed(e), 400)
      }
      store.updateMeta(l.id, { model: `${l.provider}/${l.model}`, thinking: l.thinking })
      l.emit({ type: 'context.usage', ...built.contextUsage() })
    } else if ((b.plugins !== undefined || learnMoved) && l.session) {
      l.emit({ type: 'context.usage', ...l.session.contextUsage() })
    }
    l.emit(settingsEvent(l))
    return c.json(detail(l))
    })
  })

  /** the conversation as Markdown (readable) or JSON (meta + raw messages); sub-agent transcripts too */
  app.get('/api/sessions/:id/export', (c) => {
    const s = store.get(c.req.param('id'))
    if (!s) return c.json({ error: 'not found' }, 404)
    const f = c.req.query('format') ?? 'markdown'
    const format = f === 'md' ? 'markdown' : f
    if (format !== 'markdown' && format !== 'json') return c.json({ error: 'format must be markdown or json' }, 400)
    const res: ExportResponse = exportSession(s.meta, s.messages, format)
    return c.json(res)
  })

  /** find-in-session: every message matching `q` (same syntax as the sidebar search) */
  app.get('/api/sessions/:id/search', (c) => {
    const id = c.req.param('id')
    const q = (c.req.query('q') ?? '').trim()
    if (!store.get(id)) return c.json({ error: 'not found' }, 404)
    if (!q) return c.json({ error: 'q is required' }, 400)
    if (q.length > 500) return c.json({ error: 'q is too long' }, 400)
    const matches = store.searchSession ? store.searchSession(id, q, 500) : []
    return c.json({ q, matches } satisfies SessionSearchResponse)
  })

  workLibraryRoutes(app, store, getLive, (l, file, lessons) => allowProjectWork(l, store, home, file, lessons))

  app.get('/api/sessions/:id/work-history', async (c) => {
    c.header('Cache-Control', 'no-store')
    const id = c.req.param('id')
    const l = getLive(id)
    if (!l || !store.get(id)) return c.json({ error: 'not found' }, 404)
    try {
      await waitForSessionRebuild(l)
      // A local listing must not create a model client or start MCP servers.
      return c.json({ items: l.session ? l.session.workHistory() : workHistory(store, id, allowProjectWork(l, store, home)) })
    } catch (e: any) {
      return c.json(ensureFailed(e), 400)
    }
  })

  // A Stop can arrive before runTurn creates its AbortController. Only the request
  // that claimed busy may release it. Other requests can still be waiting for a rebuild.
  function startGuard(l: LiveSession) {
    const epoch = l.stopEpoch
    let claimed = false
    return {
      claim() { claimed = true; l.busy = true },
      cancelled() {
        if (l.stopEpoch === epoch && live.get(l.id) === l) return false
        if (claimed) l.busy = false
        return true
      },
    }
  }
  const cancelled = { error: 'Stopped before the turn started.', code: 'turn_cancelled' }

  app.post('/api/sessions/:id/messages', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const launch = startGuard(l)
    const b = (await c.req.json().catch(() => ({}))) as Partial<SendBody>
    if (b.planFirst !== undefined) {
      if (b.planFirst !== true || b.team !== undefined || b.delivery !== undefined || typeof b.text !== 'string' || !b.text.trim())
        return c.json({ error: 'Plan and execute requires a separate text request.' }, 400)
    }
    if (b.liveBase !== undefined && (!validLiveBase(b.liveBase) || b.planFirst !== undefined ||
        b.delivery !== undefined || (b.team !== undefined && b.team !== 'develop')))
      return c.json({ error: 'Invalid preview request.', code: 'live_unavailable' }, 400)
    if (b.visual !== undefined && (b.team !== 'develop' || !b.liveBase || !validVisualSpec(b.visual) || b.visual.entry !== b.liveBase.entry ||
        ((b.visual.stack?.framework || b.liveBase.stack?.framework) && !isDeepStrictEqual(b.liveBase.stack, b.visual.stack))))
      return c.json({ error: 'Visual verification must match this development preview.', code: 'visual_invalid' }, 400)
    if (b.developHead !== undefined && (b.team !== 'develop' || typeof b.developHead !== 'string' || !/^[a-f0-9]{7,64}$/.test(b.developHead)))
      return c.json({ error: 'Invalid development starting commit.' }, 400)
    const modeError = workModeError(b.text, b)
    if (modeError) return c.json({ error: modeError, code: 'work_mode_invalid' }, 400)
    if (b.workResume !== undefined && (b.team !== 'work' || typeof b.workResume !== 'string' || !validWorkReference(b.workResume)))
      return c.json({ error: 'Invalid prior work task.', code: 'work_resume_invalid' }, 400)
    if ((b as { workAuto?: unknown }).workAuto !== undefined || (b.workLong !== undefined && (b.team !== 'work' || b.workLong !== true || b.workRetry !== undefined)))
      return c.json({ error: 'Long work requires a fresh general task.', code: 'work_long_invalid' }, 400)
    if (b.workRetry !== undefined && (b.team !== 'work' || typeof b.workRetry !== 'string' || !/^call_[A-Za-z0-9_-]{1,123}$/.test(b.workRetry) ||
        b.workResume !== undefined || b.workResearch !== undefined))
      return c.json({ error: 'Invalid interrupted work task.', code: 'work_retry_invalid' }, 400)
    if (b.workResearch !== undefined && (b.team !== 'work' || b.workResearch !== true))
      return c.json({ error: 'Invalid research option.', code: 'work_research_invalid' }, 400)
    if (b.team !== undefined) {
      if (b.team !== 'brief' && b.team !== 'code' && b.team !== 'dynamic' && b.team !== 'develop' && b.team !== 'work')
        return c.json({ error: 'Unknown team profile.' }, 400)
      if (b.delivery !== undefined) return c.json({ error: 'A team turn cannot be queued or steered.' }, 400)
      if (b.attachments !== undefined && (!Array.isArray(b.attachments) || b.attachments.length)) return c.json({ error: 'A team turn does not support image attachments.' }, 400)
      if (typeof b.text === 'string' && b.text.length > 32_000) return c.json({ error: 'Team messages are limited to 32,000 characters.' }, 400)
    }
    // images ride along with the message that starts a turn
    let decoded: ReturnType<typeof decodeAttachments>
    try {
      decoded = decodeAttachments(b.attachments)
    } catch (e: any) {
      return c.json({ error: e instanceof AttachmentError ? e.message : 'bad attachments' }, 400)
    }
    if (typeof b.text !== 'string' || (!b.text.trim() && !decoded.length)) return c.json({ error: 'text is required' }, 400)
    if (b.text.length > MAX_TEXT) return c.json({ error: 'text is too long' }, 400)
    if (b.delivery !== undefined && b.delivery !== 'queue' && b.delivery !== 'steer') return c.json({ error: `bad delivery ${b.delivery}` }, 400)
    await waitForSessionRebuild(l)
    if (launch.cancelled()) return c.json(cancelled, 409)
    if (b.planFirst && (store.get(l.id)?.meta.parentId || l.mode === 'plan' || pendingItems(l).length))
      return c.json({ error: 'Choose an idle main chat outside read-only plan mode.' }, 409)
    if (b.team) {
      if (store.get(l.id)?.meta.parentId) return c.json({ error: 'Start team turns in the main chat.' }, 409)
      if (l.mode === 'plan') return c.json({ error: 'Leave plan mode before starting a team turn.' }, 409)
      if (pendingItems(l).length) return c.json({ error: 'Finish or remove pending messages before starting a team turn.' }, 409)
    }
    if (!l.busy) {
      const refused = spendRefusal(c, l)
      if (refused) return refused
    }
    if (l.busy) {
      if (!b.delivery) return c.json({ error: 'a turn is already running' }, 409)
      if (pendingItems(l).length >= MAX_PENDING) return c.json({ error: `at most ${MAX_PENDING} pending messages` }, 429)
      // images ride with the queued / steering message (saved now, recorded when it is delivered)
      let pendingImages: AttachedImage[] = []
      try {
        pendingImages = saveAttachments(home, l.id, decoded)
      } catch (e: any) {
        return c.json({ error: `couldn't save the images: ${e.message}` }, 500)
      }
      return c.json({ ok: true, pending: addPending(l, b.text, b.delivery, undefined, false, pendingImages, b.remember !== false) } satisfies SendResponse, 202)
    }
    launch.claim() // claim the session while MCP servers connect
    let developHead: string | undefined
    try {
      if (b.team === 'develop') {
        // Confirm a real commit before spending a planner turn. Never use a client-provided ref in a command.
        const git = await runGit(l.cwd, ['--no-replace-objects', 'rev-parse', '--is-inside-work-tree', '--verify', 'HEAD^{commit}']).catch(() => '')
        if (launch.cancelled()) return c.json(cancelled, 409)
        const [inside, head] = git.trim().split(/\r?\n/)
        if (inside !== 'true' || !head) {
          l.busy = false
          return c.json({ error: 'Open a Git project with at least one commit to start development.', code: 'team_git_required' }, 409)
        }
        if (b.developHead && !head.startsWith(b.developHead)) {
          l.busy = false
          return c.json({ error: 'The starting commit changed. Review the new starting point and send again.', code: 'team_git_changed' }, 409)
        }
        developHead = head
      }
      const s = await ensureSession(l)
      if (launch.cancelled()) return c.json(cancelled, 409)
      if (b.liveBase) {
        const destination = b.visual?.vision && await resolveVisualReviewer(s)
        if (b.visual?.vision && (!destination || !b.visualRecipient ||
            b.visualRecipient !== (s.vision ? destination.id : s.visionRelay))) {
          l.busy = false
          return c.json({ code: 'visual_model', error: 'Select a vision model or relay that accepts two screenshots.' }, 409)
        }
        if (b.visual?.stack && (s.tools.get('Bash') !== bashTool || !s.sandbox().policy.network ||
          !visualStackAllowed(s.permissions, b.visual.stack, presetSessionOpts(l, store)))) {
          l.busy = false
          return c.json({ code: 'visual_stack', error: 'This session cannot launch the selected Node services.' }, 403)
        }
        if (launch.cancelled()) return c.json(cancelled, 409)
        const code = await checkLiveBase(l, store, home, b.liveBase, developHead, b.visual)
        if (launch.cancelled()) return c.json(cancelled, 409)
        if (code) {
          l.busy = false
          return c.json({ code, error: code === 'live_uncommitted'
            ? 'Preview files differ from the selected commit. Use the current workspace or commit the preview files.'
            : 'Preview changed or permission expired. Reopen the page and select the element again.' }, 409)
        }
      }
      if (b.team || b.planFirst) {
        const error = b.team ? s.teamError(b.team, b.workResume, b.workRetry, b.workResearch) : s.planFirstError()
        if (error) {
          l.busy = false
          if (b.team === 'work' && !s.teamError('work')) {
            if (b.workRetry) return c.json({ error, code: 'work_retry_invalid' }, 400)
            if (b.workResearch && s.teamError('work', undefined, undefined, true))
              return c.json({ error, code: 'work_research_invalid' }, 400)
            if (b.workResume) return c.json({ error, code: 'work_resume_invalid' }, 400)
          }
          return c.json({ error }, 400)
        }
      }
    } catch (e: any) {
      l.busy = false
      return c.json(ensureFailed(e), 400)
    }
    let images: AttachedImage[] = []
    try {
      images = saveAttachments(home, l.id, decoded)
    } catch (e: any) {
      l.busy = false
      return c.json({ error: `couldn't save the images: ${e.message}` }, 500)
    }
    void runTurn(l, b.text, undefined, images, b.remember !== false, undefined, b.team, true, b.planFirst, developHead, b.workResume, b.workRetry, b.workResearch, b.workLong, b.workMode, b.visual)
    return c.json({ ok: true } satisfies SendResponse, 202)
  })

  /** run the session's saved plan in an editing mode (the document as it is on disk now) */
  app.post('/api/sessions/:id/plan/execute', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const launch = startGuard(l)
    const b = (await c.req.json().catch(() => ({}))) as Partial<ExecutePlanBody>
    const mode = b.mode ?? 'default'
    if (!PLAN_EXECUTE_MODES.includes(mode as PlanExecuteMode)) return c.json({ error: `mode must be one of ${PLAN_EXECUTE_MODES.join(', ')}` }, 400)
    const plan = store.get(l.id)?.meta.plan
    if (!plan) return c.json({ error: 'this session has no plan' }, 404)
    await waitForSessionRebuild(l)
    if (launch.cancelled()) return c.json(cancelled, 409)
    if (l.busy) return c.json({ error: 'a turn is already running' }, 409)
    const refused = spendRefusal(c, l)
    if (refused) return refused
    launch.claim()
    let s: Session
    try {
      s = await ensureSession(l)
      if (launch.cancelled()) return c.json(cancelled, 409)
    } catch (e: any) {
      l.busy = false
      return c.json(ensureFailed(e), 400)
    }
    store.updateMeta(l.id, { mode })
    const current = readPlan(plan)
    void runTurn(l, executePlanMessage(plan, current).text, (signal) => s.executePlan(mode as PlanExecuteMode, { signal }))
    return c.json({ ok: true, mode: mode as PlanExecuteMode, edited: !!current?.edited, missing: !current } satisfies ExecutePlanResponse, 202)
  })

  /** Goal mode: work on the objective, then verify / repair for at most `maxRounds` rounds */
  app.post('/api/sessions/:id/goal', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const launch = startGuard(l)
    const b = (await c.req.json().catch(() => ({}))) as Partial<StartGoalBody>
    let spec: ReturnType<typeof normalizeGoal>
    try {
      spec = normalizeGoal({ objective: String(b.objective ?? ''), criteria: b.criteria ?? [], checks: b.checks ?? [], maxRounds: b.maxRounds })
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    const mode = b.mode ?? (l.mode === 'plan' ? 'default' : l.mode)
    if (!PLAN_EXECUTE_MODES.includes(mode as PlanExecuteMode)) return c.json({ error: `mode must be one of ${PLAN_EXECUTE_MODES.join(', ')}` }, 400)
    await waitForSessionRebuild(l)
    if (launch.cancelled()) return c.json(cancelled, 409)
    if (l.busy) return c.json({ error: 'a turn is already running' }, 409)
    const refused0 = spendRefusal(c, l)
    if (refused0) return refused0
    launch.claim()
    let s: Session
    try {
      s = await ensureSession(l)
      if (launch.cancelled()) return c.json(cancelled, 409)
    } catch (e: any) {
      l.busy = false
      return c.json(ensureFailed(e), 400)
    }
    // checks run without a prompt, but never past a deny rule
    const refused = s.goalCheckDenials(spec.checks)
    if (refused.length) {
      l.busy = false
      return c.json({ error: goalDenialMessage(refused), denied: refused }, 400)
    }
    // and never past a PreToolUse hook that blocks it (run once here as a Bash call)
    let hookBlocked: Awaited<ReturnType<Session['goalCheckHookBlocks']>>
    try {
      hookBlocked = await s.goalCheckHookBlocks(spec.checks)
      if (launch.cancelled()) return c.json(cancelled, 409)
    } catch (e: any) {
      l.busy = false
      return c.json({ error: e?.message ?? String(e) }, 400)
    }
    if (hookBlocked.length) {
      l.busy = false
      return c.json({ error: goalDenialMessage(hookBlocked), denied: hookBlocked }, 400)
    }
    store.updateMeta(l.id, { mode })
    void runTurn(l, spec.objective, (signal) => s.runGoal(spec, { mode: mode as PlanExecuteMode, signal, hooksChecked: true }))
    return c.json({ ok: true, mode: mode as PlanExecuteMode, rounds: spec.maxRounds } satisfies StartGoalResponse, 202)
  })

  /** a message for a busy session: steer the running turn when possible, otherwise queue it */
  // A steer can be delivered now, edited, or put back in the queue. Keep the privacy choice in all three cases.
  function addPending(l: LiveSession, text: string, kind: 'queue' | 'steer', id: string = crypto.randomUUID(), front = false, images: AttachedImage[] = [], remember = true): QueueItem {
    const t = text.trim()
    let item: QueueItem
    if (kind === 'steer' && steerable(l)) {
      l.session!.steer(t, id, images, remember)
      item = { ...l.session!.pendingSteers().find((x) => x.id === id)!, kind: 'steer' }
    } else {
      item = { id, text: t, kind: 'queue', at: new Date().toISOString(), ...(images.length ? { images } : {}), ...(remember ? {} : { remember: false as const }) }
      if (front) l.queue.unshift(item)
      else l.queue.push(item)
    }
    emitQueue(l)
    return item
  }

  /** remove an item wherever it is; undefined when it is gone (e.g. a steer already delivered) */
  function takePending(l: LiveSession, itemId: string): QueueItem | undefined {
    const steer = l.session?.cancelSteer(itemId)
    if (steer) return { ...steer, kind: 'steer' }
    const i = l.queue.findIndex((x) => x.id === itemId)
    return i >= 0 ? l.queue.splice(i, 1)[0] : undefined
  }

  app.patch('/api/sessions/:id/queue/:itemId', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as UpdateQueueBody
    if (b.text !== undefined && (typeof b.text !== 'string' || b.text.length > MAX_TEXT)) return c.json({ error: 'text must be a string' }, 400)
    if (b.kind !== undefined && b.kind !== 'queue' && b.kind !== 'steer') return c.json({ error: `bad kind ${b.kind}` }, 400)
    if (b.removeImages !== undefined && (!Array.isArray(b.removeImages) || b.removeImages.some((x) => typeof x !== 'string'))) return c.json({ error: 'removeImages must be a list of paths' }, 400)
    const itemId = c.req.param('itemId')
    const cur = pendingItems(l).find((x) => x.id === itemId)
    if (!cur) return c.json({ error: 'no such pending message (it may have been sent already)' }, 404)
    // a message needs text or at least one image
    const nextText = b.text !== undefined ? b.text.trim() : cur.text
    const nextImages = (cur.images ?? []).filter((i) => !b.removeImages?.includes(i.path))
    if (!nextText && !nextImages.length) return c.json({ error: 'text must be a non-empty string' }, 400)
    const kind = b.kind ?? cur.kind
    if (kind === 'steer' && !steerable(l)) return c.json({ error: 'nothing to steer: no turn is running' }, 409)
    if (cur.kind === 'queue' && kind === 'queue') {
      // edit in place, keep the position
      const q = l.queue.find((x) => x.id === itemId)!
      q.text = nextText
      if (nextImages.length) q.images = nextImages
      else delete q.images
      emitQueue(l)
      return c.json({ ...q })
    }
    const taken = takePending(l, itemId)
    if (!taken) return c.json({ error: 'no such pending message (it may have been sent already)' }, 404)
    // a steer moved back to the queue goes first: it was meant for now
    return c.json(addPending(l, nextText, kind, itemId, cur.kind === 'steer', nextImages, cur.remember !== false))
  })

  app.delete('/api/sessions/:id/queue/:itemId', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const taken = takePending(l, c.req.param('itemId'))
    if (!taken) return c.json({ error: 'no such pending message (it may have been sent already)' }, 404)
    emitQueue(l)
    return c.json({ ok: true })
  })

  /** send a pending message now: steer the running turn, or start a turn when idle (e.g. after a stop) */
  app.post('/api/sessions/:id/queue/:itemId/send', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const launch = startGuard(l)
    const itemId = c.req.param('itemId')
    await waitForSessionRebuild(l)
    if (launch.cancelled()) return c.json(cancelled, 409)
    const cur = pendingItems(l).find((x) => x.id === itemId)
    if (!cur) return c.json({ error: 'no such pending message (it may have been sent already)' }, 404)
    if (l.busy) {
      if (!steerable(l)) return c.json({ error: 'busy compacting; it will run afterwards' }, 409)
      if (cur.kind === 'steer') return c.json({ ...cur })
      takePending(l, itemId)
      return c.json(addPending(l, cur.text, 'steer', itemId, false, cur.images ?? [], cur.remember !== false))
    }
    const refused = spendRefusal(c, l)
    if (refused) return refused
    launch.claim()
    try {
      await ensureSession(l)
      if (launch.cancelled()) return c.json(cancelled, 409)
    } catch (e: any) {
      l.busy = false
      return c.json(ensureFailed(e), 400)
    }
    // While initialization was pending the user could have edited or removed the message.
    const latest = takePending(l, itemId)
    if (!latest) {
      l.busy = false
      return c.json({ error: 'no such pending message' }, 404)
    }
    emitQueue(l)
    void runTurn(l, latest.text, undefined, latest.images ?? [], latest.remember !== false, undefined, undefined, true)
    return c.json({ ok: true }, 202)
  })

  app.post('/api/sessions/:id/compact', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const launch = startGuard(l)
    const b = (await c.req.json().catch(() => ({}))) as CompactBody
    await waitForSessionRebuild(l)
    if (launch.cancelled()) return c.json(cancelled, 409)
    if (l.busy) return c.json({ error: 'a turn is running; compact after it finishes' }, 409)
    const refused = spendRefusal(c, l)
    if (refused) return refused
    launch.claim()
    try {
      await ensureSession(l)
      if (launch.cancelled()) return c.json(cancelled, 409)
    } catch (e: any) {
      l.busy = false
      return c.json(ensureFailed(e), 400)
    }
    void runCompact(l, typeof b.instructions === 'string' ? b.instructions.slice(0, 2000) : undefined)
    return c.json({ ok: true }, 202)
  })
}
