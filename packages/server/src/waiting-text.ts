// BL-357: the one-line "wants to …" text for a waiting approval (bell and notifications).
// Split out of app.ts (size cap). INV-7g: masked (core redactDisplay) before it reaches the bell or a notification;
// the activity line for an answer says how it was answered.
import { redactDisplay, redactKeyFormats, redactSecrets } from '@ode/core'
import type { ResumedHow } from './protocol-git'

/** one line for a notification: what the waiting tool wants to do (keys masked) */
export function waitingText(name: string, input: unknown): string {
  return redactDisplay(rawWaitingText(name, input), { kind: name === 'Bash' || name === 'PowerShell' || name === 'BashOutsideSandbox' ? 'command' : 'text' }).text
}

/** INV-7g: a question's line for the bell / a notification (the first question, masked) */
export function questionWaitingText(q: Array<{ question: string }>): string {
  const text = (q.length > 1 ? `${q[0]!.question} (+${q.length - 1} more)` : (q[0]?.question ?? 'The agent has a question')).slice(0, 200)
  return redactDisplay(text).text
}

/** INV-7i: the bell / notification line of a finished turn — the reply's start with registered keys and key formats
 * masked *before* markdown is stripped (`ghp_…` without its `_` would no longer look like a key); no guessing */
export const doneSummary = (answer: string): string =>
  redactKeyFormats(redactSecrets(answer, { patterns: false }))
    .replace(/[#*`>_]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)

type Answered = { type: string; decision?: string; rule?: string; edited?: true; reply?: unknown; aborted?: boolean }
/** INV-7g: what a `resumed` activity line says about the answer: how (allow once / always / deny / edited / answered / skipped) */
export function resumedNote(e: Answered): { how?: ResumedHow } {
  if (e.type === 'question.result') {
    const skipped = !!e.aborted || !!(e.reply && typeof e.reply === 'object' && (e.reply as { skipped?: unknown }).skipped)
    return { how: skipped ? 'skipped' : 'answered' }
  }
  const d = e.decision ?? ''
  if (d.startsWith('deny')) return { how: 'deny' }
  if (e.edited) return { how: 'edited' }
  if (d === 'approve_always' && e.rule) return { how: 'always' }
  return d ? { how: 'allow' } : {}
}

function rawWaitingText(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>
  const clip = (x: string, n = 140) => (x.length > n ? `${x.slice(0, n - 1)}…` : x)
  if (name === 'Bash' && typeof i.command === 'string') return clip(`Run: ${i.command.replace(/\s+/g, ' ').trim()}`)
  const file = i.file_path ?? i.path ?? i.notebook_path
  if (typeof file === 'string') return clip(`${name} ${file}`)
  if (typeof i.url === 'string') return clip(`${name} ${i.url}`)
  return name.startsWith('mcp__') ? clip(`Use ${name.split('__').slice(1).join(' · ')}`) : `Use ${name}`
}
