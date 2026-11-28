// INV-7g: the bell's 待处理 group (GET /api/waiting: approvals and questions, one row per request, masked by the
// server). Pure helpers; ui/app-waiting.ts loads the list when the activity stream moves.
import type { WaitingItem, WaitingResponse } from '@ode/server'
import { t as tr } from '../i18n'
import type { InboxItem } from './notify'


const base = (p: string) => p.split(/[\\/]/).pop() || p
const FILE_VERB: Record<string, string> = { Write: 'Write {file}', Edit: 'Edit {file}', MultiEdit: 'Edit {file}', NotebookEdit: 'Edit {file}', Read: 'Read {file}' }

/** one line for a 待处理 row, from the (masked) item; `seen` = the bell's own line for it when nothing better */
export function waitingLine(it: WaitingItem, seen?: string): string {
  if (it.kind === 'question') {
    const q = it.questions
    return q.length > 1 ? tr('{q} (+{n} more)', { q: q[0]!.question, n: q.length - 1 }) : (q[0]?.question ?? tr('Waiting for your answer'))
  }
  const i = (it.input ?? {}) as Record<string, unknown>
  if (typeof i.command === 'string') return tr('Run: {command}', { command: i.command.replace(/\s+/g, ' ').trim().slice(0, 140) })
  const f = i.file_path ?? i.path ?? i.notebook_path
  if (typeof f === 'string') return FILE_VERB[it.name] ? tr(FILE_VERB[it.name]!, { file: base(f) }) : `${it.name} ${base(f)}` // INV-7h: in the app's language
  if (it.draft) return tr('Send a message')
  return seen ? askLine(seen) : it.name
}

/** the server's English line of a waiting request (waiting-text.ts) in the app's language: “Run: …” (INV-7g), and
 * INV-7h the other asks — a question, a file to write / edit, a page to open, a tool */
export function askLine(text: string): string {
  let m = /^Run: ([\s\S]*)$/.exec(text)
  if (m) return tr('Run: {command}', { command: m[1]! })
  if (text === 'The agent has a question') return tr(text)
  if ((m = /^([\s\S]+) \(\+(\d+) more\)$/.exec(text))) return tr('{q} (+{n} more)', { q: m[1]!, n: Number(m[2]) })
  if ((m = /^(Write|Edit|MultiEdit|NotebookEdit|Read) (\S[\s\S]*)$/.exec(text))) return tr(FILE_VERB[m[1]!]!, { file: base(m[2]!) })
  if ((m = /^(?:WebFetch|Browser\w*|Open) (https?:\/\/\S+)$/.exec(text))) return tr('Open {url}', { url: m[1]! })
  if ((m = /^Use (.+)$/.exec(text))) return tr('Use {tool}', { tool: m[1]! })
  return text
}

/** the 待处理 list without what the activity stream already said was answered (it goes at once, before the list reloads) */
export function openNow(w: WaitingResponse, items: InboxItem[]): WaitingItem[] {
  const done = new Set(items.filter((i) => i.requestId && i.resolved).map((i) => i.requestId))
  return w.items.filter((x) => !done.has(x.requestId))
}

/** the bell / dock number: unread finishes + what waits on you — the 待处理 list when loaded (one per request) */
export function bellCount(items: InboxItem[], fallback: number, w: WaitingResponse | undefined, viewing?: string): number {
  const unread = items.filter((i) => !i.requestId && !i.read).length
  return unread + (w ? openNow(w, items).filter((x) => x.sessionId !== viewing).length : fallback)
}
