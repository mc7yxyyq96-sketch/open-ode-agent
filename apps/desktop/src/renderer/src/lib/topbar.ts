/**
 * Responsive chat header (BL-102). The header holds the crumbs (project, branch chip, session title),
 * the mode chip, the side-panel tabs, the bell and the palette button. When the chat column is narrow
 * (a wide side panel, a small window) things used to spill out or squeeze the title to one letter.
 *
 * `planTopbar` decides, from the header's inner width, how much chrome to show. It degrades in steps,
 * keeping the title readable: tab labels → palette shortcut text → mode label → a shorter project name
 * (BL-210; the full path is in its tooltip, the sidebar and under the composer) → tabs move into a
 * "More" menu (least important first; the open panel and tabs with an alert stay) → branch name →
 * the header mode chip (the composer has one too).
 * Widths are estimates in CSS px from the header's type scale; no DOM measuring, so it is stable
 * (no resize feedback loop) and testable.
 */
import { t } from '../i18n'

export type TopbarTab = {
  id: string
  label: string
  /** Badge text ('' for none). */
  count: string
  /** The open panel. Never moved into the menu. */
  active?: boolean
  /** Needs attention (warning count, live sub-agents). Kept inline while anything else can go. */
  alert?: boolean
}

export type TopbarInput = {
  /** Inner width of the header (content box) in px. */
  width: number
  tabs: TopbarTab[]
  /** Mode chip label ('' when there is no session, so no chip). */
  mode: string
  /** Project name and branch-chip label as shown in the crumbs ('' when absent). */
  project: string
  branch: string
}

export type TopbarPlan = {
  labels: boolean
  kbarCompact: boolean
  modeCompact: boolean
  branchCompact: boolean
  /** BL-210: the project name is cut shorter (TOPBAR.projectCompact) so the session title keeps its room. */
  projectCompact: boolean
  /** Last resort: drop the header mode chip (the composer shows the mode too). */
  modeHidden: boolean
  inline: string[]
  overflow: string[]
  /** Width left for the session title in the plan (px, estimated). */
  titleRoom: number
}

/** Rough text widths for the header fonts (12–13px Inter, 11.5px mono). */
/** Rough rendered width; CJK and other full-width glyphs take about twice a Latin character (BL-107a). */
export const textW = (s: string, perChar = 6.6) => Math.ceil([...s].reduce((w, ch) => w + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1), 0) * perChar)

export const TOPBAR = {
  gap: 8, // .topbar gap
  tabGap: 2,
  tabIcon: 30, // 8 + 14 + 8
  tabInner: 6, // gap between icon/label/count
  togglesChrome: 13, // padding-left 8 + margin-left 4 + border 1
  more: 30,
  bell: 34,
  kbar: 84,
  kbarCompact: 32,
  modeCompact: 30,
  /** Session title gets at least this much before tabs start moving into the menu (BL-210: was 120, which showed
   * only ~14 characters at the 900px minimum window). */
  titleMin: 176,
  /** Matches `.topbar .crumbs > .crumb-project` max-width in styles.css (ellipsized beyond). */
  projectMax: 120,
  /** Matches `.topbar .crumbs > .crumb-project.compact` max-width. */
  projectCompact: 84,
  branchMax: 150, // icon + 22ch mono, ellipsized beyond
  branchCompact: 30,
  sep: 14,
} as const

export function tabWidth(t: TopbarTab, labels: boolean) {
  let w = TOPBAR.tabIcon
  if (labels) w += TOPBAR.tabInner + textW(t.label, 6.8)
  if (t.count) w += TOPBAR.tabInner + textW(t.count, 6.4)
  return w
}

