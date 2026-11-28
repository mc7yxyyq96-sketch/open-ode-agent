import { dropChatRewindRefs } from './rewind-git-refs'
import type { SessionStore } from './store'

/**
 * Deleting a chat takes every sub-agent transcript under it along, sub-agents of sub-agents too.
 *
 * A sub-agent's transcript is a saved session whose `parentId` is the chat (or the sub-agent) that started it. It is
 * never listed, searched or opened on its own, only through its chat, so once the chat is gone nothing can show it
 * or delete it any more: it would stay in the sessions database for good, with whatever it read or wrote.
 * The chat's rewind restore points kept as git refs (`refs/agent/rewind/<chat>/`, INV-2g) go too: its points are gone.
 */

/** the chat's sub-agent transcripts at every depth (nearest first); the chat itself is not in it */
export function subAgentTranscripts(store: Pick<SessionStore, 'list'>, id: string): string[] {
  const kids = new Map<string, string[]>()
  for (const m of store.list()) if (m.parentId) kids.set(m.parentId, [...(kids.get(m.parentId) ?? []), m.id])
  const out: string[] = []
  const seen = new Set([id])
  for (let i = -1; i < out.length; i++)
    for (const k of kids.get(i < 0 ? id : out[i]!) ?? []) if (!seen.has(k)) seen.add(k), out.push(k)
  return out
}

/** Delete a chat and all its sub-agent transcripts; the ids deleted (the chat first), empty when there was no such chat. */
export function deleteChatTree(store: Pick<SessionStore, 'list' | 'delete'>, id: string): string[] {
  const below = subAgentTranscripts(store, id) // read before the chat goes
  const meta = store.list().find((m) => m.id === id) // meta only (no message reads)
  if (!store.delete(id)) return []
  if (meta) dropChatRewindRefs([meta.cwd, meta.worktree?.root], id)
  return [id, ...below.filter((k) => store.delete(k))]
}
