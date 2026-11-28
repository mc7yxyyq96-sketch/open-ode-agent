import { describe, expect, it } from 'vitest'
import { moreBadge, moreLabel, planTopbar, tabWidth, TOPBAR, type TopbarInput, type TopbarTab } from '../src/renderer/src/lib/topbar'

const tabs = (o: Partial<Record<string, Partial<TopbarTab>>> = {}): TopbarTab[] =>
  [
    { id: 'plan', label: 'Plan', count: '1/3' },
    { id: 'agents', label: 'Agents', count: '' },
    { id: 'mcp', label: 'MCP', count: '' },
    { id: 'skills', label: 'Skills', count: '12' },
    { id: 'hooks', label: 'Hooks', count: '' },
    { id: 'git', label: 'Git', count: '3' },
    { id: 'browser', label: 'Browser', count: '' },
  ].map((t) => ({ ...t, ...o[t.id] }))

const input = (width: number, o: Partial<TopbarInput> = {}): TopbarInput => ({
  width,
  tabs: tabs(),
  mode: 'Ask',
  project: 'payments-reconciliation-service',
  branch: 'feature/reconcile-ledger-entries-against-bank-feed',
  ...o,
})

describe('planTopbar', () => {
  it('ui-simple: a quiet header even when wide — icons only, no mode chip, every idle panel in More', () => {
    const p = planTopbar(input(1400))
    expect(p).toMatchObject({ labels: false, kbarCompact: true, modeHidden: true, branchCompact: false, projectCompact: false, inline: [] })
    expect(p.overflow).toEqual(tabs().map((t) => t.id))
    expect(p.titleRoom).toBeGreaterThanOrEqual(TOPBAR.titleMin)
    // the open panel and panels that need you stay in the strip
    const q = planTopbar(input(1400, { tabs: tabs({ git: { active: true }, mcp: { alert: true } }) }))
    expect(q.inline).toEqual(['mcp', 'git'])
    expect(q.overflow).toEqual(['plan', 'agents', 'skills', 'hooks', 'browser'])
  })

  it('degrades in order: project name (BL-210), then the remaining strip tabs into More, then the branch name', () => {
    const seen: string[] = []
    let last: string | null = null
    for (let w = 1400; w >= 200; w -= 10) {
      const p = planTopbar(input(w, { tabs: tabs({ git: { active: true }, mcp: { alert: true } }) }))
      const key = [p.labels ? '' : 'nolabels', p.kbarCompact ? 'kbar' : '', p.modeCompact ? 'mode' : '', p.projectCompact ? 'project' : '', p.overflow.length ? 'more' : '', p.branchCompact ? 'branch' : '', p.modeHidden ? 'nomode' : ''].filter(Boolean).join('+')
      if (key !== last) seen.push(key)
      last = key
    }
    expect(seen).toEqual(['nolabels+kbar+mode+more+nomode', 'nolabels+kbar+mode+project+more+nomode', 'nolabels+kbar+mode+project+more+branch+nomode'])
  })

  it('keeps the title at least titleMin wide whenever the menu can make room', () => {
    for (let w = 1400; w >= 520; w -= 7) expect(planTopbar(input(w)).titleRoom, `width ${w}`).toBeGreaterThanOrEqual(TOPBAR.titleMin)
  })

  it('is monotonic: a narrower header never shows more tabs', () => {
    let prev = Infinity
    for (let w = 1400; w >= 200; w -= 5) {
      const n = planTopbar(input(w)).inline.length
      expect(n).toBeLessThanOrEqual(prev)
      prev = n
    }
  })

  it('moves tabs out from the end of the strip, keeping the open panel and alerts', () => {
    const p = planTopbar(input(760, { tabs: tabs({ git: { active: true }, mcp: { alert: true } }) }))
    expect(p.overflow.length).toBeGreaterThan(0)
    expect(p.inline).toContain('git')
    expect(p.inline).toContain('mcp')
    expect(p.overflow[0]).not.toBe('git')
    // overflow keeps the strip order, so the menu reads like the strip
    const order = tabs().map((t) => t.id)
    expect([...p.overflow].sort((a, b) => order.indexOf(a) - order.indexOf(b))).toEqual(p.overflow)
    // the first ones to go are the last in the strip (browser before hooks)
    const q = planTopbar(input(640))
    if (q.overflow.length === 1) expect(q.overflow).toEqual(['browser'])
  })

  it('never hides the active tab, even on a tiny header', () => {
    const p = planTopbar(input(120, { tabs: tabs({ skills: { active: true } }) }))
    expect(p.inline).toEqual(['skills'])
    expect(p.modeHidden).toBe(true)
    expect(p.overflow).toEqual(['plan', 'agents', 'mcp', 'hooks', 'git', 'browser'])
    expect(p.branchCompact).toBe(true)
  })

  it('handles no session / no folder (no mode chip, no branch)', () => {
    const p = planTopbar(input(300, { mode: '', branch: '', project: '' }))
    expect(p.branchCompact).toBe(false)
    expect(p.projectCompact).toBe(false)
    const wide = planTopbar(input(900, { mode: '', branch: '', project: '', tabs: tabs({ plan: { active: true } }) }))
    expect(wide.inline).toEqual(['plan'])
  })

  it('counts badges into the tab width', () => {
    const t = { id: 'x', label: 'Skills', count: '' }
    expect(tabWidth({ ...t, count: '12' }, true)).toBeGreaterThan(tabWidth(t, true))
    expect(tabWidth(t, false)).toBe(TOPBAR.tabIcon)
  })
})

describe('More button', () => {
  it('flags hidden alerts above plain counts', () => {
    const t = tabs({ hooks: { alert: true, count: '2' } })
    expect(moreBadge(t, ['browser'])).toBeNull()
    // ui-simple: a plain count is not news; a live or warning count is
    expect(moreBadge(t, ['skills', 'browser'])).toBeNull()
    expect(moreBadge([...t, { id: 'agents2', label: 'Agents', count: '2', live: true }], ['agents2'])).toBe('dot')
    expect(moreBadge(t, ['hooks', 'skills'])).toBe('alert')
  })
  it('names the hidden panels with their counts', () => {
    expect(moreLabel(tabs(), ['git', 'browser'])).toBe('More panels: Git (3), Browser')
    expect(moreLabel(tabs(), [])).toBe('More panels')
  })
})
