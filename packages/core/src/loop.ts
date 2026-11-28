import { createSplitTool, SPLIT_TOOL } from './agents/split'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { jsonSchema, tool, type ModelMessage, type ToolSet } from 'ai'
import { contextMessages, DEFAULT_COMPACT_THRESHOLD } from './context/compact'
import { createTaskTool, DEFAULT_TASK_LIMITS, loadAgentRoles, Slots, TASK_TOOL, type AgentRole, type TaskLimits, applyRoleModels, BackgroundHelpers, createHelperTools, HELPER_STATUS_TOOL, } from './agents'
import type { AgentEvent, ApprovalDecision, RuleScope, } from './events'
import { HookRunner, type HookDecision, } from './hooks'
import { pluginSkills } from './plugins'
import { buildSystemPrompt, stableTools } from './instructions/system-prompt'
import { loadSkillsForSession } from './skills/library'; import { skillsWithoutOff } from './skills/save-skill'
import type { ReplyLanguage } from './instructions/reply-language'
import { isSecretFile, PermissionEngine, type PermissionMode } from './permission/engine'
import { applyRewind, MemoryCheckpointStore, planRewind } from './session/checkpoints'
import { createAgentShell } from './session/agent-shell'
import { MemorySessionStore, } from './session/store'
import { countToolImages, DEFAULT_MAX_IMAGES, IMAGE_TOKEN_ESTIMATE, imageMeta, modelAcceptsImages, type ToolImage } from './context/images'
import type { ImageDescription } from './context/vision-relay'
import { applyPatchTool, BackgroundJobs, builtinTools, createSessionReadFiles, registerSkillTool, ToolRegistry, usesApplyPatchModel, type AgentTool, type ToolContext } from './tools'
import { createRunCheckpoint, interruptedRun } from './session/run-state'
import { LoopGuard, RetryBudget, STREAM_DEFAULTS, type StreamSettings } from './resilience'
import { executePlanMessage, planTool, readPlan, type PlanRecord } from './plan/document'
import { goalVerdictTool, } from './goal'
import { mergeRules, subtractRules } from './permission/rules-sync'
import { appendPermissionAudit, type AuditActor, type PermissionAuditEntry } from './permission/audit'
import { detectSandbox, NO_SANDBOX, type SandboxPolicy, type SandboxSupport } from './sandbox'
import { ASK_USER_TOOL, validateReply, type QuestionReply, type UserQuestion } from './tools/ask-user'
import { isLocalModel, isRemoteSelfHosted, serverContextOf, } from './provider/connection-model'
import { LEAN_HIDDEN_TOOLS, cleanLocalModelSettings, localModelSettings, } from './context/local-model'
import { createSessionOverflow, createSessionRecorder, createSessionRules, createTokenState, resolveSessionWindow, wrapCompactionRun } from './loop-helpers'
import { DEFAULT_MAX_IMAGE_PIXELS } from './context/image-resize'
import { createLearning } from './engine/learn'
import { createSubagents } from './engine/subagents'
import { createModelStep } from './engine/model-step'
import { createToolRunner } from './engine/tool-runner'
import { createParallelReads } from './engine/parallel-reads'
import { createDeferCodeTools, deferCodeToolsEnabled } from './engine/defer-code-tools'
import { createGoalRunner, type GoalState } from './engine/goal-run'
import { createVisionRelay, relayIdOf } from './engine/vision-relay'
import { priorTasksFrom } from './engine/plan-helpers'
import { runCompaction, type RunCompactionOptions } from './engine/compaction'
import { createSessionSlow } from './engine/slow-chat'
import { createStepTools } from './engine/step-tools'
import { createTurnStart } from './engine/turn-start'
import { createTurnEnd } from './engine/turn-end'
import { resolveSessionMaxSteps } from './engine/step-limit'
import { toolJsonSchema, storedReasoning, withMeta, withPluginAgents, withPluginHooks, } from './engine/helpers'
import type { SendOptions, Session, SessionOptions, SteerItem } from './engine/types'
export * from './engine/types'
export { toolJsonSchema } from './engine/helpers'
export function createSession(o: SessionOptions): Session {
  const id = o.sessionId ?? randomUUID()
  const store = o.store ?? new MemorySessionStore()
  const modelId = o.modelId ?? (typeof o.model === 'string' ? o.model : `${o.model.provider}/${o.model.modelId}`)
  /** BL-282: a model on a local server (Ollama, LM Studio, …) gets the local speed-ups */
  let local = o.localModel ?? isLocalModel(o.model)
  const localCfg = localModelSettings(o.localModels)
  const leanTools = () => local && localCfg.leanTools
  if (!store.get(id)) store.create({ id, cwd: o.cwd, model: modelId, createdAt: new Date().toISOString() })
  const all: AgentTool[] = [...(o.tools ?? [...builtinTools(), ...(usesApplyPatchModel(modelId) ? [applyPatchTool] : [])]), ...(o.extraTools ?? [])].filter((t) => o.askUser !== false || t.name !== ASK_USER_TOOL)
  const registry = new ToolRegistry(all, o.toolAllow)
  const baseSkills = loadSkillsForSession({ cwd: o.cwd, home: o.home, skillDirs: o.skillDirs })
  const skills = skillsWithoutOff([...baseSkills, ...pluginSkills(o.plugins ?? []).filter((s) => !baseSkills.some((b) => b.name === s.name))], o.disabledSkills)
  const skillTools = registerSkillTool({ registry, skills, skillTool: o.skillTool, home: o.home ?? os.homedir() }) // Skill (+ DR-c: a skill's own tools, hidden until it loads)
  // BL-309b: withhold code-nav/LSP schemas until LoadCodeTools (cloud coding; local uses leanTools)
  const deferRebuild: { run: () => void } = { run: () => {} }
  const defer = createDeferCodeTools({
    enabled: deferCodeToolsEnabled({ deferCodeTools: o.deferCodeTools, local, leanTools: leanTools() }) && !o.agentPreamble,
    available: registry.list().map((t) => t.name),
    onLoad: () => deferRebuild.run(),
  })
  if (defer.on && !registry.get(defer.tool.name)) registry.register(defer.tool)
  // BL-082: long-term memory (project memories belong to the main checkout, also from a worktree)
  // BL-202: memory / lessons can be switched while a turn runs (`setLearning`), applied before the agent's next step
  const learn = createLearning({ o, id, store, registry })
  const agentRoles: AgentRole[] = o.agents === false ? [] : [...(o.agents ?? (o.tools ? [] : withPluginAgents(loadAgentRoles(o.cwd, o.home).roles, o.plugins)))]
  const taskLimits: TaskLimits = { ...DEFAULT_TASK_LIMITS, ...o.taskLimits }
  if (agentRoles.length && !registry.get(TASK_TOOL)) registry.register(createTaskTool(agentRoles, taskLimits))
  if (agentRoles.length && !registry.get(SPLIT_TOOL)) registry.register(createSplitTool())
  const writerSlots = new Slots(taskLimits.maxWriters)
  const helpers = o.helpers ?? new BackgroundHelpers()
  if (agentRoles.length && !registry.get(HELPER_STATUS_TOOL)) for (const t of createHelperTools(helpers)) registry.register(t)
  /** running sub-agent sessions (permission answers are routed to them) */
  const children = new Map<string, Session>()
  const permissions = new PermissionEngine({ mode: o.mode, rules: o.rules, cwd: o.cwd, ...(o.outboundGate ? { outbound: true } : {}), ...(o.execApproval ? { execApproval: o.execApproval } : {}), ...(o.fullAccessGate ? { fullAccessGate: o.fullAccessGate } : {}) })
  /**
   * BL-218: a running sub-agent follows rule changes of this session (Permissions panel edits, settings files edited
   * by hand), keeping any "Allow always" rules of its own.
   */
  const followParentRules = (childPerms: PermissionEngine) => {
    let seen = permissions.rules()
    childPerms.beforeCheck = () => {
      permissions.beforeCheck?.()
      const now = permissions.rules()
      if (JSON.stringify(now) === JSON.stringify(seen)) return
      childPerms.setRules(mergeRules(now, subtractRules(childPerms.rules(), seen)))
      seen = now
    }
  }
  /** PresentPlan is offered in plan mode only (never to sub-agents, which report to their parent) */
  const planOn = () => permissions.mode === 'plan' && o.planTool !== false && !o.agentPreamble
  /** GoalVerdict is offered only during a goal's acceptance (verify) turn */
  /** BL-029: GoalVerdict is offered while `verifying`; the model's verdict lands in `verdict` (see engine/goal-run.ts) */
  const goalState: GoalState = { verifying: false, verdict: undefined }
  const modelTools = () => stableTools([...skillTools.filter(defer.filter(registry.list().filter((t) => !learn.toolOff(t.name) && !(leanTools() && (LEAN_HIDDEN_TOOLS.has(t.name) || t.name === defer.tool.name))))), ...(planOn() ? [planTool] : []), ...(goalState.verifying ? [goalVerdictTool] : [])])
  let replyLanguage: ReplyLanguage | undefined = o.replyLanguage ? { ...o.replyLanguage } : undefined
  const buildPrompt = () => {
    const { items, rules, retired, profile } = learn.capture()
    return buildSystemPrompt({
      cwd: o.cwd,
      mode: permissions.mode,
      tools: modelTools(),
      ...(leanTools() ? { leanTools: true } : {}),
      ...(defer.on && !leanTools() && !defer.loaded() ? { deferCodeTools: true } : {}),
      skills,
      home: o.home,
      worktree: o.worktree,
      ...(sandboxState.policy.mode !== 'full' ? { sandbox: sandboxState } : {}),
      ...(learn.memoryOn ? { memory: { items, tool: true, recall: true, ...(profile ? { profile } : {}) } } : {}),
      ...(learn.experienceOn ? { experience: { rules, tool: true, ...(retired.length ? { retired } : {}) } } : {}),
      ...(replyLanguage && !o.agentPreamble ? { replyLanguage } : {}),
    })
  }
  let sandboxSupport: SandboxSupport | undefined = o.sandboxSupport
  const supportNow = () => (sandboxSupport ??= detectSandbox())
  const sandboxState: { policy: SandboxPolicy; support?: SandboxSupport } = { policy: o.sandbox ?? NO_SANDBOX }
  if (sandboxState.policy.mode !== 'full') sandboxState.support = supportNow()
  let system = buildPrompt()
  deferRebuild.run = () => { system = buildPrompt() }
  const jobs = o.jobs ?? new BackgroundJobs()
  const ctx: ToolContext = { cwd: permissions.cwd, readFiles: createSessionReadFiles(store, id, permissions.cwd), jobs, sandbox: sandboxState, readDenied: (p, tool) => !!permissions.denyReason({ tool, kind: 'read', paths: [p] }), editDenied: (p) => permissions.denyReason({ tool: 'Edit', kind: 'edit', paths: [p] }) ?? (isSecretFile(p) ? 'possible secret file' : undefined), ...(o.lsp ? { lsp: o.lsp } : {}), ...(o.autoBackground ? { autoBackground: o.autoBackground } : {}), ...(o.commandEnv ? { commandEnv: o.commandEnv } : {}) }
  const checkpoints = o.checkpoints ?? store.checkpoints ?? new MemoryCheckpointStore()
  const recorder = createSessionRecorder(checkpoints, o.checkpointTo?.sessionId ?? id, o.home)
  const checkpointIndex = () => (o.checkpointTo ? o.checkpointTo.index() : userIndex) // checkpoint key for the edit being made now (a sub-agent records under its parent's user message)
  if (!o.checkpointTo) ctx.shell = createAgentShell({ store, id, root: permissions.cwd, record: (cmd, shown, before, after) => checkpointIndex() >= 0 && recorder.shell(checkpointIndex(), cmd, shown, before, after) }) // INV-2d
  /** settings hooks first, then trusted plugin hooks (BL-080c) */
  const hookConfig = withPluginHooks(o.disableAllHooks ? {} : (o.hooks ?? {}), o.disableAllHooks ? [] : o.plugins)
  const hooks = new HookRunner(hookConfig, { cwd: o.cwd, sessionId: id, logFile: o.hookLog, env: o.hookEnv })
  /** rules added by "always allow" in this session (persisted in session.meta; audit tells them apart from settings rules) */
  const sessionRules = createSessionRules(store, id, permissions)
  function audit(e: Omit<PermissionAuditEntry, 'at' | 'sessionId' | 'mode' | 'agent'>) {
    if (!o.permissionAudit) return
    appendPermissionAudit(o.permissionAudit, {
      at: new Date().toISOString(),
      sessionId: o.auditTo?.sessionId ?? id,
      ...(o.auditTo ? { agent: o.auditTo.agent } : {}),
      mode: permissions.mode,
      ...e,
    })
  }
  /** who an engine verdict came from */
  const verdictActor = (reason: string): AuditActor => {
    const m = /^(?:allowed|denied) by rule (.+)$/.exec(reason)
    if (m) return sessionRules.has(m[1]!) ? 'session-rule' : 'rule'
    if (reason.startsWith('auto-review:') || /hook/i.test(reason)) return reason.startsWith('auto-review:') ? 'review' : 'hook' // BL-270a: Auto-review
    if (/mode/.test(reason)) return 'mode'
    return 'system'
  }
  const redactOutput = o.redactToolOutput !== false
  /** report each hook run; blocked runs carry what the block did to the turn */
  function* hookEvents(d: HookDecision, blockedEffect?: Extract<AgentEvent, { type: 'hook.result' }>['effect']): Generator<AgentEvent> {
    for (const r of d.runs)
      yield {
        type: 'hook.result',
        ...r,
        ...(r.outcome === 'blocked' && blockedEffect ? { effect: blockedEffect } : r.outcome === 'ok' && d.context && /context/.test(r.message ?? '') ? { effect: 'context' as const } : {}),
      }
  }
  /** stored index of the user message the running turn is working on (checkpoint key) */
  let userIndex = -1
  const streamCfg = { ...STREAM_DEFAULTS, ...Object.fromEntries(Object.entries(o.stream ?? {}).filter(([, v]) => typeof v === 'number' && v >= 0)) } as Required<StreamSettings>
  const retryBudget = new RetryBudget(streamCfg.retryBudget, streamCfg.retryWindowMs)
  const loopGuard = o.loopGuard === false ? undefined : new LoopGuard(o.loopGuard)
  const pending = new Map<string, (a: { decision: ApprovalDecision; message?: string; scope?: RuleScope; edit?: { body: string } }) => void>()
  const questions = new Map<string, { toolCallId: string; questions: UserQuestion[]; resolve: (r: { reply: QuestionReply; aborted?: boolean }) => void }>()
  const maxSteps = resolveSessionMaxSteps({ maxSteps: o.maxSteps })
  const connWindow = () => (typeof (o.model as any)?.connectionContextWindow === 'number' ? (o.model as any).connectionContextWindow : undefined)
  /** BL-282b: explicit contextWindow (compaction option, connection setting, or local-models setting) wins; otherwise kept modelLimit clamps default/probed windows */
  const setWindow = o.compaction?.contextWindow ?? cleanLocalModelSettings(o.localModels)?.contextWindow
  const calcWindow = (probed?: number) => resolveSessionWindow({ store, id, modelId, explicit: setWindow ?? connWindow(), probed, fallback: local ? localCfg.contextWindow : undefined })
  let window = calcWindow()
  const threshold = o.compaction?.threshold ?? DEFAULT_COMPACT_THRESHOLD
  const autoCompact = o.compaction?.auto !== false
  let running = false, inTurn = false, planSaved = false
  const steers: SteerItem[] = []
  const systemText = () => ((t) => ((x) => (x ? `${t}\n\n${x}` : t))(o.systemExtra?.()?.trim()))(o.systemPrompt ?? (o.agentPreamble ? `${o.agentPreamble}\n\n${system.text}` : system.text))
  /** BL-061b: does this session's model get tool images (screenshots) as pictures */
  const vision = modelAcceptsImages(modelId, o.vision?.enabled)
  const maxImages = typeof o.vision?.maxImages === 'number' && Number.isFinite(o.vision.maxImages) ? Math.max(0, Math.min(20, Math.floor(o.vision.maxImages))) : DEFAULT_MAX_IMAGES
  /** BL-282: pictures larger than this many pixels are scaled down before they are sent (0 = as they are) */
  const maxPixels = o.vision?.maxPixels ?? DEFAULT_MAX_IMAGE_PIXELS
  /** BL-282b: the model server is on another machine: pictures go out as the smaller of PNG / JPEG */
  let compactImages = isRemoteSelfHosted(o.model)
  /** what the attached images add to the estimate (only the newest `maxImages` are sent) */
  const imageTokens = (messages: ModelMessage[]) => (vision ? Math.min(countToolImages(messages), maxImages) * IMAGE_TOKEN_ESTIMATE : 0)
  const relayId = relayIdOf(vision, o.vision?.relay)
  const { relayFor } = createVisionRelay({ vision, relayId, resolveModel: o.resolveModel, home: o.home ?? os.homedir(), fastVision: localCfg.fastVision, maxPixels })
  /** tool.result events carry the images and whether this model sees them */
  const imagesField = (images?: ToolImage[]) => (images?.length ? { images, imagesToModel: vision } : {})
  const tokens = createTokenState({ store, id, model: o.model, customSystemPrompt: o.systemPrompt !== undefined, systemText, imageTokens, toolSchemas: () => modelTools().map((t) => ({ name: t.name, description: t.description, schema: toolJsonSchema(t) })) })
  const { currentTokens } = tokens
  const { mark: runMark, repair: repairRun, fail: runFail } = createRunCheckpoint(store, id) // BL-301a/b
  const compactNow = (reason: 'auto' | 'manual', signal?: AbortSignal, instructions?: string, compactOpts?: RunCompactionOptions) =>
    wrapCompactionRun(o.model, (model) =>
      runCompaction({ store, id, model, modelId, local, fastCompaction: localCfg.fastCompaction, window: () => window, threshold, todos: () => ctx.todos, systemText, toolTokens: tokens.toolTokens, imageTokens, currentTokens, repairRun, resetReported: tokens.resetReported }, reason, signal, instructions, compactOpts),
    )

  // Tools are passed to the model *without* execute: our loop runs them so it can gate on permissions.
  const toolSet = (): ToolSet => Object.fromEntries(modelTools().map((t) => [t.name, tool({ description: t.description, inputSchema: jsonSchema(toolJsonSchema(t)) })]))

  const onOverflow = createSessionOverflow({
    window: () => window, setWindow: (n) => { window = n },
    keepLimit: (n) => store.updateMeta(id, { modelLimit: { model: modelId, tokens: n } }),
    autoCompact, currentTokens, baseTokens: tokens.baseTokens, canCompactAuto: tokens.canCompactAuto,
    compact: (sig) => compactNow('auto', sig, undefined, { allowFallback: true }),
  })
  const makeModelStep = () => createModelStep({
    o, modelId, id, store, streamCfg, retryBudget, systemText, toolSet, local, localCfg, vision, maxImages, maxPixels, compactImages, threshold,
    window: () => window, currentTokens, setReported: tokens.setReported, onGiveUp: (m) => runFail(m), onOverflow,
    onSlow: createSessionSlow({ window: () => window, threshold, autoCompact, currentTokens, canCompactAuto: tokens.canCompactAuto, stream: streamCfg, compact: (sig, co) => compactNow('auto', sig, undefined, co) }),
  })
  let modelStep = makeModelStep()
  const serverWindow = (local || (o.localModel === undefined && typeof (o.model as any)?.serverReady === 'function')) && setWindow === undefined
    ? serverContextOf(o.model).then((n) => {
        const nowLocal = o.localModel ?? isLocalModel(o.model)
        if (nowLocal !== local) { local = nowLocal; compactImages = isRemoteSelfHosted(o.model); window = calcWindow(); system = buildPrompt(); modelStep = makeModelStep() }
        if (n && setWindow === undefined && connWindow() === undefined) window = calcWindow(n)
      }, () => {})
    : undefined
  async function* send(text: string, opts: SendOptions = {}): AsyncGenerator<AgentEvent> {
    if (running) throw new Error('a turn is already running in this session')
    // BL-202: a switch asked for as the last turn ended (no step left to pick it up)
    if (learn.applySwitch()) system = buildPrompt()
    // BL-082: memories saved since the prompt was built (Remember, settings) apply from the next turn
    if (learn.promptStale()) system = buildPrompt()
    running = true
    inTurn = true
    // BL-282b: give the server probe a moment on the first turn (it started when the session was made)
    if (serverWindow) await Promise.race([serverWindow, new Promise((r) => setTimeout(r, 1500).unref?.())])
    learn.startTurn()
    let turnError = false
    try {
      for await (const e of turn(text, opts)) {
        if (e.type === 'error') turnError = true
        yield* learn.afterEvent(e, { turnError, text, remember: opts.remember !== false && !opts.dontRemember })
        if (e.type === 'done') {
          // from here on a message can't reach this turn; undelivered steers (stop, error, step limit) go back
          inTurn = false
          if (steers.length) yield { type: 'steer.unapplied', items: steers.splice(0) }
        }
        yield e
      }
    } finally {
      running = inTurn = false
      runMark(undefined)
      // BL-202: a switch that came after the last step applies now (the next message gets the rebuilt prompt)
      if (learn.applySwitch()) system = buildPrompt()
    }
  }

  /** deliver pending steering messages as one user message; true when something was added */
  function* applySteers(): Generator<AgentEvent, boolean> {
    if (!steers.length) return false
    const items = steers.splice(0)
    const text = items
      .map((x) => x.text)
      .filter(Boolean)
      .join('\n\n')
    const images = items.flatMap((x) => x.images ?? [])
    const attached = imageMeta(images)
    store.append(id, { role: 'user', content: attached ? [{ type: 'text', text, providerOptions: attached }] : text })
    userIndex = store.get(id)!.messages.length - 1
    yield { type: 'steer.applied', ids: items.map((x) => x.id), text, index: userIndex, ...(images.length ? { images } : {}) }
    return true
  }

  async function* turn(text: string, opts: SendOptions): AsyncGenerator<AgentEvent> {
    const signal = opts.signal
    ctx.signal = signal
    planSaved = false
    const hookOpts = () => ({ signal, permissionMode: permissions.mode })
    if (!(yield* startTurn(text, opts, hookOpts))) return // BL-340e: hooks, reminders, the stored user message
    subagents.newTurn()
    loopGuard?.reset()
    let compactFailed = false
    const stopState = { stopContinues: 0 }
    for (let step = 1; step <= maxSteps; step++) {
      if (signal?.aborted) return yield { type: 'done', reason: 'aborted' }
      if (step > 1) yield* applySteers()
      if (step > 1) yield* learn.refresh(() => { system = buildPrompt() })
      if (autoCompact && !compactFailed && tokens.shouldAutoCompact(window, threshold)) {
        const beforeEst = tokens.estimatedTokens()
        const compacted = yield* compactNow('auto', signal)
        if (!compacted || tokens.shouldAutoCompact(window, threshold) || tokens.estimatedTokens() >= Math.floor(beforeEst * 0.9)) {
          compactFailed = true
        }
        if (signal?.aborted) return yield { type: 'done', reason: 'aborted' }
      }
      yield { type: 'step.start', step }
      let descriptions: Map<string, ImageDescription> | undefined
      if (relayId) {
        const now = store.get(id)!
        try {
          descriptions = yield* relayFor(contextMessages(now.messages, now.meta.compactions), signal)
        } catch {
          if (signal?.aborted) return yield { type: 'done', reason: 'aborted' }
        }
      }
      const modelOut = yield* modelStep(signal, descriptions, step)
      if (!modelOut) return
      const { textOut, reasoningOut, reasoningBlocks, textMeta, calls } = modelOut
      store.append(id, {
        role: 'assistant',
        content: [
          // Keep reasoning in history: DeepSeek's thinking mode rejects (400) tool-call follow-ups
          // whose assistant turns lack the original reasoning_content; Anthropic needs the signed blocks.
          ...storedReasoning(reasoningBlocks, reasoningOut),
          ...(textOut ? [{ type: 'text' as const, text: textOut, ...withMeta(textMeta) }] : []),
          ...calls.map((c) => ({ type: 'tool-call' as const, toolCallId: c.toolCallId, toolName: c.toolName, input: c.input, ...withMeta(c.meta) })),
        ],
      })
      runMark({ step, phase: calls.length ? 'tools' : 'model', pending: calls.map((c) => c.toolCallId) })
      // a steer that arrived while the model was answering, a Stop hook asking for more, a plan in the answer (BL-340e)
      if (!calls.length) {
        if ((yield* endTurn(textOut, step, signal, hookOpts, stopState)) === 'continue') continue
        return
      }

      if ((yield* stepTools(calls, signal)) === 'loop') return yield { type: 'done', reason: 'loop' }
    }
    if (Number.isFinite(maxSteps)) store.updateMeta(id, { stepPause: { steps: maxSteps, at: new Date().toISOString() } })
    yield { type: 'done', reason: 'max_steps', ...(Number.isFinite(maxSteps) ? { steps: maxSteps } : {}) }
  }

  const { runTool, writePlan, runPlanned } = createToolRunner({
    o, id, store, registry, permissions, ctx, learn, planOn, goalState, hooks, hookEvents, audit, verdictActor, sessionRules, pending, questions, recorder, checkpointIndex, redactOutput, agentRoles,
    subagents: () => subagents,
    onPlanSaved: () => { planSaved = true },
  })
  const subagents = createSubagents({
    o, id, modelId, store, registry, permissions, ctx, agentRoles, taskLimits, writerSlots, helpers, children, jobs, sandboxState, checkpoints, checkpointIndex, hookConfig, followParentRules,
    createChild: createSession,
    runTool: (toolCallId, name, input) => runTool(toolCallId, name, input),
  })
  const reads = createParallelReads({ on: o.parallelReads !== false && process.env.ODE_PARALLEL_READS !== '0', registry, permissions, ctx, hooks, runTool: (c, n, i) => runTool(c, n, i), result: (c, r) => ({ type: 'tool.result', toolCallId: c.toolCallId, name: c.toolName, output: r.output, isError: r.isError, ...imagesField(r.images) }) })

  const priorTasks = () => priorTasksFrom(store.get(id)?.messages ?? [])
  const stepTools = createStepTools({ o, id, store, registry, ctx, agentRoles, jobs, helpers, loopGuard, reads, runTool, runPlanned, priorTasks, imagesField, runMark }) // BL-340d
  const startTurn = createTurnStart({ o, id, store, hooks, hookEvents, ctx, helpers, repairRun, runMark, setUserIndex: (i) => { userIndex = i } }) // BL-340e
  const endTurn = createTurnEnd({ id, store, hooks, hookEvents, maxSteps, steersPending: () => steers.length > 0, planOn, planSaved: () => planSaved, writePlan }) // BL-340e

  const goalRun = createGoalRunner({
    o,
    id,
    store,
    permissions,
    hooks,
    hookEvents,
    audit,
    send,
    setMode: (m) => setMode(m),
    isRunning: () => running,
    rebuildPrompt: () => {
      system = buildPrompt()
    },
    state: goalState,
  })

  function setMode(mode: PermissionMode) {
    permissions.mode = mode
    // running sub-agents follow the parent's mode (a stricter mode applies to them at once)
    for (const c of children.values()) c.setMode(mode)
    helpers.setMode(mode)
    system = buildPrompt()
  }

  return {
    id,
    modelId,
    permissions,
    tools: registry,
    get system() {
      return system
    },
    messages: () => store.get(id)!.messages,
    interrupted: () => interruptedRun(store.get(id)!.meta, store.get(id)!.messages, { live: running }),
    send,
    respond(requestId, decision, message, opts) {
      const r = pending.get(requestId)
      if (r) return r({ decision, message, ...(opts?.scope ? { scope: opts.scope } : {}), ...(opts?.edit ? { edit: opts.edit } : {}) })
      for (const c of children.values()) if (c.pendingRequests().includes(requestId)) return c.respond(requestId, decision, message, opts)
      if (helpers.respond(requestId, decision, message, opts)) return
      throw new Error(`No pending permission request ${requestId}`)
    },
    pendingRequests: () => [...pending.keys(), ...[...children.values()].flatMap((c) => c.pendingRequests()), ...helpers.pendingRequests()],
    answerQuestion(requestId, reply) {
      const q = questions.get(requestId)
      if (!q) throw new Error(`No pending question ${requestId}`)
      const r = validateReply(q.questions, reply)
      if (typeof r === 'string') throw new Error(`Invalid answer: ${r}`)
      q.resolve({ reply: r })
    },
    pendingQuestions: () => [...questions].map(([requestId, q]) => ({ requestId, toolCallId: q.toolCallId, questions: q.questions })),
    contextMessages: () => {
      const s = store.get(id)!
      return contextMessages(s.messages, s.meta.compactions)
    },
    contextUsage: () => ({ tokens: currentTokens(), window, threshold }),
    async *compact(opts = {}) {
      if (running) {
        yield { type: 'context.compact_failed', reason: 'manual', message: 'Wait for the running turn to finish.' }
        return false
      }
      running = true
      try {
        return yield* compactNow('manual', opts.signal, opts.instructions)
      } finally {
        running = false
      }
    },
    jobs,
    helpers, childAgents: { state: (c) => subagents.childState(c), message: (c, t) => subagents.messageChild(c, t), stop: (c) => subagents.stopChild(c) }, // NS-a
    hooks,
    agents: applyRoleModels(agentRoles, o.roleModels),
    vision,
    get memory() {
      return learn.memory
    },
    get experience() {
      return learn.experience
    },
    get learningPending() {
      return learn.pending
    },
    setLearning(next) {
      learn.want(next)
      if (running) return
      // idle: applied now; the prompt is rebuilt for the next message
      if (learn.applySwitch()) system = buildPrompt()
    },
    ...(relayId ? { visionRelay: relayId } : {}),
    rewindPreview: (index) => planRewind({ store, checkpoints, sessionId: id, index }),
    rewind(index, opts) {
      if (running) throw new Error('Wait for the running turn to finish (or stop it) before rewinding.')
      const r = applyRewind({ store, checkpoints, sessionId: id, index, ...opts })
      // the model must re-read restored files before editing them
      for (const p of r.restored) ctx.readFiles.delete(p)
      if (opts.conversation) tokens.resetReported()
      return r
    },
    get busy() {
      return running
    },
    get acceptsSteer() {
      return inTurn
    },
    get replyLanguage() {
      return replyLanguage ? { ...replyLanguage } : undefined
    },
    setReplyLanguage(l) {
      const next = l ? { tag: l.tag, source: l.source } : undefined
      if (next?.tag === replyLanguage?.tag && next?.source === replyLanguage?.source) return
      replyLanguage = next
      system = buildPrompt()
    },
    steer(text, sid, images) {
      const t = text.trim()
      if (!t && !images?.length) throw new Error('steer text is empty')
      if (!inTurn) throw new Error('no turn is running; send the message instead')
      if (sid && steers.some((x) => x.id === sid)) throw new Error(`duplicate steer id ${sid}`)
      const item: SteerItem = { id: sid ?? randomUUID(), text: t, at: new Date().toISOString(), ...(images?.length ? { images: images.map((i) => ({ ...i })) } : {}) }
      steers.push(item)
      return item.id
    },
    pendingSteers: () => steers.map((x) => ({ ...x, ...(x.images ? { images: x.images.map((i) => ({ ...i })) } : {}) })),
    cancelSteer(sid) {
      const i = steers.findIndex((x) => x.id === sid)
      return i >= 0 ? steers.splice(i, 1)[0] : undefined
    },
    sandbox: () => ({ policy: sandboxState.policy, support: sandboxState.support ?? supportNow() }),
    setSandbox(policy) {
      sandboxState.policy = policy
      if (policy.mode !== 'full') sandboxState.support = supportNow()
      for (const c of children.values()) c.setSandbox(policy)
      helpers.setSandbox(policy)
      system = buildPrompt()
    },
    setMode(mode) {
      setMode(mode)
    },
    plan: () => store.get(id)!.meta.plan,
    async *executePlan(mode, opts = {}) {
      const record = store.get(id)!.meta.plan
      if (!record) throw new Error('this session has no plan to execute')
      if (running) throw new Error('a turn is already running in this session')
      if ((mode as string) === 'plan') throw new Error('pick a mode that can edit files to execute the plan')
      const msg = executePlanMessage(record, readPlan(record))
      setMode(mode)
      const plan: PlanRecord = { ...record, executedAt: new Date().toISOString(), executedMode: mode }
      store.updateMeta(id, { plan, mode })
      yield { type: 'plan.executed', plan, text: msg.text }
      yield* send(msg.text, { signal: opts.signal, context: [msg.context], remember: false })
    },
    goal: () => store.get(id)!.meta.goal,
    pastGoals: () => [...(store.get(id)?.meta.pastGoals ?? [])],
    runGoal: goalRun.runGoal,
    goalCheckDenials: goalRun.goalCheckDenials,
    goalCheckHookBlocks: goalRun.goalCheckHookBlocks,
  }
}
