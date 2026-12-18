// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { LiveTarget, LiveView } from '@ode/core'
import { liveBrief, liveError, markElement } from '../src/renderer/src/lib/live-mark'
import { advance, identify, maxClicks, replay, type Journey } from '../src/renderer/src/lib/live-trace'
import { useLiveTrace } from '../src/renderer/src/ui/LiveTrace'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const button: LiveTarget = { selector: '#plus', x: 80, y: 120, width: 50, height: 30, tag: 'button', label: 'add one' }
const total: LiveTarget = { ...button, selector: '#total', tag: 'span', label: '¥432' }
const view: LiveView = { kind: 'view', token: 'private-session', digest: 'd'.repeat(64), entry: '页面/index.html',
  width: 1024, height: 720, files: ['hidden.js'], title: 'private-title', jpeg: 'pixels', target: button }
const path: Journey = { clicks: [button], check: total, expected: '¥432', entry: view.entry, width: view.width, height: view.height }
const begin = () => advance(replay(path, view), view, 'refresh')

describe('live element developer request', () => {
  it('keeps the human note, location and dimensions without copying the stream or page contents', () => {
    const mark = markElement(view, button)!
    const prompt = liveBrief('增加一张往返票', mark, true)
    expect(prompt.startsWith('增加一张往返票')).toBe(true)
    expect(JSON.parse(prompt.split('\n').at(-1)!)).toEqual({ file: '页面/index.html', selector: '#plus', element: 'button',
      viewport: [1024, 720], bounds: [80, 120, 50, 30], revision: 'dddddddddddd' })
    expect(prompt + JSON.stringify(mark)).not.toMatch(/private|pixels|hidden\.js|add one/)
  })
  it('rejects malformed locations and distinguishes a modified input from an uncommitted asset', () => {
    expect(markElement({ ...view, entry: 'x\ncommand' }, button)).toBeUndefined()
    expect(markElement({ ...view, digest: 'unknown' }, button)).toBeUndefined()
    expect(markElement(view, { ...button, x: NaN })).toBeUndefined()
    expect(markElement(view, { ...button, selector: 'x'.repeat(513) })).toBeUndefined()
    expect(liveError('live_uncommitted', true)).toContain('提交')
    expect(liveError('live_changed', true)).toContain('重新点选')
    expect(liveError('invalid', true)).toBeUndefined()
  })
})

describe('click checks start from a clean page and require an exact visible label', () => {
  it('records no input values or private page text', () => {
    expect(identify(button)).toEqual({ selector: '#plus', tag: 'button' })
    expect(identify({ ...button, tag: 'input' })).toBeUndefined()
    expect(identify({ ...button, tag: 'textarea' })).toBeUndefined()
    expect(identify({ ...button, selector: '' })).toBeUndefined()
  })
  it('checks the new hit before a click, sends an expected selector, then checks the price', () => {
    let run = begin()
    expect(run.command).toEqual({ kind: 'locate', selector: '#plus' })
    const moved = { ...view, target: { ...button, x: 240 } }
    run = advance(run, moved, run.command)
    expect(run.command).toEqual({ kind: 'pick', x: 265, y: 135 })
    run = advance(run, moved, run.command)
    expect(run.command).toEqual({ kind: 'click', x: 265, y: 135, expectedSelector: '#plus' })
    run = advance(run, moved, run.command)
    expect(run.command).toEqual({ kind: 'locate', selector: '#total' })
    expect(advance(run, { ...view, target: total }, run.command).outcome).toBe('pass')
    const wrong = advance(run, { ...view, target: { ...total, label: '¥480' } }, run.command)
    expect(wrong).toMatchObject({ actual: '¥480', outcome: 'different' })
    expect(wrong.command).toBeUndefined()
    expect(advance(wrong, view, 'refresh')).toBe(wrong)
  })
  it('never clicks a wrongly positioned or subsequently covered button', () => {
    const stage = begin()
    const picked = advance(stage, view, stage.command)
    const blocked = advance(picked, { ...view, target: total }, picked.command)
    expect(blocked.outcome).toBe('missing')
    expect(blocked.command).toBeUndefined()
    const clicked = advance(picked, view, picked.command)
    expect(advance(clicked, { ...view, target: total }, clicked.command).outcome).toBe('missing')
  })
  it.each([{ token: 'other' }, { digest: 'e'.repeat(64) }, { width: 390 }, { height: 500 }, { entry: 'other.htm' }])(
    'abandons the check on a changed frame %o', override => {
      const stage = begin()
      expect(advance(stage, { ...view, ...override }).outcome).toBe('changed')
    })
  it('does not treat a late or unrelated command as confirmation', () => {
    const stage = begin()
    expect(advance(stage, view, { kind: 'locate', selector: '#other' })).toBe(stage)
    expect(advance(stage, view)).toBe(stage)
    expect(advance(stage, { ...view, errors: 1 }, stage.command).outcome).toBe('error')
    expect(advance(stage, { ...view, target: undefined }, stage.command).outcome).toBe('missing')
    expect(() => replay({ ...path, clicks: Array(maxClicks + 1).fill(button) }, view)).toThrow()
    expect(() => replay({ ...path, expected: ' ' }, view)).toThrow()
    expect(() => replay(path, { ...view, width: 390 })).toThrow()
  })
  it('resets and automatically verifies only the next revision after explicit opt-in', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const send = vi.fn()
    let trace!: ReturnType<typeof useLiveTrace>
    const buttonBy = (id: string) => host.querySelector<HTMLButtonElement>('[data-testid="trace-' + id + '"]')!
    const click = (id: string) => act(() => { buttonBy(id).click() })
    function Harness() {
      trace = useLiveTrace({ view, paused: false, busy: false, send })
      return trace.panel
    }
    try {
      await act(async () => { root.render(h(Harness)) })
      await click('start')
      expect(trace.locked).toBe(true)
      await act(() => trace.onView(view, 'refresh'))
      await act(() => trace.onView(view, { kind: 'click', x: 1, y: 1 }))
      await click('expect')
      expect(trace.capture).toBe(true)
      await act(() => trace.onView({ ...view, target: total }, { kind: 'pick', x: 1, y: 1 }))
      await click('auto')
      const fresh = { ...view, digest: 'b'.repeat(64) }
      await act(() => trace.onView(fresh))
      expect(send).toHaveBeenLastCalledWith('refresh', fresh.digest)
      for (const target of [undefined, button, button, button, total]) {
        const action = send.mock.calls.at(-1)![0]
        await act(() => trace.onView({ ...fresh, target }, action))
      }
      expect(buttonBy('status').dataset.result).toBe('pass')
      const n = send.mock.calls.length
      await act(() => trace.onView({ ...view, digest: 'c'.repeat(64) }))
      expect(send.mock.calls.length).toBe(n)
      expect(buttonBy('status')).toBeNull()
      await click('clear')
      expect(buttonBy('run')).toBeNull()
    } finally {
      await act(() => root.unmount())
      host.remove()
    }
  })
})
