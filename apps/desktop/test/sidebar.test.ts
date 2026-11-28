import { describe, expect, it } from 'vitest'
import { fitPanelWidth, panelRoom } from '../src/renderer/src/lib/panel-width'
import { autoRail, collapsePref, expandAction, monogram, parseSidebarPref, planSidebar, railBelow, railLabel, SIDEBAR_FULL, SIDEBAR_RAIL } from '../src/renderer/src/lib/sidebar'

describe('planSidebar (BL-102d)', () => {
  it('folds to the rail only when a panel and a 440px chat no longer fit beside the full sidebar', () => {
    expect(railBelow(true)).toBe(1024)
    expect(planSidebar({ windowW: 1180, panel: true, pref: 'auto' })).toEqual({ rail: false, why: null })
    expect(planSidebar({ windowW: 1024, panel: true, pref: 'auto' }).rail).toBe(false)
    expect(planSidebar({ windowW: 1000, panel: true, pref: 'auto' })).toEqual({ rail: true, why: 'auto' })
    expect(planSidebar({ windowW: 900, panel: true, pref: 'auto' })).toEqual({ rail: true, why: 'auto' })
  })

  it('without a panel it stays open down to ~760px', () => {
    expect(planSidebar({ windowW: 900, panel: false, pref: 'auto' }).rail).toBe(false)
    expect(planSidebar({ windowW: 720, panel: false, pref: 'auto' })).toEqual({ rail: true, why: 'auto' })
    expect(autoRail(0, true)).toBe(false) // not measured yet → full
  })

  it('your choice wins: rail stays a rail when wide, open stays open when narrow', () => {
    expect(planSidebar({ windowW: 1600, panel: false, pref: 'rail' })).toEqual({ rail: true, why: 'you' })
    expect(planSidebar({ windowW: 800, panel: true, pref: 'open' })).toEqual({ rail: false, why: null })
  })

  it('collapse hands back to auto when auto already folds here, else remembers the rail', () => {
    expect(collapsePref({ windowW: 1400, panel: true })).toBe('rail')
    expect(collapsePref({ windowW: 900, panel: true })).toBe('auto') // pinned open in a narrow window
  })

  it('expanding peeks over the chat unless the rail was yours and the window is wide enough', () => {
    expect(expandAction({ windowW: 1400, panel: true, pref: 'rail' })).toEqual({ pref: 'auto' })
    expect(expandAction({ windowW: 900, panel: true, pref: 'rail' })).toBe('peek')
    expect(expandAction({ windowW: 900, panel: true, pref: 'auto' })).toBe('peek')
  })

  it('the rail gives the chat its 440px back at 1000 and 900 with a panel', () => {
    // with the full sidebar the chat shared the room (416 / 340 measured); with the rail a 320 panel fits beside 440
    expect(1000 - SIDEBAR_FULL - fitPanelWidth(320, 1000, SIDEBAR_FULL)).toBe(416)
    expect(1000 - SIDEBAR_RAIL - fitPanelWidth(0.46 * 1000, 1000, SIDEBAR_RAIL)).toBe(484)
    expect(900 - SIDEBAR_RAIL - fitPanelWidth(0.46 * 900, 900, SIDEBAR_RAIL)).toBeGreaterThanOrEqual(440)
    expect(panelRoom(900, SIDEBAR_RAIL)).toBe(404)
  })

  it('parses the stored preference defensively', () => {
    expect(parseSidebarPref('rail')).toBe('rail')
    expect(parseSidebarPref('open')).toBe('open')
    expect(parseSidebarPref(null)).toBe('auto')
    expect(parseSidebarPref('{"x":1}')).toBe('auto')
  })
})

describe('rail monograms and labels', () => {
  it('uses the first two meaningful words, then the project, then a dot', () => {
    expect(monogram('Reconcile the ledger with the bank feed', 'demo')).toBe('RL')
    expect(monogram('fix', 'demo')).toBe('F')
    expect(monogram('', 'shop-web')).toBe('SW')
    expect(monogram(undefined, '')).toBe('•')
    expect(monogram('修复登录问题', 'x')).toBe('修')
    expect(monogram('the a of', 'x')).toBe('TA') // only stop words → use them anyway
  })

  it('labels carry title, project and status', () => {
    expect(railLabel({ title: 'Ship it', project: 'demo', status: 'running' })).toBe('Ship it · demo · running')
    expect(railLabel({ title: '', project: 'demo' })).toBe('New session · demo')
    expect(railLabel({ title: 'Ship it', project: 'demo', goal: 'goal round 2 of 3, verifying' })).toBe('Ship it · demo · goal round 2 of 3, verifying')
  })
})

