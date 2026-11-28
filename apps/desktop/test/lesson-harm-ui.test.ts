// BL-197: the desktop shows the evidence of harm behind lessons (BL-196) — harm chips, why a lesson was retired,
// the auto-retire switch, a reason on Retire and the chat row after a turn retired lessons.
import { applyEvent, emptyState, type ExperienceRetiredItem } from '@ode/client'
import type { ExperienceEntry } from '@ode/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { autoRetireNote, harmInfo, historyLabel, retiredLines, retiredWhy, retireReason, RETIRE_REASON_MAX, undoHint } from '../src/renderer/src/lib/experience'

afterEach(() => _resetLocale({ pref: 'en' }))

const e = (extra: Partial<ExperienceEntry> = {}): ExperienceEntry =>
  ({
    id: 'exp_1',
    kind: 'rule',
    title: 'Rebuild twice',
    text: 'Always rebuild twice.',
    scope: 'user',
    status: 'active',
    runs: 2,
    ready: false,
    evidence: [],
    uses: { count: 0, sessions: [] },
    history: [],
    canUndo: false,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    ...extra,
  }) as ExperienceEntry
const out = (failed: number, ok: number, extra: Partial<NonNullable<ExperienceEntry['outcomes']>> = {}) => ({ failed, ok, loop: failed, maxSteps: 0, harmful: false, ...extra })

describe('harmInfo', () => {
  it('says nothing without outcomes or for lessons that are not in use', () => {
    expect(harmInfo(e())).toBeUndefined()
    expect(harmInfo(e({ outcomes: out(0, 0) }))).toBeUndefined()
    expect(harmInfo(e({ status: 'retired', outcomes: out(3, 0) }))).toBeUndefined()
    expect(harmInfo(e({ status: 'candidate', outcomes: out(3, 0) }))).toBeUndefined()
  })
  it('counts good chats when none got stuck', () => {
    const h = harmInfo(e({ outcomes: out(0, 3) }))!
    expect(h.tone).toBe('ok')
    expect(h.label).toBe('3 chats ended well')
    expect(harmInfo(e({ outcomes: out(0, 1) }))!.label).toBe('1 chat ended well')
  })
  it('watches, warns one before the rule, then marks harmful', () => {
    expect(harmInfo(e({ outcomes: out(1, 3) }))!.tone).toBe('watch')
    const close = harmInfo(e({ outcomes: out(2, 0) }))!
    expect(close.tone).toBe('close')
    expect(close.label).toBe('2 of 2 chats got stuck · one more retires it')
    expect(close.title).toContain('2 loops')
    expect(close.title).toContain('Retired automatically once 3 chats')
    expect(harmInfo(e({ outcomes: out(3, 1) }))!.tone).toBe('harmful')
    expect(harmInfo(e({ outcomes: out(1, 5, { harmful: true }) }))!.tone).toBe('harmful')
  })
  it('never says "one more retires it" when auto-retire is off or for skills', () => {
    const off = harmInfo(e({ outcomes: out(2, 0) }), undefined, false)!
    expect(off.tone).toBe('watch')
    expect(off.title).toContain('Retiring automatically is off.')
    const skill = harmInfo(e({ kind: 'skill', outcomes: out(2, 0) }))!
    expect(skill.tone).toBe('watch')
    expect(skill.title).toContain('Skills are never retired automatically.')
  })
  it('follows the server rule', () => {
    expect(harmInfo(e({ outcomes: out(4, 0) }), { minFails: 5, ratio: 2 })!.tone).toBe('close')
    expect(harmInfo(e({ outcomes: out(3, 2) }), { minFails: 3, ratio: 2 })!.tone).toBe('close')
    expect(harmInfo(e({ outcomes: out(2, 3) }), { minFails: 3, ratio: 2 })!.tone).toBe('watch')
  })
  it('reads in Chinese', () => {
    _resetLocale({ pref: 'zh-CN' })
    expect(harmInfo(e({ outcomes: out(2, 0) }))!.label).toBe('2 个对话中 2 个卡住 · 再卡一次就停用')
  })
})

