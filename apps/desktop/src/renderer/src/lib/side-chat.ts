/**
 * BL-114 side chat (旁聊): a per-session thread of side questions about the current chat. It lives only in
 * memory (never saved, never added to the chat) and is sent to the server as history with each question.
 * Pure helpers so the thread logic is testable without React.
 */
export type SideStatus = 'streaming' | 'done' | 'stopped' | 'error'
export interface SideMsg {
  id: string
  role: 'user' | 'assistant'
  text: string
  status?: SideStatus
  error?: string
  tokens?: number
  costUSD?: number
}
export interface SideTurn {
  role: 'user' | 'assistant'
  text: string
}

export const SIDE_MAX_QUESTION = 8000
export const SIDE_MAX_HISTORY = 20

/** what the server gets as history: finished question/answer pairs only (failed or empty answers drop their question) */
export function sideHistory(msgs: SideMsg[]): SideTurn[] {
  const out: SideTurn[] = []
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]
    if (m.role !== 'user') continue
    const a = msgs[i + 1]
    if (!a || a.role !== 'assistant' || a.status === 'error' || a.status === 'streaming' || !a.text.trim()) continue
    out.push({ role: 'user', text: m.text }, { role: 'assistant', text: a.text })
  }
  return out.slice(-SIDE_MAX_HISTORY)
}

export type SideAskCheck = 'ok' | 'empty' | 'too_long' | 'busy'
export function sideCanAsk(msgs: SideMsg[], question: string): SideAskCheck {
  const q = question.trim()
  if (!q) return 'empty'
  if (q.length > SIDE_MAX_QUESTION) return 'too_long'
  if (msgs.some((m) => m.status === 'streaming')) return 'busy'
  return 'ok'
}

/** add the question and an empty streaming answer; returns the new thread and the answer id */
export function sideStart(msgs: SideMsg[], question: string, id: string): SideMsg[] {
  return [...msgs, { id: `${id}-q`, role: 'user', text: question.trim() }, { id, role: 'assistant', text: '', status: 'streaming' }]
}

const patch = (msgs: SideMsg[], id: string, f: (m: SideMsg) => SideMsg) => msgs.map((m) => (m.id === id ? f(m) : m))

export const sideDelta = (msgs: SideMsg[], id: string, text: string) => patch(msgs, id, (m) => ({ ...m, text: m.text + text }))

export function sideDone(msgs: SideMsg[], id: string, r: { text?: string; aborted?: boolean; inputTokens?: number; outputTokens?: number; costUSD?: number }) {
  return patch(msgs, id, (m) => ({
    ...m,
    text: r.text ?? m.text,
    status: r.aborted ? 'stopped' : 'done',
    tokens: r.inputTokens != null || r.outputTokens != null ? (r.inputTokens ?? 0) + (r.outputTokens ?? 0) : undefined,
    costUSD: r.costUSD,
  }))
}

export const sideFail = (msgs: SideMsg[], id: string, error: string) => patch(msgs, id, (m) => ({ ...m, status: 'error', error }))

/** the question that produced an answer (for "Ask the agent") */
export function sideQuestionFor(msgs: SideMsg[], answerId: string): string {
  const i = msgs.findIndex((m) => m.id === answerId)
  return i > 0 && msgs[i - 1].role === 'user' ? msgs[i - 1].text : ''
}

/** the text put in the main composer when an answer is carried over: the answer as a quote, ready to edit */
export function sideToComposer(answer: string, draft = ''): string {
  const quote = answer
    .trim()
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n')
  const lead = draft.trim() ? `${draft.trimEnd()}\n\n` : ''
  return `${lead}${quote}\n\n`
}

/** the thread survives as long as the app runs; it resets only on Clear */
export function sideCount(msgs: SideMsg[] | undefined): number {
  return (msgs ?? []).filter((m) => m.role === 'user').length
}
