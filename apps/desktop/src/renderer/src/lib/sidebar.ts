/**
 * Sidebar icon rail (BL-102d). In a window too small for the full sidebar, a 320px side panel and a
 * 440px chat column (under ~1024px with a panel open, under ~760px without), the sidebar folds to a
 * 56px rail on its own: brand, New session, Open folder, Search, one monogram per recent session
 * (with its status dot) and the footer icons. The chat gets the 208px back.
 *
 * Expanding an auto rail "peeks": the full sidebar floats over the chat (Esc, clicking outside or
 * opening a session closes it) so the layout doesn't jump. Your own choice is remembered:
 * `auto` (default), `rail` (you collapsed it) or `open` (you pinned it open from a peek).
 * Pure helpers; App.tsx feeds the window width.
 */
import { CHAT_MIN, PANEL_MIN } from './panel-width'

export const SIDEBAR_FULL = 264 // --sidebar-w in theme/tokens.css
export const SIDEBAR_RAIL = 56
/** Without a panel the chat still wants room for a readable column plus a little air. */
export const SIDEBAR_SOLO_MIN = 760
export const SIDEBAR_PREF_KEY = 'agent.sidebar'

export type SidebarPref = 'auto' | 'rail' | 'open'
export type SidebarInput = { windowW: number; panel: boolean; pref: SidebarPref }
export type SidebarPlan = { rail: boolean; why: 'you' | 'auto' | null }

/** Window width under which `auto` folds the sidebar. */
export function railBelow(panel: boolean): number {
  return panel ? SIDEBAR_FULL + PANEL_MIN + CHAT_MIN : SIDEBAR_SOLO_MIN
}

/** Would `auto` fold the sidebar at this size? (0 / unknown width = no) */
export function autoRail(windowW: number, panel: boolean): boolean {
  return windowW > 0 && windowW < railBelow(panel)
}

export function planSidebar(i: SidebarInput): SidebarPlan {
  if (i.pref === 'rail') return { rail: true, why: 'you' }
  if (i.pref === 'open') return { rail: false, why: null }
  return autoRail(i.windowW, i.panel) ? { rail: true, why: 'auto' } : { rail: false, why: null }
}

/** The collapse button / Mod+B on the full sidebar: hand back to `auto` if that already folds it here. */
export function collapsePref(i: Omit<SidebarInput, 'pref'>): SidebarPref {
  return autoRail(i.windowW, i.panel) ? 'auto' : 'rail'
}

/**
 * The expand button / Mod+B on the rail. A rail you chose goes back to `auto` when that gives the
 * full sidebar here; otherwise (auto rail, or still too narrow) the full sidebar peeks over the chat.
 */
export function expandAction(i: SidebarInput): { pref: SidebarPref } | 'peek' {
  if (i.pref === 'rail' && !autoRail(i.windowW, i.panel)) return { pref: 'auto' }
  return 'peek'
}

export function parseSidebarPref(raw: string | null): SidebarPref {
  return raw === 'rail' || raw === 'open' ? raw : 'auto'
}

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'this', 'that', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'by', 'or'])

/**
 * Monogram for a rail button: initials of the first two meaningful words of the title ("Reconcile
 * the ledger" → "RL"), falling back to the project name, then "•". CJK titles use their first character.
 */
export function monogram(title: string | undefined, project: string): string {
  const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const pick = (ws: string[]) => {
    const long = ws.filter((w) => !STOP.has(w.toLowerCase()))
    const use = long.length ? long : ws
    return use
      .slice(0, 2)
      .map((w) => [...w][0]!.toUpperCase())
      .join('')
  }
  const t = pick(words(title ?? ''))
  if (t) return t
  return pick(words(project)) || '•'
}

/** Tooltip / aria-label for a rail session button. */
export function railLabel(s: { title?: string; project: string; status?: string; goal?: string }): string {
  return `${s.title || 'New session'} · ${s.project}${s.status ? ` · ${s.status}` : ''}${s.goal ? ` · ${s.goal}` : ''}`
}


/**
 * BL-212: the sidebar footer folds its least-used icons into a "More" menu when they don't fit:
 * across the 264px full sidebar (8 icons + the version button overflowed it) and down the rail in a
 * short window (the icons used to squeeze the session list to nothing and push Expand off-screen).
 */
export type FootFoldInput = {
  /** room for the footer content along its axis (px) */
  avail: number
  /** size of everything that never folds, gaps included (px) */
  fixed: number
  /** size of one foldable icon plus its gap (the More button takes one step too) */
  step: number
  /** how many icons may fold */
  n: number
}

/** How many foldable icons stay inline; the rest go in the More menu (shown when the result is < n). */
export function footFit({ avail, fixed, step, n }: FootFoldInput): number {
  if (n <= 0) return 0
  if (!(step > 0) || !(avail > 0)) return n // not laid out yet: show everything, measure again
  if (fixed + n * step <= avail + 0.5) return n
  return Math.max(0, Math.min(n - 1, Math.floor((avail - fixed - step + 0.5) / step)))
}

/** Rail: the session list keeps room for this many monograms before the footer may grow into it. */
export const RAIL_KEEP_SESSIONS = 2
/** One rail monogram (36px) plus the list gap (6px). */
export const RAIL_SESSION_STEP = 42
/** The rail list's own top + bottom padding. */
export const RAIL_LIST_PAD = 14

/** Height the rail's session list keeps, so at least min(sessions, 2) monograms stay visible. */
export function railListMin(sessions: number): number {
  return Math.min(Math.max(0, sessions), RAIL_KEEP_SESSIONS) * RAIL_SESSION_STEP + RAIL_LIST_PAD
}

/**
 * Which foldable icons stay inline: the `keep` lowest-ranked (rank 0 = folds last), returned in the
 * footer's own left-to-right / top-to-bottom order; the rest, in that same order, go in More.
 */
export function footSplit<T extends { rank: number }>(items: T[], keep: number): { inline: T[]; folded: T[] } {
  const kept = new Set([...items].sort((a, b) => a.rank - b.rank).slice(0, Math.max(0, keep)))
  return { inline: items.filter((x) => kept.has(x)), folded: items.filter((x) => !kept.has(x)) }
}
