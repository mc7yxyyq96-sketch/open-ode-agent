// @vitest-environment jsdom
// BL-199: the desktop side of BL-198 — a reason box on Delete, why each deleted lesson was deleted (+ add / edit /
// remove a reason), and the chat row when the lessons change while the agent works.
import { applyEvent, emptyState, type ExperienceRefreshedItem } from '@ode/client'
import type { ExperienceEntry, ExperienceResponse, ExperienceTombstoneEntry } from '@ode/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { deletedNote, deleteReasonHint, experienceRefreshKey, refreshedHead, refreshedLines, tombstoneReasonNote, tombstoneWhy } from '../src/renderer/src/lib/experience'
import { ExperiencePanel, ExperienceRefreshedNote } from '../src/renderer/src/ui/Experience'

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
const tomb = (extra: Partial<ExperienceTombstoneEntry> = {}): ExperienceTombstoneEntry => ({ id: 'exp_t', kind: 'rule', title: 'Run yarn first', scope: 'user', deletedAt: '2026-10-30T00:00:00Z', ...extra })

describe('the reason box on Delete', () => {
  it('a retired lesson keeps its retire reason when the box is left empty', () => {
    const h = deleteReasonHint(e({ status: 'retired', retired: { by: 'user', reason: 'we moved CI' } }))
    expect(h.carried).toBe('we moved CI')
    expect(h.placeholder).toBe('Leave empty to keep the retire reason')
    expect(h.hint).toContain('“we moved CI”')
    const fresh = deleteReasonHint(e())
    expect(fresh.carried).toBeUndefined()
    expect(fresh.hint).toContain('shown to the agent')
    expect(deleteReasonHint(e({ kind: 'skill' })).hint).toBe('Kept with the deleted lesson.')
  })
  it('the note after Delete says whether the agent is told why', () => {
    expect(deletedNote({ skillKept: true }, false)).toContain('skill file')
    expect(deletedNote({ tombstone: { kind: 'rule', reason: 'x' } }, true)).toBe('Deleted. The agent is told why, so it won’t bring it back.')
    expect(deletedNote({ tombstone: { kind: 'rule', reason: 'x' } }, false)).toBe('Deleted. The agent is still told why it was retired.')
    expect(deletedNote({ tombstone: { kind: 'rule' } }, false)).toContain('Restore it')
    expect(deletedNote({ tombstone: { kind: 'skill', reason: 'x' } }, true)).toContain('Restore it')
  })
})

describe('why a deleted lesson was deleted', () => {
  it('no reason, your reason, a carried-over automatic one', () => {
    expect(tombstoneWhy(tomb())).toMatchObject({ by: 'none', toldAgent: false, action: 'Add a reason' })
    expect(tombstoneWhy(tomb()).text).toContain('only knows it’s gone')
    expect(tombstoneWhy(tomb({ reason: 'pnpm now', reasonBy: 'user' }))).toMatchObject({ by: 'user', text: 'You deleted it: “pnpm now”', toldAgent: true, action: 'Edit reason' })
    expect(tombstoneWhy(tomb({ reason: '3 of 3 stuck', reasonBy: 'agent' }))).toMatchObject({ by: 'agent', toldAgent: true, action: 'Write your own reason' })
    expect(tombstoneWhy(tomb({ kind: 'skill', reason: 'old', reasonBy: 'user' })).toldAgent).toBe(false)
  })
  it('notes after saving or removing a reason', () => {
    expect(tombstoneReasonNote('rule', 'x')).toBe('Reason saved. The agent is told why.')
    expect(tombstoneReasonNote('rule', undefined)).toContain('no longer')
    expect(tombstoneReasonNote('skill', 'x')).toBe('Reason saved.')
  })
})

