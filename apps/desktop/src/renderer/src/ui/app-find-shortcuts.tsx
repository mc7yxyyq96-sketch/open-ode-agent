// @ts-nocheck — mechanical extract of App.tsx find-bar + global shortcuts; App.tsx stays the typed owner.
/**
 * find-in-session effects and global keyboard shortcuts
 * (extracted from App.tsx, no behavior change).
 * `useAppFindShortcuts(d)` registers the effects and returns `{ openFind, openHit, jumpToTurn }`.
 */
import type { MessageMatch } from '@ode/core'
import type { SessionSummary } from '@ode/server'
import { useEffect } from 'react'
import {
  clearHighlights,
  firstRangeBetween,
  highlightTerms,
  paintHighlights,
  startAt,
  textRanges,
  turnFor,
} from '../lib/find'
import { FALLBACK_STARTERS, localStarters, starterHotkey } from '../lib/workspace'

/** Structural bag: App passes closures/state; keep free of App's type machine. */
export type AppFindShortcutsDeps = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [k: string]: any
}

export type AppFindShortcutsApi = {
  openFind: () => void
  openHit: (h: SessionSummary) => Promise<void>
  jumpToTurn: (index: number) => void
}

const typing = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable
}

export function useAppFindShortcuts(d: AppFindShortcutsDeps): AppFindShortcutsApi {
  return useAppFindShortcutsImpl(d)
}

