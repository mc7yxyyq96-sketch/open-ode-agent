import { SPLIT_TOOL, type SplitInput } from '../agents/split'
// the tool executor (hooks, permission, checkpoints, result shaping), plan saving and the ask-user round trip
// moved out of the `createSession` closure. No behavior change.
import { randomUUID } from 'node:crypto'
import { isWriterRole, planBrief, SKIPPED_PREFIX, TASK_TOOL, toolsForRole, type AgentRole, type PlanNode, type PlanRun, type TaskInput } from '../agents'
import { noteCodeChanges } from '../codeintel/watch'
import type { ToolImage } from '../context/images'
import type { AgentEvent, ApprovalDecision, RuleScope } from '../events'
import { GOAL_VERDICT_TOOL, goalVerdictTool, type GoalVerdictInput } from '../goal'
import type { HookDecision, HookRunner } from '../hooks'
import type { AuditActor, PermissionAuditEntry } from '../permission/audit'
import { auditSubject } from '../permission/audit'
import { REPLAY_WARNING } from '../permission/always-offer'
import type { PermissionEngine } from '../permission/engine'
import { autoReviewEligible, reviewStep } from '../permission/auto-review'
import { applyDraftEdit, draftEditedNote } from '../permission/draft-edit'
import { shapeOutboundDraft } from '../permission/outbound-draft'
import { outboundMcp } from '../permission/outbound'
import { PLAN_TOOL, planTool, savePlan, type PlanInput, type PlanRecord } from '../plan/document'
import { redactSecrets } from '../secrets/redact'
import { redactDisplay } from '../secrets/redact-display'
import type { CheckpointRecorder } from '../session/checkpoints'
import type { SessionStore } from '../session/store'
import { diagnosticsAfterEdit, refreshWrittenFiles, type AgentTool, type ToolContext, type ToolRegistry } from '../tools'
import { ASK_USER_TOOL, formatReply, type AskUserInput, type QuestionReply, type UserQuestion } from '../tools/ask-user'
import type { GoalState } from './goal-run'
import { missingToolText, type StepDiagnostics } from './helpers'
import { guardedExecute } from './watchdog'
import type { Learning } from './learn'
import type { createSubagents } from './subagents'
import type { SessionOptions } from './types'
export type ToolRun = { output: string; isError: boolean; images?: ToolImage[] }

export interface ToolRunnerDeps {
  o: SessionOptions
  id: string
  store: SessionStore
  registry: ToolRegistry
  permissions: PermissionEngine
  ctx: ToolContext
  learn: Learning
  planOn: () => boolean
  goalState: GoalState
  hooks: HookRunner
  hookEvents: (d: HookDecision, blockedEffect?: Extract<AgentEvent, { type: 'hook.result' }>['effect']) => Generator<AgentEvent>
  audit: (e: Omit<PermissionAuditEntry, 'at' | 'sessionId' | 'mode' | 'agent'>) => void
  verdictActor: (reason: string) => AuditActor
  sessionRules: Set<string>
  pending: Map<string, (a: { decision: ApprovalDecision; message?: string; scope?: RuleScope; edit?: { body: string } }) => void>
  questions: Map<string, { toolCallId: string; questions: UserQuestion[]; resolve: (r: { reply: QuestionReply; aborted?: boolean }) => void }>
  recorder: CheckpointRecorder
  checkpointIndex: () => number
  isInterruptedReplay: (name: string, input: unknown) => boolean
  redactOutput: boolean
  agentRoles: AgentRole[]
  /** created after this runner (the sub-agent runners call back into `runTool`) */
  subagents: () => ReturnType<typeof createSubagents>
  /** a plan was saved during the running turn */
  onPlanSaved: () => void
}

