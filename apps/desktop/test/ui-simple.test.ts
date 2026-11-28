// ui-simple: the quieter shell (after the Codex / Claude desktop apps). Moved controls stay reachable.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_MODE_LAYOUT, parseModeLayout } from '../src/renderer/src/lib/mode-layout'
import { sliderStops } from '../src/renderer/src/ui/ModelPicker'
import { FOOT_QUIET_KEEP, FOOT_QUIET_MAX } from '../src/renderer/src/ui/Sidebar'
import { PLUS_SKILLS } from '../src/renderer/src/ui/Composer'
import { planTopbar, quietTab } from '../src/renderer/src/lib/topbar'

const src = (f: string) => readFileSync(resolve(import.meta.dirname, '../src/renderer/src', f), 'utf8')

describe('ui-simple', () => {
  it('coding chats open focused (no side panel); a saved choice is kept', () => {
    expect(DEFAULT_MODE_LAYOUT.coding).toBe('chat')
    expect(parseModeLayout('{"coding":"workbench"}').coding).toBe('workbench')
    expect(parseModeLayout('{"coding":"chat"}').coding).toBe('chat')
    expect(parseModeLayout('{}').coding).toBe('chat')
  })
  it('header: only the open panel and alerts stay in the strip; the mode chip is gone from the header', () => {
    expect(quietTab({ id: 'x', label: 'X', count: '9' })).toBe(false)
    expect(quietTab({ id: 'x', label: 'X', count: '', active: true })).toBe(true)
    expect(quietTab({ id: 'x', label: 'X', count: '', alert: true })).toBe(true)
    const p = planTopbar({ width: 1600, tabs: [{ id: 'plan', label: 'Plan', count: '1/2' }], mode: 'Ask', project: 'p', branch: '' })
    expect(p.overflow).toEqual(['plan'])
    expect(p.modeHidden).toBe(true)
    const app = src('App.tsx')
    expect(app).not.toContain('chip mode ${mode} static')
    expect(app).toContain("pluginPicker('header', true)")
  })
  it('sidebar footer keeps subscription and signature memory icons; the rest is in More', () => {
    expect([...FOOT_QUIET_KEEP]).toEqual(['subscription', 'memory'])
    expect(FOOT_QUIET_MAX).toBe(0)
    expect(src('ui/Sidebar.tsx')).toContain('footSplit(foldable, Math.min(keep, FOOT_QUIET_MAX))')
  })
  it('home: no duplicate "Runs in … with …" row and no starter numbers (Alt+1… still work)', () => {
    const w = src('ui/Welcome.tsx')
    expect(w).not.toContain('start-meta')
    expect(w).not.toContain('starter-key')
  })
  it('composer: a few skills in +, the rest behind 「Use a skill…」; usage readout folded into the ring', () => {
    expect(PLUS_SKILLS).toBe(4)
    const c = src('ui/Composer.tsx')
    expect(c).not.toContain('className="usage"')
    expect(c).toContain("if (id === 'sandbox') return p.onSandbox?.()")
    expect(c).toContain("if (id === 'memory') return p.onMemory?.()")
  })
  it('model picker: the Codex capsule slider spans all >=2 supported levels (6-stop with Off, 5-stop adaptive without Off)', () => {
    expect(sliderStops(['off', 'low', 'medium', 'high', 'xhigh', 'max'])).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(sliderStops(['low', 'medium', 'high', 'xhigh', 'max'])).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(sliderStops(['off', 'high'])).toEqual(['off', 'high'])
    expect(sliderStops(['off'])).toEqual([])
  })
  it('the quiet stylesheet loads after styles.css and the under-composer line comes back on hover', () => {
    const main = src('main.tsx')
    expect(main.indexOf("import './ui-simple.css'")).toBeGreaterThan(main.indexOf("import './styles.css'"))
    expect(src('ui-simple.css')).toMatch(/\.composer-dock:hover \.dock-meta\s*\{\s*opacity:/)
  })
})
