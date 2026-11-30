// `ode run` and the evaluation chats of ode optimize / harness evolution: one task, no one at the keyboard. Approvals are
// refused and questions skipped with a note to the model, so a headless run never changes anything that needs a yes.
import type { WireEvent } from './protocol-chat'

export const HEADLESS_DENY = 'This is a headless `ode run`: nobody can approve. Do not retry; say what you would do instead.'

export type HeadlessAction =
  | { kind: 'text'; text: string }
  | { kind: 'deny'; requestId: string; name: string }
  | { kind: 'skip'; requestId: string }
  | { kind: 'error'; message: string }
  | { kind: 'done'; reason: string }

/** what to do for one event of the run's own session (sub-agent events are left to the parent) */
export function headlessAction(e: WireEvent): HeadlessAction | null {
  const ev = e as { type: string; agent?: unknown; [k: string]: unknown }
  if (ev.agent) return null
  if (ev.type === 'message.delta' && typeof ev.text === 'string') return { kind: 'text', text: ev.text }
  if (ev.type === 'permission.request') return { kind: 'deny', requestId: String(ev.requestId), name: String(ev.name) }
  if (ev.type === 'question.request') return { kind: 'skip', requestId: String(ev.requestId) }
  if (ev.type === 'error') return { kind: 'error', message: String(ev.message ?? 'error') }
  if (ev.type === 'done') return { kind: 'done', reason: String(ev.reason) }
  return null
}

export const exitCodeFor = (reason: string): number => (reason === 'stop' ? 0 : reason === 'aborted' ? 130 : 1)
