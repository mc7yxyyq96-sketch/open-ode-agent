/**
 * Unsent composer text, kept per chat. Before this the composer had one draft for the whole window: half a message
 * typed in one chat followed you into the next chat you opened (Enter sent it there), and quitting / reloading the
 * app threw it away. Now each chat keeps its own text, in localStorage, until it is sent or cleared.
 * Pure helpers; the React side is ui/use-chat-draft.ts.
 */

export const CHAT_DRAFTS_KEY = 'agent.chatDrafts'
/** the key for the composer when no chat is open */
export const NO_CHAT = ''
/** most chats kept (the newest) */
export const MAX_CHAT_DRAFTS = 60
/** longest text kept per chat (characters); longer text is kept cut, never dropped */
export const MAX_DRAFT_CHARS = 200_000
/** a draft not touched for this long is forgotten */
export const DRAFT_TTL_MS = 30 * 24 * 3600_000

export interface ChatDraft {
  text: string
  /** last change, ms */
  at: number
}
export type ChatDrafts = Record<string, ChatDraft>

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** what localStorage holds; a damaged value or one from another version reads as nothing (never throws) */
export function parseChatDrafts(raw: string | null | undefined, now = Date.now()): ChatDrafts {
  if (!raw) return {}
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: ChatDrafts = {}
  for (const [id, d] of Object.entries(v as Record<string, any>)) {
    if (!d || typeof d.text !== 'string' || !d.text.trim()) continue
    const at = typeof d.at === 'number' && Number.isFinite(d.at) ? d.at : 0
    if (now - at > DRAFT_TTL_MS) continue
    out[id] = { text: d.text.slice(0, MAX_DRAFT_CHARS), at }
  }
  return trim(out)
}

/** keep the newest MAX_CHAT_DRAFTS */
function trim(m: ChatDrafts): ChatDrafts {
  const ids = Object.keys(m)
  if (ids.length <= MAX_CHAT_DRAFTS) return m
  const keep = ids.sort((a, b) => m[b]!.at - m[a]!.at).slice(0, MAX_CHAT_DRAFTS)
  return Object.fromEntries(keep.map((id) => [id, m[id]!]))
}

export function draftOf(m: ChatDrafts, id: string | undefined): string {
  return m[id ?? NO_CHAT]?.text ?? ''
}

/** the map with `id`'s text set (empty / blank text removes it); the same object when nothing changed */
export function putChatDraft(m: ChatDrafts, id: string | undefined, text: string, now = Date.now()): ChatDrafts {
  const key = id ?? NO_CHAT
  const cur = m[key]
  if (!text.trim()) {
    if (!cur) return m
    const { [key]: _gone, ...rest } = m
    return rest
  }
  // the composer's own value is kept as typed (spaces and all); only what is stored is cut
  if (cur && cur.text === text) return m
  return trim({ ...m, [key]: { text, at: now } })
}

/**
 * write the drafts (texts cut to MAX_DRAFT_CHARS). When storage is full the oldest other chats' drafts are left out
 * until it fits; false only when not even the newest one could be written (the stored value is then unchanged).
 */
export function saveChatDrafts(store: Store, m: ChatDrafts): boolean {
  const ids = Object.keys(m).sort((a, b) => m[b]!.at - m[a]!.at)
  if (!ids.length) {
    try {
      store.removeItem(CHAT_DRAFTS_KEY)
      return true
    } catch {
      return false
    }
  }
  for (let n = ids.length; n > 0; n--) {
    try {
      store.setItem(CHAT_DRAFTS_KEY, JSON.stringify(Object.fromEntries(ids.slice(0, n).map((id) => [id, { text: m[id]!.text.slice(0, MAX_DRAFT_CHARS), at: m[id]!.at }]))))
      return true
    } catch {
      // full: try without the oldest
    }
  }
  return false
}

export function loadChatDrafts(store: Pick<Storage, 'getItem'>, now = Date.now()): ChatDrafts {
  try {
    return parseChatDrafts(store.getItem(CHAT_DRAFTS_KEY), now)
  } catch {
    return {}
  }
}
