/**
 * Drag-resizable side panel (BL-060b): widths are remembered per panel kind (browser, git…).
 * Pure helpers; the drag handle lives in App.tsx.
 */
export const PANEL_MIN = 320
export const PANEL_MAX = 1200
/** the chat column keeps at least this much room */
export const CHAT_MIN = 440
export const PANEL_WIDTH_KEY = 'agent.panelWidths'

/** Clamp a requested width to what fits next to the sidebar and a usable chat column (see `panelRoom`). */
export function clampPanelWidth(w: number, windowW: number, sidebarW: number): number {
  const max = Math.min(PANEL_MAX, panelRoom(windowW, sidebarW))
  const min = Math.min(PANEL_MIN, max)
  if (!Number.isFinite(w)) return Math.min(max, 520)
  return Math.round(Math.min(max, Math.max(min, w)))
}

/** Stored widths: `{browser: 720}`; anything malformed is dropped. */
export function parsePanelWidths(raw: string | null): Record<string, number> {
  try {
    const o = JSON.parse(raw ?? '{}') as Record<string, unknown>
    const out: Record<string, number> = {}
    if (o && typeof o === 'object' && !Array.isArray(o))
      for (const [k, v] of Object.entries(o)) if (/^[a-z]{2,20}$/.test(k) && typeof v === 'number' && Number.isFinite(v) && v >= PANEL_MIN && v <= PANEL_MAX) out[k] = Math.round(v)
    return out
  } catch {
    return {}
  }
}

/** Width while dragging: the handle is on the panel's left edge, so moving left grows it. */
export function dragWidth(startW: number, startX: number, x: number): number {
  return startW + (startX - x)
}

/** Keyboard on the separator: ←/→ by 16px (Shift: 64), Home/End to the limits. null = not ours. */
export function keyWidth(w: number, key: string, shift: boolean, windowW: number, sidebarW: number): number | null {
  const step = shift ? 64 : 16
  const c = (v: number) => clampPanelWidth(v, windowW, sidebarW)
  if (key === 'ArrowLeft') return c(w + step)
  if (key === 'ArrowRight') return c(w - step)
  if (key === 'Home') return c(PANEL_MAX)
  if (key === 'End') return c(PANEL_MIN)
  return null
}

/**
 * When the window is too small for a PANEL_MIN panel next to a CHAT_MIN chat column (under ~1024px
 * with the sidebar), the two share the room instead: the chat keeps at least CHAT_TIGHT and the
 * panel at least PANEL_TIGHT (BL-102b). Mirrors the `--panel-fit` formula in styles.css.
 */
export const CHAT_TIGHT = 340
export const PANEL_TIGHT = 280

/** Largest panel width that leaves the chat column usable: `avail - 440`, or the tight split. */
export function panelRoom(windowW: number, sidebarW: number): number {
  const avail = windowW - sidebarW
  return Math.max(PANEL_TIGHT, Math.max(avail - CHAT_MIN, Math.min(PANEL_MIN, avail - CHAT_TIGHT)))
}

/** The width the panel actually gets for a wanted width (stored, dragged or the CSS default). */
export function fitPanelWidth(want: number, windowW: number, sidebarW: number): number {
  return Math.round(Math.min(Math.max(want, PANEL_TIGHT), panelRoom(windowW, sidebarW)))
}