export function createToolRunner({ o, id, store, registry, permissions, ctx, learn, planOn, goalState, hooks, hookEvents, audit, verdictActor, sessionRules, pending, questions, recorder, checkpointIndex, isInterruptedReplay, redactOutput, agentRoles, subagents, onPlanSaved }: ToolRunnerDeps) {
  async function* runTool(toolCallId: string, name: string, rawInput: unknown, diagStep?: { batch: StepDiagnostics; flush: boolean }, originalInput = rawInput, work?: { tools?: AgentTool[]; readback?: AgentTool; office?: AgentTool; active?: () => boolean }): AsyncGenerator<AgentEvent, { output: string; isError: boolean; images?: ToolImage[] }> {
    if (ctx.signal?.aborted) return { output: 'Interrupted by the user.', isError: true }
    if (learn.toolOff(name)) return { output: `${name} is not available: ${learn.memoryOn ? 'lessons were' : 'memory was'} turned off for this chat while you worked. Carry on without it.`, isError: true }
    const t = name === 'AnalyzeTable' && work?.readback?.name === name && work.readback.kind === 'read' ? work.readback
      : work?.office?.name === name ? work.office : name === PLAN_TOOL && planOn() ? planTool : name === GOAL_VERDICT_TOOL && goalState.verifying ? goalVerdictTool : registry.get(name)
    if (!t) return { output: missingToolText(name), isError: true }
    const parsed = t.inputSchema.safeParse(rawInput)
    if (!parsed.success) return { output: `Invalid input for ${name}: ${parsed.error.message}`, isError: true }
    let input = parsed.data
    // The ordinary Split schema strips planner flags. Only an explicit, live
    // development turn can attach this annotation to the permission preview.
    if (name === SPLIT_TOOL && subagents().developing(toolCallId)) input = { ...input, adaptive: true }
    if (o.toolGuard?.(name, input)) return { output: o.toolGuard(name, input) ?? '', isError: true } // e.g. the router's no-wait guard (pure, asked twice)
    if (name === ASK_USER_TOOL) return yield* askUser(toolCallId, input as AskUserInput)
    if (name === GOAL_VERDICT_TOOL) {
      goalState.verdict = input as GoalVerdictInput
      const n = goalState.verdict.criteria.length
      return { output: `Verdict recorded (${n} criteri${n === 1 ? 'on' : 'a'}). End your turn now with one short sentence; do not fix anything in this turn.`, isError: false }
    }
    if (name === PLAN_TOOL) {
      const p = input as PlanInput
      const r = writePlan(p.title, p.plan, 'tool', store.get(id)!.messages.length - 1)
      if ('error' in r) return { output: `Could not save the plan: ${r.error}`, isError: true }
      yield { type: 'plan.saved', plan: r.record, document: r.document }
      const steps = r.record.steps.length
      return {
        output:
          `Plan saved to ${r.record.relPath}${steps ? ` (${steps} step${steps === 1 ? '' : 's'})` : ''}${r.record.version > 1 ? `, revision ${r.record.version}` : ''}. ` +
          'The user will review it and either execute it or ask for changes. End your turn now with one short sentence; do not start implementing.',
        isError: false,
      }
    }
    const hookOpts = { subject: name, toolCallId, signal: ctx.signal, permissionMode: permissions.mode }
    const stack = t.source === 'visual-stack' && t.kind === 'exec'
    const launches = stack ? o.authorVisual?.launchCommands.map((command, i) => ({
      tool_name: 'Bash', tool_input: { command }, tool_use_id: toolCallId + '-service-' + i,
    })) : undefined
    let hookPermission: 'allow' | 'ask' | undefined
    if (hooks.has('PreToolUse')) {
      const d = await hooks.run('PreToolUse', { tool_name: name, tool_input: input, tool_use_id: toolCallId }, hookOpts)
      yield* hookEvents(d, 'blocked_tool')
      if (ctx.signal?.aborted) return { output: 'Interrupted by the user.', isError: true }
      if (d.blocked) {
        const sub = t.subject(input, ctx)
        audit({ toolCallId, tool: name, kind: sub.kind, subject: auditSubject(sub, input), outcome: 'denied', by: 'hook', reason: 'blocked by a PreToolUse hook', ...(d.reason ? { message: d.reason } : {}) })
        yield { type: 'permission.result', requestId: '', toolCallId, decision: 'deny_hook', message: d.reason }
        return { output: `Blocked by a PreToolUse hook: ${d.reason ?? 'no reason given'}`, isError: true }
      }
      if (d.permission === 'allow' || d.permission === 'ask') hookPermission = d.permission
      // A project launch must also pass any hooks scoped to Bash. The
      // commands are host-selected and never taken from the model's input.
      for (const launch of launches ?? []) {
        const gate = await hooks.run('PreToolUse', launch,
          { ...hookOpts, subject: 'Bash', toolCallId: launch.tool_use_id })
        yield* hookEvents(gate, 'blocked_tool')
        if (ctx.signal?.aborted) return { output: 'Interrupted by the user.', isError: true }
        if (gate.blocked || gate.stop || gate.runs.some(r => r.outcome !== 'ok')) {
          const reason = 'A Bash hook did not permit launching the visual project.'
          audit({ toolCallId, tool: name, kind: 'exec', subject: auditSubject(launch.tool_input, launch.tool_input), by: 'hook', outcome: 'denied', reason })
          yield { type: 'permission.result', requestId: '', toolCallId, decision: 'deny_hook', message: reason }
          return { output: reason, isError: true }
        }
      }
    }
    const subject = t.subject(input, ctx)
    // a closer look before the check can flag a sensitive action (asks every time); reads never are
    if (t.sensitive && subject.kind !== 'read' && !ctx.signal?.aborted) {
      const flagged = await t.sensitive(input, ctx).catch(() => undefined)
      if (flagged) subject.sensitive = flagged
    }
    let verdict = permissions.evaluate(subject)
    const oneShot = stack || !!work?.office || t.source === 'work-web' || t.source === 'work-browser'
    if (oneShot && verdict.decision !== 'deny') verdict = {
      decision: 'ask', safety: true, reason: stack
        ? o.authorVisual?.framework ? 'Confirm one run of the detected project for this check.'
          : 'Confirm one run of the front-end and back-end project code for this check.'
        : t.source === 'work-browser'
        ? 'Confirm local HTML inspection in an isolated browser.'
        : name === 'OfficeGraphic' ? 'Confirm PNG export with Inkscape.'
        : name === 'OfficeSlides' ? 'Confirm PowerPoint export with LibreOffice.'
        : name === 'BrowserOpen' ? 'Confirm this page in the isolated browser.'
        : name === 'BrowserFollow' ? 'Confirm the next linked page in the isolated browser.'
        : name === 'OfficePDF' ? ('file_path' in input ? 'Confirm PDF conversion with LibreOffice.' : 'Confirm PDF export with LibreOffice.')
        : work?.office
        ? 'Confirm the report and destination files for this export.'
        : name === 'WebSearch' ? 'Confirm this search query before sending it to a public search engine.'
          : 'Confirm access to this public URL for this task.',
    }
    const originalReason = verdict.reason
    // A missing result cannot tell us whether the previous process performed the action.
    // Keep denials, existing safety details and outbound previews. A replay needs a human
    // even in Auto or Full access, with an allow rule, a hook or an auto-reviewer.
    if (verdict.decision !== 'deny' && isInterruptedReplay(name, originalInput)) {
      const role = name === TASK_TOOL ? agentRoles.find((r) => r.name === (input as TaskInput).subagent_type) : undefined
      const writer = role && isWriterRole(role, toolsForRole(role, registry.list()))
      if (subject.kind !== 'read' || t.kind !== 'read' || writer || outboundMcp(name)) {
        const reason = verdict.safety ? `${REPLAY_WARNING} ${originalReason}` : REPLAY_WARNING
        verdict = { decision: 'ask', reason, safety: true }
      }
    }
    // hooks can approve what the mode would ask about (never deny rules, plan mode or safety checks), or force a prompt
    if (hookPermission === 'allow' && verdict.decision === 'ask' && !verdict.safety) verdict = { decision: 'allow', reason: 'approved by a PreToolUse hook' }
    if (hookPermission === 'ask' && verdict.decision === 'allow') verdict = { decision: 'ask', reason: 'a PreToolUse hook asks for approval' }
    const review = !oneShot && o.autoReview?.() && autoReviewEligible(verdict, subject) && !ctx.signal?.aborted ? yield* reviewStep({ model: o.model, reviewModel: o.reviewModel, toolCallId, tool: name, subject, input, reason: verdict.reason, messages: store.get(id)?.messages, cwd: o.cwd, preview: () => t.preview?.(input, ctx), signal: ctx.signal }) : undefined // Auto-review (permission/auto-review.ts)
    if (review) o.onAutoReview?.({ allow: !!review.allow }) // ordinary-chat counts
    if (review?.allow) verdict = { decision: 'allow', reason: `auto-review: ${review.reason}` }
    const auditBase = () => ({ toolCallId, tool: name, kind: subject.kind, subject: auditSubject(subject, input), ...(verdict.safety ? { safety: true } : {}) })
    if (verdict.decision === 'deny') {
      audit({ ...auditBase(), outcome: 'denied', by: verdictActor(verdict.reason), reason: verdict.reason })
      yield { type: 'permission.result', requestId: '', toolCallId, decision: 'deny_rule' }
      return { output: `Permission denied: ${verdict.reason}`, isError: true }
    }
    // read-only tools allowed by default are not worth a line; anything else that ran without a prompt is
    if (verdict.decision === 'allow' && (subject.kind !== 'read' || verdict.reason !== 'read-only tool')) audit({ ...auditBase(), outcome: 'allowed', by: verdictActor(verdict.reason), reason: verdict.reason })
    let sentEdit: string | undefined
    if (verdict.decision === 'ask') {
      const stackPreview = stack ? await t.preview?.(input, ctx) : undefined
      if (stack && (!stackPreview || !launches?.length || ctx.signal?.aborted))
        return { output: 'Project launch unavailable. Check the selected files, permissions and inspection limit.', isError: true }
      const requestId = randomUUID()
      const askedAt = Date.now()
      const answer = new Promise<{ decision: ApprovalDecision; message?: string; scope?: RuleScope; edit?: { body: string }; aborted?: boolean }>((resolve) => {
        pending.set(requestId, resolve)
        // Stopping the turn while a prompt is open must not leave the loop hanging.
        const signal = ctx.signal
        if (signal) {
          const onAbort = () => resolve({ decision: 'deny', aborted: true })
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      })
      const preview = stackPreview ?? (review ? review.preview : await t.preview?.(input, ctx))
      // leaving the sandbox is approved one call at a time, unless the engine offers a BashOutsideSandbox rule for
      // this kind of command (never for dangerous commands or sensitive browser actions)
      const escalation = subject.outsideSandbox !== undefined || subject.sensitive !== undefined
      const outsideRule = subject.outsideSandbox !== undefined && !subject.sensitive ? verdict.alwaysRule : undefined
      // a safety check asks every time whatever the rules say, so an "always" rule would do nothing
      const onceOnly = !outsideRule && (escalation || !!verdict.safety)
      const draft = shapeOutboundDraft({ tool: name, command: subject.command, input }, originalReason)
      yield {
        type: 'permission.request',
        requestId,
        toolCallId,
        name,
        input,
        reason: verdict.reason,
        preview,
        ...(escalation
          ? { ...(subject.outsideSandbox !== undefined ? { outsideSandbox: subject.outsideSandbox } : {}), ...(subject.sensitive ? { sensitive: subject.sensitive } : {}), ...(outsideRule ? { suggestedRule: outsideRule } : {}) }
          : onceOnly ? {} : { suggestedRule: permissions.reusableRule(subject) }),
        ...(verdict.safety && !outsideRule ? { safety: true as const } : {}),
        ...(draft ? { draft } : {}), ...(review ? { review: review.reason } : {}),
      }
      const { decision, message: typed, scope: asked, aborted, edit } = await answer
      const message = typed ? redactDisplay(typed).text : typed // a reason is shown (and passed on) masked
      const next = decision === 'approve' && edit ? applyDraftEdit({ name, input, draft }, edit.body) : undefined // only a draft's text field changes
      if (next && t.inputSchema.safeParse(next).success) [input, sentEdit] = [next, edit!.body]
      pending.delete(requestId)
      const waitedMs = Date.now() - askedAt
      if (aborted) {
        audit({ ...auditBase(), outcome: 'interrupted', by: 'user', reason: verdict.reason, asked: true, waitedMs })
        return { output: 'Interrupted by the user before approval.', isError: true }
      }
      const rule = decision === 'approve_always' && !onceOnly ? (outsideRule ?? permissions.reusableRule(subject)) : undefined
      // keep it where the user picked (a settings file), else in this chat
      let scope: RuleScope | undefined
      if (rule && asked && asked !== 'session' && o.saveRule) {
        try {
          await o.saveRule(rule, asked)
          scope = asked
        } catch {
          scope = undefined
        }
      }
      audit({
        ...auditBase(),
        outcome: decision === 'deny' ? 'denied' : 'allowed',
        by: 'user',
        reason: verdict.reason,
        asked: true,
        // "always" on a one-call-only prompt (safety check, leaving the sandbox) approved once, so say so
        answer: decision === 'deny' ? 'deny' : decision === 'approve_always' && !onceOnly ? 'always' : 'once',
        ...(rule ? { rule } : {}),
        ...(message?.trim() ? { message: message.trim() } : {}),
        waitedMs,
      })
      yield { type: 'permission.result', requestId, toolCallId, decision, ...(message ? { message } : {}), ...(rule ? { rule } : {}), ...(rule && scope ? { scope } : {}), ...(sentEdit !== undefined ? { edited: true as const } : {}) }
      if (decision === 'deny') return { output: message?.trim() ? `The user denied this tool call and said: "${message.trim()}"` : 'The user denied this tool call. Do not retry it unchanged.', isError: true }
      if (rule && !scope) {
        permissions.addAllowRule(rule)
        sessionRules.add(rule)
      } else if (rule && !permissions.rules().allow!.includes(rule)) permissions.addAllowRule(rule)
    }
    if ((oneShot || work) && (ctx.signal?.aborted || work?.active?.() === false || permissions.evaluate(subject).decision === 'deny'))
      return { output: 'The task stopped or its permissions changed.', isError: true }
    if (name === SPLIT_TOOL && agentRoles.length) return yield* subagents().split(toolCallId, input as SplitInput)
    if (name === TASK_TOOL && agentRoles.length) return yield* subagents().runTask(toolCallId, input as TaskInput, undefined, ctx.signal, work?.tools)
    // checkpoint: snapshot files before the agent edits them, note side effects a rewind can't undo
    const edits = t.kind === 'edit' && subject.paths?.length ? subject.paths : undefined
    const cpIndex = checkpointIndex()
    const track = cpIndex >= 0
    if (track && edits) {
      try {
        recorder.beforeEdit(cpIndex, edits, toolCallId, name)
      } catch {}
    }
    if (track && t.kind === 'exec') {
      try {
        recorder.action(cpIndex, { tool: name, summary: subject.command ?? JSON.stringify(input).slice(0, 200) })
      } catch {}
    }
    // multi-file edit tools announce the extra files they touch, so checkpoints cover them too
    const extra: string[] = []
    const callCtx: ToolContext = edits && track
      ? { ...ctx, editing: (paths) => {
          const fresh = paths.filter((p) => !edits.includes(p) && !extra.includes(p))
          if (!fresh.length) return
          try {
            recorder.beforeEdit(cpIndex, fresh, toolCallId, name)
          } catch {}
          extra.push(...fresh)
        } }
      : ctx
    try {
      const r = t.progress ? yield* executeWithProgress(t, input, toolCallId, name, callCtx) : await guardedExecute(t, input, callCtx, o.toolWatchdog)
      if (redactOutput && typeof r.output === 'string') r.output = redactSecrets(r.output, { patterns: false })
      const images = r.images?.length ? r.images : undefined
      if (r.isError) return { output: r.output, isError: true, ...(images ? { images } : {}) }
      let output = r.output
      if (hooks.has('PostToolUse')) {
        for (const launch of launches ?? []) {
          const done = await hooks.run('PostToolUse', { ...launch, tool_response: { output: 'Visual project stopped.' } },
            { ...hookOpts, subject: 'Bash', toolCallId: launch.tool_use_id })
          yield* hookEvents(done, 'feedback')
          if (done.blocked || done.stop || done.runs.some(r => r.outcome !== 'ok')) {
            o.authorVisual?.invalidate()
            return { output: 'The project ran, but its Bash hook did not accept the result.', isError: true }
          }
        }
        // after a successful call: formatters, linters, checks. A block can't undo the call; its reason goes to the model.
        const d = await hooks.run('PostToolUse', { tool_name: name, tool_input: input, tool_use_id: toolCallId, tool_response: { output: r.output } }, hookOpts)
        yield* hookEvents(d, 'feedback')
        if (d.blocked) output += `\n\n[PostToolUse hook feedback]\n${d.reason}`
        if (d.context) output += `\n\n[PostToolUse hook context]\n${d.context}`
        if (edits) refreshWrittenFiles(ctx, [...edits, ...extra])
      }
      // errors the edit introduced, after any formatter hook has run (a failure here never fails the edit)
      // in a step with several edits, only the last one checks (all the step's files at once)
      if (o.autoDiagnostics && edits && typeof output === 'string') {
        const mine = [...edits, ...extra]
        if (diagStep && !diagStep.flush) {
          diagStep.batch.files.push(...mine)
          diagStep.batch.edits++
        } else {
          try {
            const earlier = diagStep?.batch.edits ?? 0
            const diag = await diagnosticsAfterEdit(callCtx, [...(diagStep?.batch.files ?? []), ...mine], { level: o.autoDiagnosticsLevel ?? 'errors', earlier })
            if (diag) output += `\n\n${diag}`
          } catch {}
          if (diagStep) diagStep.batch.files = []
        }
      }
      return { output: sentEdit !== undefined ? `${draftEditedNote(redactDisplay(sentEdit).text)}\n\n${output}` : output, isError: false, ...(images ? { images } : {}) }
    } catch (e: any) {
      return { output: `Tool ${name} failed: ${e?.message ?? e}`, isError: true }
    } finally {
      if (track && edits) {
        try {
          recorder.afterEdit(cpIndex, [...edits, ...extra], toolCallId)
        } catch {}
      }
      // watch: re-read what changed in the background so the next code tool call is a stat pass
      try {
        if (edits) noteCodeChanges([...edits, ...extra], 'edit')
        else if (t.kind === 'exec') noteCodeChanges([ctx.cwd], 'command')
      } catch {}
    }
  }

  /**
   * run a tool that streams output (`progress: true`) and turn what it reports through `ctx.progress` into
   * `tool.progress` events while it runs. Chunks are coalesced (at most one event per 100 ms).
   */
  async function* executeWithProgress(t: AgentTool, input: unknown, toolCallId: string, name: string, baseCtx: ToolContext = ctx): AsyncGenerator<AgentEvent, Awaited<ReturnType<AgentTool['execute']>>> {
    const pending: string[] = []
    let started: number | undefined
    let wake: (() => void) | undefined
    let settled = false
    const callCtx: ToolContext = {
      ...baseCtx,
      progress: (chunk) => {
        started ??= Date.now()
        pending.push(chunk)
        wake?.()
      },
    }
    const run = guardedExecute(t, input, callCtx, o.toolWatchdog)
    const finished = run.then(
      () => {},
      () => {},
    ).then(() => {
      settled = true
      wake?.()
    })
    for (;;) {
      if (pending.length) {
        const text = pending.splice(0).join('')
        yield { type: 'tool.progress', toolCallId, name, text, elapsedMs: Date.now() - (started ?? Date.now()) }
        if (!settled) await Promise.race([finished, new Promise((r) => setTimeout(r, 100))])
        continue
      }
      if (settled) break
      await new Promise<void>((r) => (wake = r))
      wake = undefined
    }
    return run
  }

  /** save the plan document and remember it in the session meta */
  function writePlan(title: string, markdown: string, source: PlanRecord['source'], index: number): { record: PlanRecord; document: string } | { error: string } {
    try {
      const r = savePlan({ cwd: o.cwd, sessionId: id, title, markdown, source, previous: store.get(id)!.meta.plan, index })
      store.updateMeta(id, { plan: r.record })
      onPlanSaved()
      return r
    } catch (e: any) {
      return { error: e?.message ?? String(e) }
    }
  }

  async function* runPlanned(
    g: { toolCallId: string; toolName: string; input: unknown },
    node: PlanNode,
    run: PlanRun,
  ): AsyncGenerator<AgentEvent, { output: string; isError: boolean; images?: ToolImage[] }> {
    const inp = (g.input ?? {}) as Record<string, unknown>
    const meta = { role: typeof inp.subagent_type === 'string' ? inp.subagent_type : undefined, description: typeof inp.description === 'string' ? inp.description : undefined }
    // A call may exit before a child exists or the consumer may close the generator.
    // Scope ownership belongs to its tool call key, even when no plan id was supplied.
    let outcome: Parameters<PlanRun['settle']>[1] = { status: 'interrupted', report: '', ...meta }
    try {
      const waitingOn = run.pending(node.key)
      if (waitingOn.length) yield { type: 'subagent.waiting', toolCallId: g.toolCallId, ...(node.id ? { taskId: node.id } : {}), waitingOn }
      const a = await run.admit(node.key, ctx.signal)
      if (a.aborted) {
        return { output: 'Interrupted by the user before the task started.', isError: true }
      }
      const bad = a.deps.filter((d) => d.status !== 'done')
      if (bad.length) {
        const why = bad.map((d) => `"${d.id}" ${d.status === 'failed' ? 'failed' : d.status === 'skipped' ? 'was skipped' : 'was interrupted'}`).join(', ')
        const output = `${SKIPPED_PREFIX} ${why}, so this task did not run. Fix or re-run ${bad.length === 1 ? 'it' : 'them'} first.`
        outcome = { status: 'skipped', report: output, ...meta }
        return { output, isError: true }
      }
      const acceptance = Array.isArray(inp.acceptance) ? inp.acceptance.filter((x): x is string => typeof x === 'string') : []
      const input = typeof inp.prompt === 'string' ? { ...inp, prompt: planBrief(inp.prompt, a.deps, acceptance, node.writeScope) } : inp
      // The stored Task call predates the insertion of dependency reports in its prompt.
      const r = yield* runTool(g.toolCallId, g.toolName, input, undefined, g.input)
      outcome = { status: ctx.signal?.aborted ? 'interrupted' : r.isError ? 'failed' : 'done', report: r.output, ...meta }
      return r
    } catch (err) {
      if (!ctx.signal?.aborted) outcome = { status: 'failed', report: String(err), ...meta }
      throw err
    } finally {
      run.settle(node.id, outcome, node.key)
    }
  }

  async function* askUser(toolCallId: string, input: AskUserInput): AsyncGenerator<AgentEvent, { output: string; isError: boolean; images?: ToolImage[] }> {
    const requestId = randomUUID()
    const answer = new Promise<{ reply: QuestionReply; aborted?: boolean }>((resolve) => {
      questions.set(requestId, { toolCallId, questions: input.questions, resolve })
      const signal = ctx.signal
      if (signal) {
        const onAbort = () => resolve({ reply: { skipped: true }, aborted: true })
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
    })
    yield { type: 'question.request', requestId, toolCallId, questions: input.questions }
    const { reply, aborted } = await answer
    questions.delete(requestId)
    yield { type: 'question.result', requestId, toolCallId, reply, ...(aborted ? { aborted } : {}) }
    if (aborted) return { output: 'Interrupted by the user before answering.', isError: true }
    return { output: formatReply(input.questions, reply), isError: false }
  }
  return { runTool, askUser, writePlan, runPlanned }
}
