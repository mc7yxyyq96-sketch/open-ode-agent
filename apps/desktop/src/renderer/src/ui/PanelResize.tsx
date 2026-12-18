import { useCallback, useEffect, useRef, useState } from 'react'
import { clampPanelWidth, dragWidth, keyWidth, parsePanelWidths, PANEL_WIDTH_KEY } from '../lib/panel-width'
import { t } from '../i18n'

// the grid column, not the element: a peeking sidebar floats wider than its 56px rail column
const sidebarW = () => {
  const app = document.querySelector('.app')
  const leaf = app?.querySelector('.fold-leaf')?.getBoundingClientRect().width
  if (app?.classList.contains('has-leaf') && leaf) return leaf
  const v = app ? parseFloat(getComputedStyle(app).getPropertyValue('--sidebar-w')) : NaN
  return Number.isFinite(v) ? v : (document.querySelector('.sidebar')?.getBoundingClientRect().width ?? 264)
}

/**
 * drag the side panel's left edge to resize it; the width is remembered per panel kind.
 * Returns the `--panel-w` override for `.app`, whether a drag is in progress (transitions off),
 * and the separator element to render inside the panel.
 */
export function usePanelResize(panel: string | null): { style: React.CSSProperties | undefined; resizing: boolean; handle: React.ReactNode } {
  const [widths, setWidths] = useState<Record<string, number>>(() => parsePanelWidths(localStorage.getItem(PANEL_WIDTH_KEY)))
  const [live, setLive] = useState<number | null>(null)
  const [, bump] = useState(0)
  const drag = useRef<{ w: number; x: number } | null>(null)
  useEffect(() => {
    const r = () => bump((n) => n + 1)
    window.addEventListener('resize', r)
    return () => window.removeEventListener('resize', r)
  }, [])
  const save = useCallback(
    (w: number | null) => {
      if (!panel) return
      setWidths((o) => {
        const n = { ...o }
        if (w === null) delete n[panel]
        else n[panel] = w
        localStorage.setItem(PANEL_WIDTH_KEY, JSON.stringify(n))
        return n
      })
    },
    [panel],
  )
  const stored = panel ? widths[panel] : undefined
  const width = live ?? (stored !== undefined ? clampPanelWidth(stored, window.innerWidth, sidebarW()) : undefined)
  const current = () => width ?? document.querySelector('.side-panel')?.getBoundingClientRect().width ?? 480

  const handle = panel ? (
    <div
      className={`sp-resize ${live !== null ? 'on' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={t('Resize panel')}
      aria-valuenow={Math.round(current())}
      tabIndex={0}
      title={t('Drag to resize · double-click to reset')}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { w: current(), x: e.clientX }
        setLive(drag.current.w)
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (d) setLive(clampPanelWidth(dragWidth(d.w, d.x, e.clientX), window.innerWidth, sidebarW()))
      }}
      onPointerUp={(e) => {
        const d = drag.current
        drag.current = null
        if (!d) return
        e.currentTarget.releasePointerCapture(e.pointerId)
        const w = clampPanelWidth(dragWidth(d.w, d.x, e.clientX), window.innerWidth, sidebarW())
        setLive(null)
        if (Math.abs(w - d.w) >= 2) save(w)
      }}
      onLostPointerCapture={() => drag.current && ((drag.current = null), setLive(null))}
      onDoubleClick={() => save(null)}
      onKeyDown={(e) => {
        const w = keyWidth(current(), e.key, e.shiftKey, window.innerWidth, sidebarW())
        if (w === null) return
        e.preventDefault()
        save(w)
      }}
    >
      {live !== null && <span className="sp-resize-tip mono">{live}px</span>}
    </div>
  ) : null
  return { style: width !== undefined && panel ? ({ '--panel-w': `${width}px` } as React.CSSProperties) : undefined, resizing: live !== null, handle }
}
