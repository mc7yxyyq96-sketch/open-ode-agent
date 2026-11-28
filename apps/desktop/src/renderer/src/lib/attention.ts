import type { ToolItem } from './group'
import { t as tr, tn } from '../i18n'
import { maskCommand } from './mask' // INV-7h: no key in a system notification

/** "● title" while the agent waits on the user. */
export const attentionTitle = (base: string, waiting: boolean) => (waiting ? `● ${base}` : base)

/** Notification text for a tool that waits on the user (question or approval). */
export function attentionText(t: ToolItem): { title: string; body: string } {
  const q = t.question?.questions
  if (q?.length) return { title: q.length > 1 ? tn(q.length, 'The agent has a question', '{n} questions from the agent') : tr('The agent has a question'), body: q[0]!.question }
  const what = t.name === 'Bash' ? tr('Run: {command}', { command: maskCommand(String(t.input?.command ?? '')).slice(0, 120) }) : `${t.name} ${String(t.input?.file_path ?? '')}`.trim()
  return { title: tr('Approval needed'), body: what }
}

/** System notification, only when the window is in the background (no spam while you're looking). */
export function notifyAttention(t: ToolItem, project?: string) {
  if (typeof document === 'undefined' || document.hasFocus() || typeof Notification === 'undefined') return
  if (Notification.permission === 'denied') return
  const { title, body } = attentionText(t)
  try {
    const n = new Notification(project ? `${title} · ${project}` : title, { body, silent: false })
    n.onclick = () => window.focus()
  } catch {
    /* notifications unavailable */
  }
}
