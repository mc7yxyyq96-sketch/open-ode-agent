import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanSpendLimit, saveSpendLimit, TurnBudget, turnBudgetText } from '../src'

describe('INV-6c TurnBudget', () => {
  it('asks once the spend reaches the budget, and again one budget later after continue', () => {
    const b = new TurnBudget(0.5)
    expect(b.off).toBe(false)
    b.add(0.2)
    expect(b.check()).toBeUndefined()
    b.add(undefined) // unpriced calls add nothing
    b.add(0.31)
    expect(b.check()).toEqual({ spentCny: 0.51, budgetCny: 0.5, limitCny: 0.5, continued: 0 })
    b.allowMore()
    expect(b.check()).toBeUndefined()
    b.add(0.49)
    expect(b.check()).toBeUndefined()
    b.add(0.02)
    expect(b.check()).toMatchObject({ limitCny: 1.01, continued: 1 })
  })
  it('a budget of 0 / NaN never asks', () => {
    for (const v of [0, Number.NaN, -1]) {
      const b = new TurnBudget(v)
      b.add(100)
      expect(b.off).toBe(true)
      expect(b.check()).toBeUndefined()
    }
  })
  it('text for the terminal / API', () => {
    const a = { spentCny: 0.512, budgetCny: 0.5, limitCny: 0.5, continued: 0 }
    expect(turnBudgetText(a, 'paused')).toBe('Paused: this turn has spent ¥0.512 of the ¥0.5 per-turn budget. Continue or stop?')
    expect(turnBudgetText(a, 'stopped')).toMatch(/^Stopped:/)
    expect(turnBudgetText(a, 'continued')).toMatch(/asks again after another ¥0.5/)
  })
  it('settings: turnCny is kept only as a positive number; save rounds it and 0 / null removes it', () => {
    expect(cleanSpendLimit({ turnCny: 0.3 })).toEqual({ turnCny: 0.3 })
    expect(cleanSpendLimit({ turnCny: 0 })).toBeUndefined()
    expect(cleanSpendLimit({ turnCny: '1' })).toBeUndefined()
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'turn-budget-')), 'settings.json')
    expect(saveSpendLimit(file, { turnCny: 0.12345, hardStop: true })).toEqual({ hardStop: true, turnCny: 0.123 })
    expect(saveSpendLimit(file, { turnCny: null })).toEqual({ hardStop: true })
    expect(() => saveSpendLimit(file, { turnCny: -2 })).toThrow(/turnCny/)
  })
})