describe('retiredWhy', () => {
  it('is only for retired lessons', () => expect(retiredWhy(e())).toBeUndefined())
  it('explains automatic retires with the counts', () => {
    const w = retiredWhy(e({ status: 'retired', retired: { at: 'x', by: 'agent', reason: 'stuck', auto: { failed: 3, ok: 1 } } }))!
    expect(w.by).toBe('auto')
    expect(w.text).toBe('Retired automatically: 3 of 4 chats that used it got stuck (a loop or out of steps).')
    expect(w.toldAgent).toBe(true)
  })
  it('quotes the user’s reason and says the agent is told', () => {
    const w = retiredWhy(e({ status: 'retired', retired: { at: 'x', by: 'user', reason: 'We moved CI to pnpm' } }))!
    expect(w).toEqual({ by: 'user', text: 'You retired it: “We moved CI to pnpm”', toldAgent: true })
    expect(retiredWhy(e({ status: 'retired', retired: { at: 'x', by: 'user' } }))!.text).toBe('Retired by you (no reason given).')
    expect(retiredWhy(e({ status: 'retired' }))!.text).toBe('Retired by you.')
  })
  it('skills are not told to the agent', () => {
    expect(retiredWhy(e({ kind: 'skill', status: 'retired', retired: { at: 'x', by: 'user', reason: 'old' } }))!.toldAgent).toBe(false)
  })
  it('the agent’s own retire', () => {
    expect(retiredWhy(e({ status: 'retired', retired: { at: 'x', by: 'agent', reason: 'wrong' } }))!.text).toBe('Retired by the agent: “wrong”')
  })
})

describe('auto-retire switch and the reason box', () => {
  it('describes on and off', () => {
    expect(autoRetireNote({ autoRetire: true, harm: { minFails: 3, ratio: 2 } })).toContain('When 3 chats')
    expect(autoRetireNote({ autoRetire: false, harm: { minFails: 3, ratio: 2 } })).toMatch(/^Off:/)
  })
  it('trims, folds whitespace and caps the reason', () => {
    expect(retireReason('   ')).toBeUndefined()
    expect(retireReason('  we  moved\nCI ')).toBe('we moved CI')
    expect(retireReason('x'.repeat(500))!.length).toBe(RETIRE_REASON_MAX)
  })
  it('history and undo name automatic retires', () => {
    expect(historyLabel({ action: 'retired', by: 'agent', auto: { failed: 3, ok: 0 } })).toBe('Retired automatically')
    expect(historyLabel({ action: 'retired', by: 'user' })).toBe('Retired by you')
    expect(undoHint({ canUndo: true, history: [{ at: 'x', action: 'retired', by: 'agent', auto: { failed: 3, ok: 0 } }] as ExperienceEntry['history'] })).toBe(
      'Undo the automatic retire (use it again)',
    )
  })
})

describe('the chat row after lessons were retired', () => {
  const items: ExperienceRetiredItem[] = [
    { id: 'exp_1', kind: 'rule', title: 'Rebuild twice', failed: 3, ok: 1, reason: 'stuck' },
    { id: 'exp_2', kind: 'rule', title: 'Gone', failed: 3, ok: 0, reason: 'stuck' },
  ]
  it('the reducer adds one row per event and skips empty ones', () => {
    let s = emptyState()
    s = applyEvent(s, { type: 'experience.retired', items: [] } as never)
    expect(s.items).toHaveLength(0)
    s = applyEvent(s, { type: 'experience.retired', items } as never)
    expect(s.items).toHaveLength(1)
    expect(s.items[0]).toMatchObject({ kind: 'experience-retired', items })
  })
  it('follows the store: still retired, back in use, deleted', () => {
    expect(retiredLines(items).map((l) => [l.state, l.canUndo, l.label])).toEqual([
      ['retired', true, '3 of 4 chats with it got stuck'],
      ['retired', true, '3 of 3 chats with it got stuck'],
    ])
    const live = { items: [e({ status: 'retired', canUndo: true })] }
    expect(retiredLines(items, live).map((l) => l.state)).toEqual(['retired', 'gone'])
    expect(retiredLines(items, { items: [e({ status: 'active' })] })[0]).toMatchObject({ state: 'back', canUndo: false })
  })
})

describe('wiring', () => {
  const ui = readFileSync(join(__dirname, '../src/renderer/src/ui/Experience.tsx'), 'utf8')
  const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
  const chatItems = readFileSync(join(__dirname, '../src/renderer/src/ui/app-chat-items.tsx'), 'utf8')
  const css = readFileSync(join(__dirname, '../src/renderer/src/styles.css'), 'utf8')
  it('the page sends the reason and has the switch', () => {
    expect(ui).toContain('client.retireExperience(e.id, ')
    expect(ui).toContain('setExperienceAutoRetire')
    expect(ui).toContain('maxLength={RETIRE_REASON_MAX}')
  })
  it('the transcript renders the row with Undo', () => {
    expect(app + chatItems).toContain("case 'experience-retired'")
    expect(app).toContain('rollbackExperience')
  })
  it('styles use tokens and support forced colors', () => {
    const block = css.slice(css.indexOf('BL-197'))
    expect(block).toContain('.exp-harm.harmful')
    expect(block).toContain('forced-colors')
    expect(block).not.toMatch(/#[0-9a-f]{3,6}\b/i)
  })
})
