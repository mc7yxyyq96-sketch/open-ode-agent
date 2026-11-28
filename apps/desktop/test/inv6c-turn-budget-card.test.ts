// INV-6c: the per-turn budget card in the transcript — paused asks continue / stop; answered states are one line.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import type { TurnBudgetItem } from '@ode/client'
import { TurnBudgetCard } from '../src/renderer/src/ui/TurnBudgetCard'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))
const item = (o: Partial<TurnBudgetItem> = {}): TurnBudgetItem => ({ kind: 'turn-budget', id: 'tb1', action: 'paused', spentCny: 0.041, budgetCny: 0.04, limitCny: 0.04, continued: 0, ...o })
const html = (it: TurnBudgetItem) => renderToStaticMarkup(createElement(TurnBudgetCard, { item: it, sessionId: 's1', onOpenUsage: () => {} }))

describe('TurnBudgetCard (INV-6c)', () => {
  it('paused: the amount against the budget, continue (another budget) and stop', () => {
    const h = html(item())
    expect(h).toContain('data-testid="turn-budget-card"')
    expect(h).toContain('¥0.041')
    expect(h).toContain('Continue (up to another ¥0.040)')
    expect(h).toContain('Stop here')
    expect(h).toContain('nothing more is spent until you answer')
    expect(h).not.toContain('continued 1')
    expect(html(item({ continued: 2 }))).toContain('(continued 2× already)')
  })
  it('answered or ended: one line, no buttons', () => {
    for (const [action, text] of [
      ['continued', 'Went on past the per-turn budget'],
      ['stopped', 'Stopped at the per-turn budget'],
      ['ended', 'the turn ended before you answered'],
    ] as const) {
      const h = html(item({ action }))
      expect(h).toContain('data-testid="turn-budget-note"')
      expect(h).toContain(text)
      expect(h).not.toContain('turn-budget-continue')
    }
  })
  it('zh', () => {
    setLangPref('zh-CN')
    const h = html(item())
    expect(h).toContain('已到每轮预算，已暂停')
    expect(h).toContain('继续（最多再花 ¥0.040）')
    expect(h).toContain('到此为止')
  })
})