function useAppFindShortcutsImpl(d: AppFindShortcutsDeps): AppFindShortcutsApi {
  async function openHit(h: SessionSummary) {
    if (!d.client) return
    await d.open(d.client, h.id)
    const q = d.query.trim()
    if (h.matchedIn === 'message' && q) d.setFind({ sid: h.id, q, index: h.match?.index, cur: 0, focus: 0 })
  }

  function jumpToTurn(index: number) {
    const root = d.threadRef.current
    if (!root) return
    const els = [...root.querySelectorAll<HTMLElement>('[data-msg-index]')]
    const turn = turnFor(
      index,
      els.map((e) => Number(e.dataset.msgIndex)),
    )
    const el = els.find((e) => Number(e.dataset.msgIndex) === turn)
    if (!el) return
    d.stick.current = false
    el.scrollIntoView({ block: 'start' })
    flash(el)
  }
  const flash = (el: HTMLElement) => {
    el.classList.remove('find-flash')
    void el.offsetWidth
    el.classList.add('find-flash')
    setTimeout(() => el.classList.remove('find-flash'), 1400)
  }

  // find: query the session's messages (debounced)
  useEffect(() => {
    if (!d.client || !d.find) return
    const q = d.find.q.trim()
    if (!q) return d.setFind((f) => (f && f.matches ? { ...f, matches: undefined, cur: 0, loading: false } : f))
    d.setFind((f) => (f && !f.loading ? { ...f, loading: true } : f))
    const sid = d.find.sid
    const t = setTimeout(
      () =>
        d.client.searchSession(sid, q).then(
          (r) => d.setFind((f) => (f && f.sid === sid && f.q.trim() === q ? { ...f, matches: r.matches, cur: startAt(r.matches, f.index), index: undefined, loading: false } : f)),
          () => d.setFind((f) => (f && f.sid === sid ? { ...f, matches: [], loading: false } : f)),
        ),
      d.find.matches ? 140 : 0,
    )
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.client, d.find?.sid, d.find?.q])

  // find: highlight every occurrence, scroll to the current match (re-paint when the transcript re-renders)
  const findTerms = d.find?.q ? highlightTerms(d.find.q) : []
  const findKey = `${d.find?.sid}|${findTerms.join('\u0000')}|${d.find?.cur}|${d.find?.matches?.length}`
  useEffect(() => {
    const root = d.threadRef.current
    if (!d.find || !root || !findTerms.length) return clearHighlights()
    const m = d.find.matches?.[d.find.cur]
    const paint = (scroll: boolean) => {
      const all = textRanges(root, findTerms)
      if (!m) return paintHighlights(all)
      const els = [...root.querySelectorAll<HTMLElement>('[data-msg-index]')]
      const idx = els.map((e) => Number(e.dataset.msgIndex))
      const turn = turnFor(m.index, idx)
      const from = els.find((e) => Number(e.dataset.msgIndex) === turn) ?? null
      const to = els.find((e) => Number(e.dataset.msgIndex) > (turn ?? -1)) ?? null
      // the k-th match within this turn lands on the k-th visible occurrence (agent text / tool output after the prompt)
      const same = (d.find.matches ?? []).filter((x) => turnFor(x.index, idx) === turn && (x.role === 'user') === (m.role === 'user'))
      const k = Math.max(0, same.indexOf(m))
      const inTurn = all.filter((r) => firstRangeBetween([r], from, to) && (m.role === 'user' ? !!from?.contains(r.startContainer) : !from?.contains(r.startContainer)))
      const cur = inTurn[Math.min(k, inTurn.length - 1)] ?? firstRangeBetween(all, from, to)
      paintHighlights(all, cur)
      if (!scroll) return
      d.stick.current = false
      const sc = d.scroller.current
      if (cur && sc) {
        const a = cur.getBoundingClientRect()
        const b = sc.getBoundingClientRect()
        sc.scrollTop += a.top - b.top - sc.clientHeight / 3
        const host = cur.startContainer.parentElement?.closest<HTMLElement>('.msg, .tool, .cmd-card, .edit-card') ?? from
        if (host) flash(host)
      } else if (from) {
        from.scrollIntoView({ block: 'start' })
        flash(from)
      }
    }
    const t = setTimeout(() => paint(true), 60)
    let delay: ReturnType<typeof setTimeout> | undefined
    const mo = new MutationObserver(() => {
      clearTimeout(delay)
      delay = setTimeout(() => paint(false), 150)
    })
    mo.observe(root, { subtree: true, childList: true, characterData: true })
    return () => (clearTimeout(t), clearTimeout(delay), mo.disconnect())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findKey])
  useEffect(() => () => clearHighlights(), [])

  function openFind() {
    if (!d.detail) return
    const sid = d.detail.meta.id
    d.setFind((f) => (f && f.sid === sid ? { ...f, focus: f.focus + 1 } : { sid, q: f?.q ?? '', cur: 0, focus: 0 }))
  }

  // global shortcuts
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      const mod = e.metaKey || e.ctrlKey
      const k = e.key.toLowerCase()
      // A preference/consent host can own a dialog independently of App.overlay.
      // Do not replace its draft or abort the chat behind a dismissible surface.
      if ((d.overlay && d.overlay.kind !== 'palette') || (!d.overlay && document.querySelector('[aria-modal=true]'))) return
      if (e.key === 'Escape' && document.querySelector('.sidebar.peek, .sidebar .confirm, .inbox, .menu[role=menu]')) return
      if (mod && k === 'k') {
        e.preventDefault()
        d.setOverlay((o) => (o?.kind === 'palette' ? null : { kind: 'palette' }))
      } else if (d.overlay) return
      else if (mod && k === 'f' && !e.shiftKey && d.detail) (e.preventDefault(), openFind())
      else if (e.key === 'Escape' && d.find && !typing(e)) (e.preventDefault(), d.setFind(undefined))
      else if (mod && k === 'p' && !e.shiftKey && !e.altKey && d.cwd) (e.preventDefault(), d.openGoTo())
      else if (mod && k === 'f' && e.shiftKey && !e.altKey && d.cwd) (e.preventDefault(), d.openSearch())
      else if (mod && k === 'n') (e.preventDefault(), void d.newHere())
      else if (mod && k === 'o') (e.preventDefault(), d.newSession())
      else if (mod && e.key === '.' && !d.detail?.retryTranscript) (e.preventDefault(), d.setPanel((p) => (p ? null : 'plan')))
      else if (mod && k === 'b' && !e.shiftKey && !e.altKey) (e.preventDefault(), d.toggleSidebar())
      else if (mod && e.shiftKey && k === 'l') (e.preventDefault(), d.theme.cycle())
      else if (e.key === '?' && !typing(e)) (e.preventDefault(), d.setOverlay({ kind: 'keys' }))
      else if (e.key === '/' && !typing(e)) (e.preventDefault(), d.composer.current?.focus())
      else if (e.key === 'F2' && !typing(e) && d.detail && !d.detail.retryTranscript) (e.preventDefault(), d.setRenaming(d.detail.meta.id))
      else if (e.key === 'Escape' && d.state.busy && !d.pending && !d.detail?.retryTranscript) (e.preventDefault(), d.stop())
      else if (d.startScreen && d.workspace?.cwd === d.cwd) {
        const list = localStarters(d.workspace?.data?.starters ?? (d.workspace?.failed ? FALLBACK_STARTERS : []), d.workspace?.data?.profile)
        const i = starterHotkey(e, typing(e), list.length, !d.draft.trim())
        if (i !== undefined) (e.preventDefault(), d.pickStarter(list[i]!))
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })

  return { openFind, openHit, jumpToTurn }
}

// re-export MessageMatch shape helper for callers that only need the find state type
export type FindState = { sid: string; q: string; index?: number; matches?: MessageMatch[]; cur: number; loading?: boolean; focus: number }
