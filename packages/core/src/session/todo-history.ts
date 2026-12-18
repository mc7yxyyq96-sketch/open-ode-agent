import type { TodoItem } from '../tools/todo'

/** Imported transcripts can contain malformed inputs. Validate before rendering any titles. */
export function todoSnapshot(input: unknown): TodoItem[] | undefined {
  const rows = (input as { todos?: unknown } | null)?.todos
  if (!Array.isArray(rows) || !rows.every((x) => x && typeof x.content === 'string' &&
    (x.status === 'pending' || x.status === 'in_progress' || x.status === 'completed'))) return undefined
  return rows.map(({ content, status }) => ({ content, status }))
}

/** Match only in the current assistant/tool group, since providers can reuse IDs.
 * A refused or interrupted call must leave the previous list intact. */
export function confirmedTodos(messages: readonly { role: string; content: unknown }[]): TodoItem[] | undefined {
  const pending = new Map<string, unknown>()
  let committed: TodoItem[] | undefined
  for (const m of messages) {
    if (m.role !== 'tool') pending.clear()
    if (!Array.isArray(m.content)) continue
    for (const p of m.content) {
      if (typeof p?.toolCallId !== 'string' || !p.toolCallId) continue
      if (m.role === 'assistant' && p.type === 'tool-call') {
        if (p.toolName === 'TodoWrite') pending.set(p.toolCallId, p.input)
        else pending.delete(p.toolCallId)
      }
      if (m.role !== 'tool' || p.type !== 'tool-result' || !pending.has(p.toolCallId)) continue
      const input = pending.get(p.toolCallId)
      pending.delete(p.toolCallId)
      if (p.toolName !== 'TodoWrite') continue
      const text = typeof p.output === 'string' ? p.output : p.output?.type === 'text' ? p.output.value : undefined
      if (typeof text === 'string' && text.trim() && !/^Error:/i.test(text.trimStart())) committed = todoSnapshot(input) ?? committed
    }
  }
  return committed
}
