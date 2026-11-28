// BL-212: the minimum window (900×560) with the sidebar footer / rail / side panels
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { footFit, footSplit, RAIL_KEEP_SESSIONS, railListMin } from '../src/renderer/src/lib/sidebar'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'

const src = (p: string) => fs.readFileSync(path.join(__dirname, '../src/renderer/src', p), 'utf8')

describe('footFit: sidebar footer icons fold into More', () => {
  it('keeps everything inline when it all fits', () => {
    expect(footFit({ avail: 400, fixed: 111, step: 32, n: 6 })).toBe(6)
    expect(footFit({ avail: 303, fixed: 111, step: 32, n: 6 })).toBe(6) // exactly fits
  })
  it('the 264px full sidebar: theme + language + version are fixed, 3 icons stay and More takes a slot', () => {
    // 248px of room, 111px fixed (two 30px icons, the 45px version, gaps), 32px per icon
    const k = footFit({ avail: 248, fixed: 111, step: 32, n: 6 })
    expect(k).toBe(3)
    expect(111 + (k + 1) * 32).toBeLessThanOrEqual(248)
  })
  it('never folds just one icon behind More (More takes the same room), never goes negative', () => {
    for (let avail = 100; avail < 320; avail++) {
      const k = footFit({ avail, fixed: 111, step: 32, n: 6 })
      expect(k).not.toBe(5)
      expect(k).toBeGreaterThanOrEqual(0)
      if (k < 6) expect(111 + (k + 1) * 32 <= avail + 0.5 || k === 0).toBe(true)
    }
    expect(footFit({ avail: 50, fixed: 111, step: 32, n: 6 })).toBe(0)
  })
  it('before layout (no size yet) shows everything so it can be measured', () => {
    expect(footFit({ avail: 0, fixed: 0, step: 0, n: 4 })).toBe(4)
    expect(footFit({ avail: 200, fixed: 50, step: 32, n: 0 })).toBe(0)
  })
  it('the rail at 560px tall keeps Expand on screen and room for the sessions', () => {
    // 560 - 229 (brand + actions) - list min - 17 (footer padding/border)
    const avail = 560 - 229 - railListMin(1) - 17
    const k = footFit({ avail, fixed: 124, step: 34, n: 6 })
    expect(k).toBe(2)
    expect(124 + (k + 1) * 34).toBeLessThanOrEqual(avail)
    // 800px tall: everything fits again
    expect(footFit({ avail: 800 - 229 - railListMin(3) - 17, fixed: 124, step: 34, n: 6 })).toBe(6)
  })
})

describe('railListMin / footSplit', () => {
  it('keeps room for min(sessions, 2) monograms', () => {
    expect(RAIL_KEEP_SESSIONS).toBe(2)
    expect(railListMin(0)).toBe(14)
    expect(railListMin(1)).toBe(56)
    expect(railListMin(2)).toBe(98)
    expect(railListMin(12)).toBe(98)
  })
  it('folds the highest rank first and keeps the footer order', () => {
    const items = [
      { id: 'keys', rank: 5 },
      { id: 'connections', rank: 0 },
      { id: 'extensions', rank: 1 },
      { id: 'connectors', rank: 4 },
      { id: 'schedules', rank: 3 },
      { id: 'remote', rank: 2 },
    ]
    const ids = (xs: { id: string }[]) => xs.map((x) => x.id)
    expect(ids(footSplit(items, 3).inline)).toEqual(['connections', 'extensions', 'remote'])
    expect(ids(footSplit(items, 3).folded)).toEqual(['keys', 'connectors', 'schedules'])
    expect(ids(footSplit(items, 6).folded)).toEqual([])
    expect(ids(footSplit(items, 0).inline)).toEqual([])
    expect(ids(footSplit(items, -1).folded)).toHaveLength(6)
  })
})

describe('wiring', () => {
  const app = src('App.tsx')
  const side = src('ui/Sidebar.tsx')
  const css = src('styles.css')
  it('the footer icons are fold-able actions with theme pinned; the More menu renders in both footers', () => {
    expect(app).toMatch(/footActions=\{\[/)
    expect(app).toMatch(/id: 'theme', keep: true/)
    for (const id of ['keys', 'connections', 'extensions', 'connectors', 'schedules', 'remote']) expect(app).toContain(`id: '${id}', rank:`)
    expect(side).toContain('<SideFoot axis="x"')
    expect(side).toContain('<SideFoot axis="y"')
    expect(side).toContain('data-testid="side-more"')
  })
  it('the rail lets its menus out and opens them to the right', () => {
    expect(css).toMatch(/\.sidebar\.rail \{[^}]*overflow: visible/)
    expect(css).toMatch(/\.rail-foot \.menu\.top \{[^}]*left: calc\(100% \+ 19px\)/)
  })
  it('git rows: name and folder both shrink (no "…r" stub)', () => {
    expect(css).toMatch(/\.git-name \{[^}]*flex: 0 1 auto/)
    expect(css).toMatch(/\.git-dir \{[^}]*flex: 0 3 auto/)
  })
  it('side panel chrome is translated', () => {
    expect(app).not.toMatch(/panel-empty">Open a folder first\./)
    expect(app).not.toContain('aria-label="Close panel"')
    expect(src('ui/PanelResize.tsx')).not.toContain('aria-label="Resize panel"')
    for (const k of ['More', 'More: {items}', 'Close panel', 'Resize panel', 'Drag to resize · double-click to reset', 'Open a folder first', 'On', 'Click a file:line in a tool card or an answer to read it here.', 'Or press {key} to go to a file.'])
      expect(ZH_CN[k], k).toBeTruthy()
  })
})
