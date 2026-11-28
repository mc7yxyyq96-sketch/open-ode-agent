import type { AgentClient, ChatItem } from '@ode/client'

/**
 * Find the non-steered user message (`index !== undefined`) whose turn produced assistant reply `replyId`.
 */
export function precedingUserTurn(items: readonly ChatItem[], replyId: string): { index: number; text: string } | undefined {
  const pos = items.findIndex((it) => it.id === replyId)
  if (pos < 0) return undefined
  for (let i = pos - 1; i >= 0; i--) {
    const it = items[i]!
    if (it.kind === 'user' && it.index !== undefined && !it.steered && it.text.trim()) {
      return { index: it.index, text: it.text }
    }
  }
  return undefined
}

export interface RewindResendDeps {
  client?: AgentClient
  sessionId?: string
  busy: boolean
  reloadChat(): Promise<unknown> | void
  send(text: string): Promise<unknown>
  onError(msg: string): void
}

/**
 * Rewind conversation history (leaving code untouched) back to `index` and immediately send `nextText`
 * — powers both 1-click Assistant `Regenerate` and inline User `Edit & resend`.
 */
export async function rewindAndResend(index: number, nextText: string, d: RewindResendDeps): Promise<boolean> {
  const trimmed = nextText.trim()
  if (!d.client || !d.sessionId || d.busy || !trimmed) return false
  try {
    const r = await d.client.rewind(d.sessionId, { index, code: false, conversation: true })
    await d.reloadChat()
    await d.send(trimmed || r.prompt)
    return true
  } catch (e: unknown) {
    d.onError(e instanceof Error ? e.message : String(e))
    return false
  }
}
