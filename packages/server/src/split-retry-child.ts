import {
  DEFAULT_SUBAGENT_STEPS, SUBAGENT_PREAMBLE, isProviderId, toolsForRole,
  type IsolatedTask, type Session, type SessionMeta, type SessionOptions, type SessionStore,
} from '@ode/core'
import type { LiveSession } from './live-session'
import type { CreateSessionBody, WireEvent } from './protocol'

export interface RetryChildDeps {
  store: SessionStore
  inject?: IsolatedTask
  getUiLocale?(): string | undefined
  spendRefusal?(c: { json(b: unknown, status: 402): Response }, parent: LiveSession): Response | undefined
  ensureSession(parent: LiveSession): Promise<Session>
  openSession(b: CreateSessionBody, meta: Partial<SessionMeta>, prepare: (l: LiveSession) => void): Promise<{ l: LiveSession } | { error: Record<string, unknown>; status: number }>
  runTurn(l: LiveSession, text: string): Promise<string | undefined>
}

/** Execute as a role-scoped session. Its normal event stream and approval routes work
 * even after the parent chat is closed. Stay within the parent's tool and policy scope. */
export const retryScopes = new WeakMap<LiveSession, { cwd: string; options: Partial<SessionOptions> }>()

export function retryChild(d: RetryChildDeps, parent: LiveSession, taskId: string, originalPrompt: string, controller: AbortController,
  progress: (childSessionId: string, waiting: boolean) => void): IsolatedTask {
  if (d.inject) return d.inject
  return async function* run(_callId, task, wt) {
    const interrupted = { output: 'Retry stopped.', isError: true, interrupted: true }
    // runSplit appends checkout and test instructions. Keep these in the system prompt
    // so the user message in the openable transcript is precisely the saved brief.
    if (!task.prompt.startsWith(originalPrompt)) return { output: 'The original Split brief changed.', isError: true }
    const instructions = task.prompt.slice(originalPrompt.length)
    const session = await d.ensureSession(parent)
    if (controller.signal.aborted) return interrupted
    parent.rulesFollower?.check()
    const role = session.agents.find(r => r.name === task.subagent_type)
    if (!role || !session.tools.get('Split') || session.permissions.mode === 'plan')
      return { output: 'This session no longer allows this Split task.', isError: true }
    const tools = toolsForRole(role, session.tools.list())
    if (!tools.length) return { output: 'The original role no longer has any tools.', isError: true }
    const original = d.store.list().find(s => s.parentId === parent.id && s.parentToolCallId === taskId && s.agentRole === role.name)
    const model = original?.model ?? (parent.provider + '/' + parent.model)
    const provider = model.slice(0, model.indexOf('/'))
    if (!isProviderId(provider)) return { output: 'The original provider is no longer available.', isError: true }
    const r = await d.openSession({
      cwd: wt.path, provider, model: model.slice(provider.length + 1), mode: 'default',
      plugins: parent.plugins, memory: false, experience: false,
    }, { title: task.description, keepOutOfPastChats: new Date().toISOString() }, child => {
      retryScopes.set(child, { cwd: parent.cwd, options: {
        toolAllow: name => tools.some(t => t.name === name), skillTool: false, agents: false, askUser: false,
        rules: session.permissions.rules(), outboundGate: session.permissions.outbound,
        agentPreamble: `${SUBAGENT_PREAMBLE} (role: ${role.name}). ${role.prompt}\nStay within the brief and provide a self-contained final report.${instructions}`,
        maxSteps: role.maxSteps ?? DEFAULT_SUBAGENT_STEPS,
        worktree: { branch: wt.branch, root: wt.root, base: wt.base },
      } })
    })
    if ('error' in r) return { output: String(r.error.error ?? 'Could not start retry'), isError: true }
    return await runScopedChild(d, r.l, originalPrompt, controller, progress)
  }
}

/** Keep approvals visible in the same child transcript used for a retry.
 * A denied repair ends immediately so a different edit cannot supersede it. */
export async function runScopedChild(d: RetryChildDeps, child: LiveSession, prompt: string, controller: AbortController,
  progress: (childSessionId: string, waiting: boolean) => void, repair = false) {
  const waiting = new Set<string>()
  let budget = false, denied = false, edited = false
  const watch = (event: WireEvent) => {
    if (event.type === 'tool.result' && !event.isError && (event.name === 'Write' || event.name === 'Edit')) edited = true
    if (event.type === 'permission.request' || event.type === 'question.request') waiting.add(event.requestId)
    else if (event.type === 'permission.result' || event.type === 'question.result') {
      waiting.delete(event.requestId)
      if (repair && event.type === 'permission.result' && event.decision.startsWith('deny')) {
        denied = true
        child.controller?.abort()
      }
    } else if (event.type === 'turn.budget') budget = event.action === 'paused'
    else return
    progress(child.id, budget || !!waiting.size)
  }
  const stop = () => child.controller?.abort()
  controller.signal.addEventListener('abort', stop, { once: true })
  child.listeners.add(watch)
  try {
    progress(child.id, false)
    if (controller.signal.aborted) return { output: 'Retry stopped.', isError: true, interrupted: true }
    const refused = d.spendRefusal?.({ json: (_b, status) => new Response(null, { status }) }, child)
    if (refused) return { output: 'Spending limit reached.', isError: true }
    const reason = await d.runTurn(child, prompt)
    if (denied) return { output: 'Repair permission denied.', isError: true }
    if (reason === 'aborted') controller.abort()
    if (controller.signal.aborted) return { output: 'Retry stopped.', isError: true, interrupted: true }
    const answer = child.lastAnswer.trim()
    return { output: answer || child.lastError || 'Retry ended without a report.', isError: reason !== 'stop' || !answer, edited }
  } finally {
    controller.signal.removeEventListener('abort', stop)
    child.listeners.delete(watch)
    // No job may outlive the checkout which is about to be snapshotted.
    await child.dispose()
  }
}
