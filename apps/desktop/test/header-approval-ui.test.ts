// BL-210: header title room at the 900px minimum window + the composer's approval strip no longer repeats the card.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cardInView, CARD_TAIL_PX, PENDING_CARD, showPendingStrip } from '../src/renderer/src/lib/pending-strip'
import { crumbTitleTip, planTopbar, TOPBAR, type TopbarTab } from '../src/renderer/src/lib/topbar'
import { ZH_CN as zhCN } from '../src/renderer/src/i18n/zh-CN'

const read = (p: string) => fs.readFileSync(path.resolve(import.meta.dirname, p), 'utf8')
const css = read('../src/renderer/src/styles.css')
const composer = read('../src/renderer/src/ui/Composer.tsx')
const hook = read('../src/renderer/src/ui/pending-card.ts')
const app = read('../src/renderer/src/App.tsx')

describe('BL-210 cardInView', () => {
  const view = { top: 50, bottom: 430 } // transcript top → composer box top
  it('is in view when the button row is on screen', () => {
    expect(cardInView({ top: 170, bottom: 375 }, view)).toBe(true)
    // the top of a tall card is scrolled away, its buttons are still visible
    expect(cardInView({ top: -200, bottom: 400 }, view)).toBe(true)
  })
  it('is out of view when the buttons hide behind the composer or are scrolled away', () => {
    expect(cardInView({ top: 380, bottom: 470 }, view)).toBe(false)
    expect(cardInView({ top: 600, bottom: 800 }, view)).toBe(false)
    expect(cardInView({ top: -300, bottom: 40 }, view)).toBe(false)
    expect(cardInView({ top: -300, bottom: 50 + CARD_TAIL_PX - 10 }, view)).toBe(false)
  })
  it('no card or no visible transcript → out of view', () => {
    expect(cardInView(null, view)).toBe(false)
    expect(cardInView(undefined, view)).toBe(false)
    expect(cardInView({ top: 100, bottom: 200 }, { top: 300, bottom: 300 })).toBe(false)
  })
  it('a card shorter than the tail just needs to be fully visible', () => {
    expect(cardInView({ top: 100, bottom: 120 }, view)).toBe(true)
  })
  it('tracks the first approval and an unanswered question', () => {
    expect(PENDING_CARD.approval).toBe('.approval')
    expect(PENDING_CARD.question).toBe('.qcard:not(.answered)')
  })
})

describe('BL-210 showPendingStrip', () => {
  it('shows only while something is pending and its card is measured out of view', () => {
    expect(showPendingStrip('approval', false)).toBe(true)
    expect(showPendingStrip('question', false)).toBe(true)
    expect(showPendingStrip('approval', true)).toBe(false)
    expect(showPendingStrip('approval', undefined)).toBe(false)
    expect(showPendingStrip(undefined, false)).toBe(false)
  })
  it('all three strips are gated, carry the jump button, and screen readers still hear the status', () => {
    expect(composer.match(/\{strip && p\.pending ===/g)?.length).toBe(3)
    expect(composer.match(/\{jumpBtn\}/g)?.length).toBe(3)
    expect(composer).toMatch(/data-testid="approval-strip-jump"/)
    expect(composer).toMatch(/className="sr-only" role="status"/)
    expect(composer).toMatch(/usePendingCard\(rootRef, p\.pending\)/)
  })
  it('the hook waits for the card to scroll itself in, cleans up, and focuses the main button after a jump', () => {
    expect(hook).toMatch(/SETTLE_MS = \d+/)
    expect(hook).toMatch(/removeEventListener\('scroll'/)
    expect(hook).toMatch(/ro\?\.disconnect\(\)/)
    expect(hook).toMatch(/mo\?\.disconnect\(\)/)
    expect(hook).toMatch(/\.approval-acts > button:last-child/)
  })
  it('has zh text for the new buttons', () => {
    expect(zhCN['Show it']).toBe('查看')
    expect(zhCN['Show question']).toBe('查看问题')
  })
})

describe('BL-210 header title room', () => {
  // the BL-207 chat at 900×560: the header is 900 − 263 (sidebar) − 32 (padding) wide
  const tabs: TopbarTab[] = [
    { id: 'plan', label: 'Tasks', count: '' },
    { id: 'questions', label: 'Questions', count: '' },
    { id: 'agents', label: 'Agents', count: '' },
    { id: 'mcp', label: 'Connectors', count: '' },
    { id: 'skills', label: 'Skills', count: '' },
    { id: 'hooks', label: 'Hooks', count: '' },
    { id: 'audit', label: 'Permissions', count: '' },
  ]
  const at900 = { width: 605, tabs, mode: 'Ask', project: 'kyoto-planner-with-a-rather-long-folder-name', branch: '' }
  it('gives the title ≥ titleMin at the minimum window, cutting the long project name first', () => {
    const p = planTopbar(at900)
    expect(TOPBAR.titleMin).toBeGreaterThanOrEqual(170)
    expect(p.titleRoom).toBeGreaterThanOrEqual(TOPBAR.titleMin)
    // ui-simple: the quiet header leaves room for the whole project name at the minimum window; narrower cuts it first
    expect(p.projectCompact).toBe(false)
    const narrow = planTopbar({ ...at900, width: 420 })
    expect(narrow.projectCompact).toBe(true)
    expect(narrow.titleRoom).toBeGreaterThan(0)
  })
  it('leaves short project names and roomy headers alone', () => {
    expect(planTopbar({ ...at900, project: 'api' }).projectCompact).toBe(false)
    expect(planTopbar({ ...at900, width: 1400 }).projectCompact).toBe(false)
  })
  it('CSS widths match the planner', () => {
    expect(css).toMatch(new RegExp(`\\.topbar \\.crumbs > \\.crumb-project \\{[^}]*max-width: ${TOPBAR.projectMax}px`))
    expect(css).toMatch(new RegExp(`\\.crumb-project\\.project-compact \\{[^}]*max-width: ${TOPBAR.projectCompact}px`))
    expect(app.match(/topPlan\.projectCompact \? 'project-compact'/g)?.length).toBe(1)
  })
  it('the title tooltip shows the full title, then how to rename', () => {
    expect(crumbTitleTip('Make the autumn leaves forecast take elevation into account', true)).toBe('Make the autumn leaves forecast take elevation into account\nDouble-click (or F2) to rename')
    expect(crumbTitleTip('  ', true)).toBe('Double-click (or F2) to rename')
    expect(crumbTitleTip('No folder', false)).toBe('No folder')
    expect(crumbTitleTip('', false)).toBeUndefined()
    expect(app).toMatch(/title=\{crumbTitleTip\(title, !!detail\)\}/)
  })
})
