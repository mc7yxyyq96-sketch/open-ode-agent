// BL-154: remove from the bell with Undo — drag a row left with the mouse, Delete key, × on Activity rows,
// "Clear read" / "Clear" behind one Undo, Ctrl+Z, the removal is made only after the Undo bar runs out (or the bell closes)
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import type { ScheduleResult } from '@ode/server'
import { Inbox } from '../src/renderer/src/ui/Inbox'
import { DEFAULT_NOTIFY, type InboxItem } from '../src/renderer/src/lib/notify'
import { UNDO_MS, focusAfter, quote, swipeAxis, swipeOffset, swipeOutcome, swipeThreshold, withoutPending } from '../src/renderer/src/lib/swipe-remove'
import { setLangPref, translate } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).requestAnimationFrame = (f: () => void) => setTimeout(f, 0) // jsdom's never fires without pretendToBeVisual
;(globalThis as any).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') }
afterEach(() => (vi.useRealTimers(), setLangPref('en'), (document.body.innerHTML = '')))

const at = (h: number) => new Date(Date.now() - h * 3600_000).toISOString()
const r = (id: string, h: number, o: Partial<ScheduleResult> = {}): ScheduleResult => ({
  id, taskId: 'ci', taskName: 'CI watch', runId: `run-${id}`, cwd: '/w/shop', at: at(h), status: 'done', headline: `Headline ${id}`, body: '', notified: true, read: true, ...o,
})
const results = () => [r('a', 0.1, { read: false }), r('b', 1), r('c', 2), r('d', 3)]
const item = (id: string, title: string): InboxItem => ({ id, sessionId: `s-${id}`, kind: 'done', title, text: 'All done', cwd: '/w/shop', at: at(0.2), read: true })
const activity = () => [item('x', 'Summarise the README'), item('y', 'List the TODOs'), item('z', 'Fix the coupon bug')]

async function mount(over: Record<string, unknown> = {}) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  const cb = { onResultsRead: vi.fn(), onResultDelete: vi.fn(), onResultsDelete: vi.fn(), onResultsClear: vi.fn(), onClose: vi.fn(), onOpen: vi.fn(), onRemove: vi.fn(), onClear: vi.fn() }
  const props = { tab: 'results', onTab() {}, items: activity(), waiting: [], settings: DEFAULT_NOTIFY, onSettings() {}, onReadAll() {}, onTest() {}, project: (c: string) => c.split('/').pop()!, results: results(), ...cb, ...over }
  // like the app: a removal that is made for real drops the rows from what the bell is given
  let list = { items: props.items as InboxItem[], results: props.results as ScheduleResult[] }
  let alive = true
  const draw = () => alive && root.render(createElement(Inbox, { ...props, ...list } as any))
  if (props.onRemove) cb.onRemove.mockImplementation((ids: string[]) => ((list = { ...list, items: list.items.filter((i) => !ids.includes(i.id)) }), queueMicrotask(draw)))
  if (props.onResultsDelete) cb.onResultsDelete.mockImplementation((ids: string[]) => ((list = { ...list, results: list.results.filter((i) => !ids.includes(i.id)) }), queueMicrotask(draw)))
  await act(async () => draw())
  const $ = (s: string) => box.querySelector(s) as HTMLElement | null
  const $$ = (s: string) => [...box.querySelectorAll(s)] as HTMLElement[]
  const click = (s: string) => act(async () => $(s)!.click())
  const clear = () => act(async () => $$('.inbox-head .queue-btn').find((b) => b.textContent === 'Clear')!.click())
  const ids = () => $$('.swipe-row').map((x) => x.dataset.swipeId)
  const pointer = (el: Element, type: string, x: number, y = 10) =>
    el.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }), { pointerId: 1 }))
  /** drag the row's body from x=300 to 300+dx in steps */
  const drag = async (id: string, dx: number, release = true) => {
    const body = $(`[data-swipe-id="${id}"] .swipe-body`)!
    body.getBoundingClientRect = () => ({ width: 360, height: 60, top: 0, left: 0, right: 360, bottom: 60, x: 0, y: 0, toJSON() {} })
    await act(async () => {
      pointer(body, 'pointerdown', 300)
      for (let i = 1; i <= 5; i++) pointer(body, 'pointermove', 300 + (dx * i) / 5)
    })
    const row = $(`[data-swipe-id="${id}"]`)!
    const state = { dragging: row.classList.contains('dragging'), armed: row.classList.contains('armed'), x: body.style.getPropertyValue('--swipe-x') }
    if (release) await act(async () => pointer(body, 'pointerup', 300 + dx))
    return state
  }
  const key = (el: Element, k: string, o: KeyboardEventInit = {}) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o })))
  const wait = (ms: number) => act(async () => void (await new Promise((f) => setTimeout(f, ms))))
  const unmount = () => act(async () => ((alive = false), root.unmount()))
  return { box, $, $$, click, clear, ids, drag, key, wait, unmount, cb, act, root }
}

