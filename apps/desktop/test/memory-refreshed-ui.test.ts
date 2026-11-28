// @vitest-environment jsdom
// BL-201: the chat row when saved memories change while the agent works, and the hint wording that
// now says changes reach a chat from its next step, not only from the next message.
import { applyEvent, emptyState, foldMemoryRefreshed, type MemoryRefreshedItem } from '@ode/client'
import type { MemoryResponse } from '@ode/server'
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { memoryRefreshedFoot, memoryRefreshedHead, memoryRefreshedLines, memoryRefreshKey, undoForgetsThis } from '../src/renderer/src/lib/memory'
import { MemoryRefreshedNote } from '../src/renderer/src/ui/Memory'

afterEach(() => _resetLocale({ pref: 'en' }))

const NOW = Date.parse('2026-10-31T20:00:00Z')
const it_ = (id: string, text: string, change: MemoryRefreshedItem['change'], scope: 'user' | 'project' = 'user'): MemoryRefreshedItem => ({ id, text, scope, change })
const live = (...m: Array<[string, string]>) => ({ memories: m.map(([id, text]) => ({ id, text, scope: 'user' })) }) as unknown as MemoryResponse
const forgetUndo = (texts: string[], expiresAt = '2026-10-31T20:05:00Z') => ({ kind: 'forget' as const, preview: texts, expiresAt })

describe('folding memory changes into one row', () => {
  it('the latest change wins; added-then-forgotten cancels; added-then-edited stays added with the new text', () => {
    expect(foldMemoryRefreshed([it_('m1', 'a', 'edited')], [it_('m1', 'a', 'forgotten')])).toEqual([it_('m1', 'a', 'forgotten')])
    expect(foldMemoryRefreshed([it_('m1', 'a', 'added')], [it_('m1', 'a', 'forgotten')])).toEqual([])
    expect(foldMemoryRefreshed([it_('m1', 'a', 'added')], [it_('m1', 'b', 'edited')])).toEqual([it_('m1', 'b', 'added')])
    expect(foldMemoryRefreshed([it_('m1', 'a', 'added')], [it_('m2', 'c', 'added')]).map((x) => x.id)).toEqual(['m1', 'm2'])
  })
  it('the reducer adds one row, folds back-to-back events into it and drops it when everything cancels', () => {
    let s = emptyState()
    s = applyEvent(s, { type: 'memory.refreshed', items: [] } as never)
    expect(s.items).toHaveLength(0)
    s = applyEvent(s, { type: 'memory.refreshed', items: [it_('m1', 'Use pnpm', 'added')] } as never)
    s = applyEvent(s, { type: 'memory.refreshed', items: [it_('m2', 'Keep replies short', 'forgotten', 'project')] } as never)
    expect(s.items).toHaveLength(1)
    expect(s.items[0]).toMatchObject({ kind: 'memory-refreshed', items: [{ id: 'm1' }, { id: 'm2' }] })
    s = applyEvent(s, { type: 'memory.refreshed', items: [it_('m1', 'Use pnpm', 'forgotten'), it_('m2', 'Keep replies short', 'added', 'project')] } as never)
    expect(s.items).toHaveLength(1)
    expect((s.items[0] as any).items).toEqual([it_('m2', 'Keep replies short', 'added', 'project')])
    s = applyEvent(s, { type: 'memory.refreshed', items: [it_('m2', 'x', 'removed')] } as never)
    expect(s.items).toHaveLength(0)
  })
  it('a lessons row in between starts a new memory row; the key changes with the rows', () => {
    let s = emptyState()
    s = applyEvent(s, { type: 'memory.refreshed', items: [it_('m1', 'a', 'added')] } as never)
    const k1 = memoryRefreshKey(s.items)
    s = applyEvent(s, { type: 'experience.refreshed', items: [{ id: 'exp_1', title: 'x', change: 'approved' }] } as never)
    expect(memoryRefreshKey(s.items)).toBe(k1)
    s = applyEvent(s, { type: 'memory.refreshed', items: [it_('m1', 'a', 'edited')] } as never)
    expect(s.items.map((x) => x.kind)).toEqual(['memory-refreshed', 'experience-refreshed', 'memory-refreshed'])
    expect(memoryRefreshKey(s.items)).not.toBe(k1)
    expect(memoryRefreshKey([])).toBe('')
  })
})