describe('the chat row when lessons change mid-turn', () => {
  const items: ExperienceRefreshedItem[] = [
    { id: 'exp_1', title: 'Rebuild twice', change: 'retired' },
    { id: 'exp_2', title: 'Cite lines', change: 'approved' },
  ]
  it('the reducer adds a row, folds back-to-back changes and skips empty events', () => {
    let s = emptyState()
    s = applyEvent(s, { type: 'experience.refreshed', items: [] } as never)
    expect(s.items).toHaveLength(0)
    s = applyEvent(s, { type: 'experience.refreshed', items } as never)
    expect(s.items).toHaveLength(1)
    s = applyEvent(s, { type: 'experience.refreshed', items: [{ id: 'exp_1', title: 'Rebuild twice', change: 'deleted' }] } as never)
    expect(s.items).toHaveLength(1)
    expect(s.items[0]).toMatchObject({ kind: 'experience-refreshed', items: [items[1], { id: 'exp_1', change: 'deleted' }] })
    s = applyEvent(s, { type: 'experience.retired', items: [{ id: 'exp_9', kind: 'rule', title: 'x', failed: 3, ok: 0, reason: 'r' }] } as never)
    s = applyEvent(s, { type: 'experience.refreshed', items } as never)
    expect(s.items.map((i) => i.kind)).toEqual(['experience-refreshed', 'experience-retired', 'experience-refreshed'])
  })
  it('lines: tone, label, Undo only while still retired and undoable', () => {
    expect(refreshedLines(items).map((l) => [l.tone, l.label, l.canUndo])).toEqual([
      ['off', 'Stopped following it (retired)', false],
      ['on', 'Now follows it (approved)', false],
    ])
    expect(refreshedLines(items, { items: [e({ status: 'retired', canUndo: true })] })[0]!.canUndo).toBe(true)
    expect(refreshedLines(items, { items: [e({ status: 'active', canUndo: true })] })[0]!.canUndo).toBe(false)
    expect(refreshedLines([{ id: 'x', title: 'x', change: 'edited' }])[0]!.tone).toBe('edit')
    expect(refreshedHead(1)).toBe('Lesson changed while the agent worked')
    expect(refreshedHead(2)).toBe('Lessons changed while the agent worked')
  })
  it('the refresh key changes with each new change (the app re-reads lessons)', () => {
    expect(experienceRefreshKey([{ kind: 'text', id: 'a' }])).toBe('')
    const a = experienceRefreshKey([{ kind: 'experience-refreshed', id: 'r1', items }])
    const b = experienceRefreshKey([{ kind: 'experience-refreshed', id: 'r1', items: [items[1]!, { ...items[0]!, change: 'deleted' }] }])
    expect(a).not.toBe('')
    expect(a).not.toBe(b)
  })
  it('renders the row with Undo and the review link', () => {
    const data = { items: [e({ status: 'retired', canUndo: true })] } as ExperienceResponse
    const html = renderToStaticMarkup(createElement(ExperienceRefreshedNote, { items, data, onUndo: async () => {}, onOpen: () => {} }))
    expect(html).toContain('exp-refreshed-note')
    expect(html).toContain('Lessons changed while the agent worked')
    expect(html).toContain('data-change="retired"')
    expect(html).toContain('exp-retired-undo')
    expect(html).toContain('Review lessons')
  })
})