describe('BL-154 swipe helpers', () => {
  it('axis, threshold, offset and outcome', () => {
    expect(swipeAxis(3, 2)).toBeUndefined()
    expect(swipeAxis(-12, 3)).toBe('x')
    expect(swipeAxis(4, 12)).toBe('y')
    expect(swipeAxis(10, 10)).toBe('y') // diagonal → let the list scroll
    expect(swipeThreshold(100)).toBe(64)
    expect(swipeThreshold(300)).toBe(105)
    expect(swipeThreshold(800)).toBe(120)
    expect(swipeOffset(-50)).toBe(-50)
    expect(swipeOffset(-900, 360)).toBe(-360)
    expect(swipeOffset(200)).toBe(16) // rubber band to the right
    expect(swipeOutcome(-130, 360)).toBe('remove')
    expect(swipeOutcome(-100, 360)).toBe('back')
    expect(swipeOutcome(200, 360)).toBe('back')
  })
  it('pending list, focus after, quote', () => {
    const p = { kind: 'result' as const, ids: ['b'], text: '', n: 1 }
    expect(withoutPending(results(), p, 'result').map((x) => x.id)).toEqual(['a', 'c', 'd'])
    expect(withoutPending(results(), p, 'activity').length).toBe(4)
    expect(withoutPending(results(), undefined, 'result').length).toBe(4)
    expect(focusAfter(['a', 'b', 'c'], 'b')).toBe('c')
    expect(focusAfter(['a', 'b', 'c'], 'c')).toBe('b')
    expect(focusAfter(['a'], 'a')).toBeUndefined()
    expect(quote('  CI turned\nred  ')).toBe('CI turned red')
    expect(quote('x'.repeat(60))).toHaveLength(48)
    expect(quote('x'.repeat(60)).endsWith('…')).toBe(true)
  })
})

