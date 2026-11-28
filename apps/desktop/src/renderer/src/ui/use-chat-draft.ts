/**
 * The composer's text, one per chat (lib/chat-drafts.ts). `view` is the chat the window is opening / showing (App's
 * viewRef: claimed before the chat loads), so text set right after opening a chat (a fork's message, a starter)
 * lands in that chat. The third value writes to the chat on screen (the composer's own typing, so a key pressed while
 * the next chat is still loading stays with the text it was added to). Saved to localStorage shortly after each change,
 * on chat switches, at a bounded max-wait interval during continuous typing, and when the window hides or closes.
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject, type SetStateAction } from 'react'
import { NO_CHAT, draftOf, loadChatDrafts, putChatDraft, saveChatDrafts, type ChatDrafts } from '../lib/chat-drafts'

export const DRAFT_SAVE_DELAY_MS = 400
export const DRAFT_MAX_WAIT_MS = 2_000

export type SetChatDraft = (v: SetStateAction<string>, chatId?: string) => void

export interface ChatDraftStore {
  draft: string
  draftsRef: MutableRefObject<ChatDrafts>
  setDraft: SetChatDraft
  setShownDraft: (v: SetStateAction<string>) => void
  flush: () => void
}

export function useChatDraftStore(view: MutableRefObject<string | undefined>, shown: string | undefined): ChatDraftStore {
  const [drafts, setDrafts] = useState<ChatDrafts>(() => (typeof localStorage === 'undefined' ? {} : loadChatDrafts(localStorage)))
  const latest = useRef(drafts)
  latest.current = drafts
  const dirty = useRef(false)
  const maxWaitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const clearMaxWait = useCallback(() => {
    if (maxWaitTimer.current !== undefined) {
      clearTimeout(maxWaitTimer.current)
      maxWaitTimer.current = undefined
    }
  }, [])

  const flush = useCallback(() => {
    clearMaxWait()
    if (!dirty.current || typeof localStorage === 'undefined') return
    dirty.current = false
    saveChatDrafts(localStorage, latest.current)
  }, [clearMaxWait])

  useEffect(() => {
    if (!dirty.current) return
    if (maxWaitTimer.current === undefined) {
      maxWaitTimer.current = setTimeout(flush, DRAFT_MAX_WAIT_MS)
    }
    const t = setTimeout(flush, DRAFT_SAVE_DELAY_MS)
    return () => clearTimeout(t)
  }, [drafts, flush])

  const prevShown = useRef(shown)
  useEffect(() => {
    if (prevShown.current !== shown) {
      prevShown.current = shown
      flush()
    }
  }, [shown, flush])

  useEffect(() => {
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    window.addEventListener('beforeunload', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('beforeunload', flush)
      document.removeEventListener('visibilitychange', onVisibility)
      flush()
    }
  }, [flush])

  const set = useCallback<SetChatDraft>(
    (v, chatId) => {
      // the chat is fixed when the call is made, not when React applies it
      const id = chatId !== undefined ? chatId : view.current
      setDrafts((m) => {
        const next = putChatDraft(m, id, typeof v === 'function' ? v(draftOf(m, id)) : v)
        if (next !== m) {
          latest.current = next
          dirty.current = true
        }
        return next
      })
    },
    [view],
  )

  const onScreen = useRef(shown)
  onScreen.current = shown
  const setShown = useCallback((v: SetStateAction<string>) => set(v, onScreen.current ?? NO_CHAT), [set])

  return { draft: draftOf(drafts, shown), draftsRef: latest, setDraft: set, setShownDraft: setShown, flush }
}

export function useChatDraft(
  view: MutableRefObject<string | undefined>,
  shown: string | undefined,
): [string, SetChatDraft, (v: SetStateAction<string>) => void] {
  const { draft, setDraft, setShownDraft } = useChatDraftStore(view, shown)
  return [draft, setDraft, setShownDraft]
}