describe('the Experience page (DOM)', () => {
  const setInput = (el: HTMLInputElement, v: string) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  it('Delete sends the reason; a deleted row adds, edits and removes one', async () => {
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    const calls: unknown[][] = []
    let tombs: ExperienceTombstoneEntry[] = [tomb(), tomb({ id: 'exp_u', title: 'Use camelCase', reason: 'snake_case now', reasonBy: 'user' })]
    const client = {
      experience: async () => ({ enabled: true, autoRetire: true, harm: { minFails: 3, ratio: 2 }, memoryEnabled: true, minRuns: 2, items: [e()], tombstones: tombs, file: '/h/.ode/experience.json' }),
      deleteExperience: async (id: string, reason?: string) => (calls.push(['delete', id, reason]), { ok: true, skillKept: false, tombstone: tomb({ id, reason, reasonBy: 'user' }) }),
      setExperienceTombstoneReason: async (id: string, reason: string | null) => {
        calls.push(['reason', id, reason])
        tombs = tombs.map((x) => (x.id === id ? { ...x, reason: reason ?? undefined, reasonBy: reason ? 'user' : undefined } : x))
        return { tombstone: tombs.find((x) => x.id === id) }
      },
    }
    const notes: string[] = []
    const el = document.createElement('div')
    document.body.appendChild(el)
    const root = createRoot(el)
    await act(async () => root.render(createElement(ExperiencePanel, { client: client as never, cwd: '/w', onNote: (n: string) => void notes.push(n), onMemoryTab: () => {} })))
    await act(async () => {})
    // deleted rows say why (or that there is no reason)
    const none = el.querySelector('.exp-item.tomb[data-id="exp_t"] .exp-tomb-why')!
    expect(none.getAttribute('data-by')).toBe('none')
    expect(el.querySelector('.exp-item.tomb[data-id="exp_u"] .exp-tomb-why')!.textContent).toContain('You deleted it: “snake_case now”')
    expect(el.querySelector('.exp-item.tomb[data-id="exp_u"] .exp-why-told')).toBeTruthy()
    // Delete → reason box → submit
    await act(async () => (el.querySelector('.exp-item[data-id="exp_1"] .exp-actions .icon-btn.danger') as HTMLButtonElement).click())
    const input = el.querySelector('.exp-delete-reason input') as HTMLInputElement
    expect(input).toBeTruthy()
    await act(async () => setInput(input, '  too   noisy '))
    await act(async () => (el.querySelector('.exp-delete-reason') as HTMLFormElement).requestSubmit())
    expect(calls[0]).toEqual(['delete', 'exp_1', 'too noisy'])
    expect(notes.at(-1)).toBe('Deleted. The agent is told why, so it won’t bring it back.')
    // Add a reason on the row without one
    await act(async () => (el.querySelector('.exp-item.tomb[data-id="exp_t"] .exp-tomb-reason-btn') as HTMLButtonElement).click())
    const tin = el.querySelector('.exp-item.tomb[data-id="exp_t"] .exp-tomb-reason input') as HTMLInputElement
    expect((el.querySelector('.exp-item.tomb[data-id="exp_t"] .exp-tomb-reason .btn.primary') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => setInput(tin, 'we use pnpm'))
    await act(async () => (el.querySelector('.exp-item.tomb[data-id="exp_t"] .exp-tomb-reason') as HTMLFormElement).requestSubmit())
    expect(calls.at(-1)).toEqual(['reason', 'exp_t', 'we use pnpm'])
    expect(el.querySelector('.exp-item.tomb[data-id="exp_t"] .exp-tomb-reason')).toBeNull()
    expect(el.querySelector('.exp-item.tomb[data-id="exp_t"] .exp-tomb-why')!.textContent).toContain('“we use pnpm”')
    // Edit reason → Remove reason
    await act(async () => (el.querySelector('.exp-item.tomb[data-id="exp_u"] .exp-tomb-reason-btn') as HTMLButtonElement).click())
    expect((el.querySelector('.exp-item.tomb[data-id="exp_u"] .exp-tomb-reason input') as HTMLInputElement).value).toBe('snake_case now')
    await act(async () => (el.querySelector('.exp-item.tomb[data-id="exp_u"] .exp-tomb-clear') as HTMLButtonElement).click())
    expect(calls.at(-1)).toEqual(['reason', 'exp_u', null])
    expect(el.querySelector('.exp-item.tomb[data-id="exp_u"] .exp-tomb-why')!.getAttribute('data-by')).toBe('none')
    await act(async () => root.unmount())
  })
})

describe('wiring, zh and styles', () => {
  const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
  const chatItems = readFileSync(join(__dirname, '../src/renderer/src/ui/app-chat-items.tsx'), 'utf8')
  const css = readFileSync(join(__dirname, '../src/renderer/src/styles.css'), 'utf8')
  it('the transcript renders the row and re-reads lessons', () => {
    expect(app + chatItems).toContain("case 'experience-refreshed'")
    expect(app).toContain('experienceRefreshKey(state.items)')
  })
  it('zh for every new string', () => {
    const keys = [
      'Leave empty to keep the retire reason',
      'Left empty, the agent is still told why it was retired: “{reason}”',
      'Kept with the deleted lesson.',
      'e.g. our API returns snake_case now',
      'A reason is shown to the agent so it knows why, not just that it’s gone.',
      'Deleted. The agent is told why, so it won’t bring it back.',
      'Deleted. The agent is still told why it was retired.',
      'No reason: the agent only knows it’s gone.',
      'No reason given.',
      'Add a reason',
      'Retired automatically before it was deleted: “{reason}”',
      'You deleted it: “{reason}”',
      'Write your own reason',
      'Edit reason',
      'Reason removed. The agent no longer gets told about it.',
      'Reason removed.',
      'Reason saved. The agent is told why.',
      'Reason saved.',
      'Stopped following it (retired)',
      'Stopped following it (deleted)',
      'Stopped following it (no longer applies here)',
      'Follows the edited text',
      'Now follows it (approved)',
      'Lesson changed while the agent worked',
      'Lessons changed while the agent worked',
      'Why delete it? (optional)',
      'Why was it deleted?',
      'Up to 5 deleted or retired rules with a reason are listed for the agent as “do not follow”.',
      'Remove reason',
      'Save reason',
      'Use it again (undo the retire)',
      'The agent switched to your lessons as they are now from its next step; it didn’t wait for the next message.',
    ]
    for (const k of keys) expect(ZH_CN[k], k).toBeTruthy()
    _resetLocale({ pref: 'zh-CN' })
    expect(tombstoneWhy(tomb()).action).toBe('补充原因')
    expect(refreshedLines([{ id: 'x', title: 'x', change: 'retired' }])[0]!.label).toBe('不再遵循（已停用）')
  })
  it('styles use tokens and support forced colors', () => {
    const block = css.slice(css.indexOf('BL-199'))
    expect(block).toContain('.exp-refreshed-note')
    expect(block).toContain('forced-colors')
    expect(block).not.toMatch(/#[0-9a-f]{3,6}\b/i)
  })
})

describe('the carried-over automatic reason', () => {
  it('does not repeat “Retired automatically”', () => {
    const w = tombstoneWhy(tomb({ reason: 'Retired automatically: 3 of 3 chats that used it got stuck in a loop or ran out of steps.', reasonBy: 'agent' }))
    expect(w.text).toBe('Retired automatically before it was deleted: “3 of 3 chats that used it got stuck in a loop or ran out of steps.”')
  })
})