describe('BL-154 Results: drag a card left, Undo', () => {
  it('a long drag arms the red backdrop and removes the card behind an Undo bar; Undo brings it back in place', async () => {
    const m = await mount()
    const s = await m.drag('b', -150, false)
    expect(s).toEqual({ dragging: true, armed: true, x: '-150px' })
    expect(m.$('[data-swipe-id="b"] .swipe-back')!.textContent).toContain('Remove')
    await m.act(async () => m.$('[data-swipe-id="b"] .swipe-body')!.dispatchEvent(Object.assign(new MouseEvent('pointerup', { bubbles: true, clientX: 150 }), { pointerId: 1 })))
    expect(m.$('[data-swipe-id="b"]')!.classList.contains('leaving')).toBe(true)
    await m.wait(200)
    expect(m.ids()).toEqual(['a', 'c', 'd'])
    expect(m.$('.undo-bar')!.getAttribute('role')).toBe('status')
    expect(m.$('.undo-text')!.textContent).toBe('Removed “Headline b”')
    expect(m.cb.onResultsDelete).not.toHaveBeenCalled() // nothing is told until the Undo runs out
    await m.click('.undo-bar .undo-btn')
    expect(m.ids()).toEqual(['a', 'b', 'c', 'd'])
    expect(m.$('.undo-bar')).toBeNull()
    await m.wait(5)
    expect(m.$('[data-swipe-id="b"]')!.classList.contains('flash')).toBe(true)
    expect(document.activeElement).toBe(m.$('[data-swipe-id="b"] .result-card'))
    await m.unmount()
    expect(m.cb.onResultsDelete).not.toHaveBeenCalled()
  })
  it('a short or vertical drag springs back and does not eat the next click', async () => {
    const m = await mount()
    const s = await m.drag('c', -40)
    expect(s.armed).toBe(false)
    expect(m.ids()).toContain('c')
    expect(m.$('[data-swipe-id="c"] .swipe-body')!.style.getPropertyValue('--swipe-x')).toBe('0px')
    expect(m.$('.undo-bar')).toBeNull()
    // vertical: never starts a drag
    const body = m.$('[data-swipe-id="d"] .swipe-body')!
    await m.act(async () => {
      body.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 10, button: 0 }), { pointerId: 2 }))
      body.dispatchEvent(Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX: 102, clientY: 60 }), { pointerId: 2 }))
    })
    expect(m.$('[data-swipe-id="d"]')!.classList.contains('dragging')).toBe(false)
    const open = vi.fn()
    await m.root.render(createElement(Inbox, { tab: 'results', onTab() {}, items: [], waiting: [], settings: DEFAULT_NOTIFY, onSettings() {}, onOpen() {}, onReadAll() {}, onClear() {}, onTest() {}, onClose() {}, project: (c: string) => c, results: results(), onOpenResult: open } as any))
    // a fresh press-and-release (no move) is a real click again
    const c = m.$('[data-swipe-id="c"] .swipe-body')!
    await m.act(async () => {
      c.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 10, button: 0 }), { pointerId: 3 }))
      c.dispatchEvent(Object.assign(new MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 10 }), { pointerId: 3 }))
    })
    await m.click('[data-swipe-id="c"] .result-headline')
    expect(open).toHaveBeenCalledOnce()
  })
  it('the removal is made after the Undo bar runs out, or at once when the next one starts, or when the bell closes', async () => {
    vi.useFakeTimers()
    const m = await mount()
    await m.key(m.$('[data-swipe-id="b"] .result-card')!, 'Delete')
    expect(m.ids()).toEqual(['a', 'c', 'd'])
    await m.act(async () => void vi.advanceTimersByTime(UNDO_MS - 100))
    expect(m.cb.onResultsDelete).not.toHaveBeenCalled()
    await m.act(async () => void vi.advanceTimersByTime(200))
    expect(m.cb.onResultsDelete).toHaveBeenCalledWith(['b'])
    expect(m.$('.undo-bar')).toBeNull()
    // next removal settles the earlier one
    await m.key(m.$('[data-swipe-id="c"] .result-card')!, 'Backspace')
    await m.key(m.$('[data-swipe-id="d"] .result-card')!, 'Delete')
    expect(m.cb.onResultsDelete).toHaveBeenLastCalledWith(['c'])
    // closing the bell keeps the last one removed
    await m.unmount()
    expect(m.cb.onResultsDelete).toHaveBeenLastCalledWith(['d'])
    expect(m.cb.onResultsDelete).toHaveBeenCalledTimes(3)
  })
  it('Delete moves the keyboard to the next card; the trash button and Ctrl+Z work; Delete inside the card’s own buttons too', async () => {
    const m = await mount()
    await m.key(m.$('[data-swipe-id="b"] .result-card')!, 'Delete')
    await m.wait(5)
    expect(document.activeElement).toBe(m.$('[data-swipe-id="c"] .result-card'))
    await m.key(document.body, 'z', { ctrlKey: true })
    expect(m.ids()).toEqual(['a', 'b', 'c', 'd'])
    await m.click('[data-swipe-id="d"] button[aria-label="Remove this result"]')
    expect(m.ids()).toEqual(['a', 'b', 'c'])
    await m.wait(5)
    expect(document.activeElement).toBe(m.$('[data-swipe-id="c"] .result-card')) // last card → the one before
    // modifiers don't remove
    await m.key(m.$('[data-swipe-id="a"] .result-card')!, 'Backspace', { metaKey: true })
    expect(m.ids()).toEqual(['a', 'b', 'c'])
    expect(m.$('.swipe-hint')!.textContent).toBe('Drag a card left or press Delete to remove it · you can undo')
  })
  it('"Clear read" hides every read card behind one Undo and is sent as one list', async () => {
    const m = await mount()
    await m.click('.inbox-head button[aria-label="Clear read"]')
    expect(m.ids()).toEqual(['a'])
    expect(m.$('.undo-text')!.textContent).toBe('Removed 3 read results')
    expect(m.cb.onResultsClear).not.toHaveBeenCalled()
    await m.click('.undo-bar .undo-btn')
    expect(m.ids()).toEqual(['a', 'b', 'c', 'd'])
    await m.click('.inbox-head button[aria-label="Clear read"]')
    await m.unmount()
    expect(m.cb.onResultsDelete).toHaveBeenCalledWith(['b', 'c', 'd'])
  })
  it('falls back to one delete per result when the app has no bulk delete', async () => {
    const m = await mount({ onResultsDelete: undefined })
    await m.click('.inbox-head button[aria-label="Clear read"]')
    await m.unmount()
    expect(m.cb.onResultDelete.mock.calls.map((c) => c[0])).toEqual(['b', 'c', 'd'])
  })
})