describe('the row lines', () => {
  it('labels each change and where it applies', () => {
    const l = memoryRefreshedLines([it_('m1', 'Use pnpm', 'added'), it_('m2', 'Short replies', 'edited', 'project'), it_('m3', 'Old', 'forgotten'), it_('m4', 'Shop only', 'removed', 'project')])
    expect(l.map((x) => [x.label, x.tone, x.scopeLabel])).toEqual([
      ['Now remembers it', 'on', 'Everywhere'],
      ['Uses the edited memory', 'edit', 'This project'],
      ['Forgot it (you deleted it)', 'off', 'Everywhere'],
      ['Stopped using it (no longer applies here)', 'off', 'This project'],
    ])
    expect(l.every((x) => !x.since && !x.canUndo)).toBe(true)
  })
  it('follows the store: forgotten since, back (undone), edited again since', () => {
    const items = [it_('m1', 'Use pnpm', 'added'), it_('m2', 'Old', 'forgotten'), it_('m3', 'Short replies', 'edited')]
    const l = memoryRefreshedLines(items, live(['m2', 'Old'], ['m3', 'Very short replies']))
    expect(l.map((x) => x.since)).toEqual(['gone', 'back', 'changed'])
    expect(l.map((x) => x.sinceLabel)).toEqual(['Forgotten since', 'Back (undone)', 'Edited again since'])
    expect(l[2].text).toBe('Very short replies')
    // a cut (…) text still matches the full memory
    expect(memoryRefreshedLines([it_('m1', 'Use pnpm…', 'added')], live(['m1', 'Use pnpm, never npm']))[0].since).toBeUndefined()
  })
  it('offers Undo only for a forget that is still the last change that can be taken back', () => {
    const items = [it_('m2', 'Keep replies short', 'forgotten')]
    expect(memoryRefreshedLines(items, live(), forgetUndo(['Keep replies short']), NOW)[0].canUndo).toBe(true)
    expect(memoryRefreshedLines(items, live(), forgetUndo(['Something else']), NOW)[0].canUndo).toBe(false)
    expect(memoryRefreshedLines(items, live(), forgetUndo(['Keep replies short'], '2026-10-31T19:00:00Z'), NOW)[0].canUndo).toBe(false)
    expect(memoryRefreshedLines(items, live(), { kind: 'edit', preview: ['Keep replies short'], expiresAt: '2026-10-31T20:05:00Z' }, NOW)[0].canUndo).toBe(false)
    expect(memoryRefreshedLines(items, live(['m2', 'Keep replies short']), forgetUndo(['Keep replies short']), NOW)[0].canUndo).toBe(false)
    expect(undoForgetsThis('Keep replies short', forgetUndo(['Keep replies sho…']), NOW)).toBe(true)
    expect(undoForgetsThis('', forgetUndo(['x']), NOW)).toBe(false)
  })
  it('heading and foot', () => {
    expect(memoryRefreshedHead(1)).toBe('Memory changed while the agent worked')
    expect(memoryRefreshedHead(3)).toBe('Memories changed while the agent worked')
    expect(memoryRefreshedFoot()).toMatch(/next step; it didn’t wait for the next message/)
  })
})

describe('the desktop row', () => {
  it('renders the lines, scope, tags and the Review memories link', () => {
    const h = renderToStaticMarkup(createElement(MemoryRefreshedNote, { items: [it_('m1', 'Use pnpm', 'added'), it_('m2', 'Old', 'forgotten', 'project')], data: live(['m1', 'Use pnpm']), onChanged() {}, onOpen() {} }))
    expect(h).toContain('mem-refreshed-note')
    expect(h).toContain('Memories changed while the agent worked')
    expect(h).toContain('data-change="added"')
    expect(h).toContain('Forgot it (you deleted it)')
    expect(h).toContain('This project')
    expect(h).toContain('Review memories')
    expect(h).not.toContain('mem-refreshed-undo')
  })
  it('speaks Chinese', () => {
    _resetLocale({ pref: 'zh-CN' })
    const h = renderToStaticMarkup(createElement(MemoryRefreshedNote, { items: [it_('m1', 'Use pnpm', 'edited')], onChanged() {}, onOpen() {} }))
    expect(h).toContain('智能体工作时记忆有变化')
    expect(h).toContain('改用修改后的记忆')
    for (const k of ['Now remembers it', 'Forgot it (you deleted it)', 'Stopped using it (no longer applies here)', 'Forgotten since', 'Back (undone)', 'Edited again since', 'Remember it again (undo the forget)', 'Back: the agent uses it again from its next step.', 'The agent switched to your memories as they are now from its next step; it didn’t wait for the next message.']) expect(ZH_CN[k], k).toBeTruthy()
  })
})

describe('hint wording: changes reach a chat from its next step', () => {
  const read = (p: string) => fs.readFileSync(path.resolve(import.meta.dirname, '..', p), 'utf8')
  it('the desktop no longer says memories and lessons wait for the next message', () => {
    const files = ['src/renderer/src/ui/Memory.tsx', 'src/renderer/src/ui/Experience.tsx', 'src/renderer/src/App.tsx']
    const all = files.map(read).join('\n')
    expect(all).not.toMatch(/Chats pick (it|them) up from their next message|New chats use it from their next message|picks up changes from its next message|sees it from the next message|follows it from the next message|follows approved lessons from the next message|Lesson back in use from the next message/)
    expect(ZH_CN['Remembered. Chats use it from their next step, even mid-task.']).toBeTruthy()
    expect(ZH_CN['Lesson approved. Chats follow it from their next step, even mid-task.']).toBeTruthy()
  })
})