function needed(i: TopbarInput, p: Omit<TopbarPlan, 'titleRoom'>) {
  const shown = i.tabs.filter((t) => p.inline.includes(t.id))
  let tabs = shown.reduce((s, t) => s + tabWidth(t, p.labels), 0) + Math.max(0, shown.length - 1) * TOPBAR.tabGap
  if (p.overflow.length) tabs += (shown.length ? TOPBAR.tabGap : 0) + TOPBAR.more
  const toggles = tabs ? TOPBAR.togglesChrome + tabs : 0
  const mode = i.mode && !p.modeHidden ? (p.modeCompact ? TOPBAR.modeCompact : 32 + textW(i.mode, 7)) : 0
  const kbar = p.kbarCompact ? TOPBAR.kbarCompact : TOPBAR.kbar
  const project = i.project ? Math.min(p.projectCompact ? TOPBAR.projectCompact : TOPBAR.projectMax, textW(i.project, 7.4)) + TOPBAR.sep : 0
  const branch = i.branch ? (p.branchCompact ? TOPBAR.branchCompact : Math.min(TOPBAR.branchMax, 40 + textW(i.branch, 7))) + TOPBAR.gap : 0
  const items = [mode, toggles, TOPBAR.bell, kbar].filter((x) => x > 0)
  // crumbs, grow, then each item: one gap each
  return project + branch + items.reduce((s, x) => s + x, 0) + (items.length + 1) * TOPBAR.gap
}

/** Which tab leaves first: unimportant ones from the end of the strip, never the active one. */
function dropOrder(tabs: TopbarTab[]) {
  return tabs
    .map((t, idx) => ({ t, idx }))
    .filter(({ t }) => !t.active)
    .sort((a, b) => Number(!!a.t.alert) - Number(!!b.t.alert) || b.idx - a.idx)
    .map(({ t }) => t.id)
}

/**
 * ui-simple (after the Codex / Claude desktop headers): a quiet header. Only the open panel and panels that need
 * attention sit in the strip, as icons; every other panel is one click away in the "More panels" menu. The palette
 * button is icon-only (its shortcut is in the tooltip) and the mode chip lives in the composer only.
 */
export const quietTab = (t: TopbarTab) => !!t.active || !!t.alert

export function planTopbar(i: TopbarInput): TopbarPlan {
  const plan: Omit<TopbarPlan, 'titleRoom'> = {
    labels: false,
    kbarCompact: true,
    modeCompact: true,
    branchCompact: false,
    projectCompact: false,
    modeHidden: true,
    inline: i.tabs.filter(quietTab).map((t) => t.id),
    overflow: i.tabs.filter((t) => !quietTab(t)).map((t) => t.id),
  }
  const room = () => Math.floor(i.width - needed(i, plan))
  const fits = () => room() >= TOPBAR.titleMin
  const steps: Array<() => boolean> = [() => (i.project && textW(i.project, 7.4) > TOPBAR.projectCompact ? ((plan.projectCompact = true), true) : false)]
  for (const step of steps) {
    if (fits()) break
    step()
  }
  if (!fits()) {
    for (const id of dropOrder(i.tabs)) {
      if (fits()) break
      plan.inline = plan.inline.filter((x) => x !== id)
      plan.overflow = i.tabs.filter((t) => !plan.inline.includes(t.id)).map((t) => t.id)
    }
  }
  if (!fits() && i.branch) plan.branchCompact = true
  if (!fits() && i.mode) plan.modeHidden = true
  return { ...plan, titleRoom: Math.max(0, room()) }
}

/** Badge for the "More" button: the hidden tabs' alert, else a dot when any hidden tab has a count. */
export function moreBadge(tabs: (TopbarTab & { live?: boolean; warn?: boolean })[], overflow: string[]): 'alert' | 'dot' | null {
  const hidden = tabs.filter((t) => overflow.includes(t.id))
  if (hidden.some((t) => t.alert)) return 'alert'
  // ui-simple: a plain count (19 skills, 2 permissions) is not news; only a live / warning tab gets the dot
  if (hidden.some((t) => t.count && (t.live || t.warn))) return 'dot'
  return null
}

/** Tooltip/aria text for the More button. */
export function moreLabel(tabs: TopbarTab[], overflow: string[]) {
  const names = tabs.filter((t) => overflow.includes(t.id)).map((t) => (t.count ? `${t.label} (${t.count})` : t.label))
  return names.length ? t('More panels: {names}', { names: names.join(', ') }) : t('More panels')
}

/** Tooltip for the header's session title (BL-210): the full title, then how to rename it. */
export function crumbTitleTip(title: string, canRename: boolean) {
  const full = title.trim()
  if (!canRename) return full || undefined
  return full ? `${full}\n${t('Double-click (or F2) to rename')}` : t('Double-click (or F2) to rename')
}