describe('BL-154 Activity: × button, drag, Clear with Undo', () => {
  it('× and Delete remove one row locally after the Undo; Clear takes all of them behind one Undo', async () => {
    const m = await mount({ tab: 'activity' })
    expect(m.ids()).toEqual(['x', 'y', 'z'])
    expect(m.$('[data-swipe-id="y"] .inbox-x')!.getAttribute('aria-label')).toBe('Remove this notification')
    await m.click('[data-swipe-id="y"] .inbox-x')
    expect(m.ids()).toEqual(['x', 'z'])
    expect(m.$('.undo-text')!.textContent).toBe('Removed “List the TODOs”')
    expect(m.cb.onOpen).not.toHaveBeenCalled()
    await m.key(m.$('[data-swipe-id="x"] .inbox-item')!, 'Delete')
    expect(m.cb.onRemove).toHaveBeenCalledWith(['y'])
    await m.click('.undo-bar .undo-btn')
    expect(m.ids()).toEqual(['x', 'z'])
    await m.clear()
    expect(m.ids()).toEqual([])
    expect(m.$('.undo-text')!.textContent).toBe('Cleared 2 notifications')
    expect(m.cb.onClear).not.toHaveBeenCalled()
    await m.unmount()
    expect(m.cb.onRemove).toHaveBeenLastCalledWith(['x', 'z'])
  })
  it('a drag on a row removes it and the click that ends the drag does not open the chat', async () => {
    const m = await mount({ tab: 'activity' })
    await m.drag('z', -200)
    await m.act(async () => m.$('[data-swipe-id="z"] .inbox-item')?.click())
    expect(m.cb.onOpen).not.toHaveBeenCalled()
    await m.wait(200)
    expect(m.ids()).toEqual(['x', 'y'])
    await m.click('[data-swipe-id="x"] .inbox-item')
    expect(m.cb.onOpen).toHaveBeenCalledWith('s-x')
  })
  it('falls back to onClear when the app cannot remove single rows', async () => {
    const m = await mount({ tab: 'activity', onRemove: undefined })
    await m.clear()
    await m.unmount()
    expect(m.cb.onClear).toHaveBeenCalledOnce()
  })
  it('Chinese for every new string', async () => {
    for (const k of ['Removed “{title}”', 'Removed 1 read result', 'Removed {n} read results', 'Cleared 1 notification', 'Cleared {n} notifications', 'Remove this notification', 'Drag a row left or press Delete to remove it · you can undo', 'Drag a card left or press Delete to remove it · you can undo', 'Undo', 'Remove'])
      expect(translate('zh-CN', k), k).not.toBe(k)
    setLangPref('zh-CN')
    const m = await mount({ tab: 'activity' })
    await m.click('[data-swipe-id="y"] .inbox-x')
    expect(m.$('.undo-text')!.textContent).toBe('已移除“List the TODOs”')
    expect(m.$('.undo-btn')!.textContent).toContain('撤销')
  })
})
