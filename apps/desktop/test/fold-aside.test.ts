// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FOLD_QUOTE_MAX, foldQuestion, foldQuote } from '../src/renderer/src/lib/fold-aside'
import { sideStart, sideDelta, sideDone, type SideMsg } from '../src/renderer/src/lib/side-chat'
import { FoldAside } from '../src/renderer/src/ui/FoldAside'
import { setLangPref } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
let view: HTMLElement
let root: Root | undefined
const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!
const pick = (sel: string) => {
  const range = document.createRange()
  range.selectNodeContents($(sel))
  return range
}
beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 100, 0)
  setLangPref('zh-CN')
  document.body.innerHTML = '<section class="transcript"><div class="thread">' +
    '<div class="msg assistant" data-reply="one"><div class="md"><p>说明 <em>有区别</em></p></div></div>' +
    '<div class="msg assistant" data-reply="two"><div class="md"><p>第二段</p></div></div>' +
    '</div></section><div id="host"></div>'
  view = $('.transcript')
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  setLangPref('en')
  vi.restoreAllMocks()
})

describe('Fold inline question', () => {
  it('limits selection to one finished assistant reply within this transcript', () => {
    expect(foldQuote(view, pick('p'))).toBe('说明 有区别')
    expect(foldQuote(document.body, pick('p'))).toBeUndefined()
    const range = pick('p')
    range.setEnd($('[data-reply=two] p'), 1)
    expect(foldQuote(view, range)).toBeUndefined()
    for (const className of ['msg user', 'tool', 'approval', 'msg assistant live']) {
      $('[data-reply=one]').className = className
      expect(foldQuote(view, pick('p'))).toBeUndefined()
    }
  })

  it('excludes even a partially selected secret or an embedded control between safe endpoints', () => {
    for (const unsafe of ['<code>code</code>', '<span hidden>hidden</span>', '<button>yes</button>', '<span class="tool">read</span>']) {
      $('p').innerHTML = 'one ' + unsafe + ' two'
      expect(foldQuote(view, pick('p'))).toBeUndefined()
    }
    $('p').innerHTML = 'PASSWORD=<em>private_value</em>'
    expect(foldQuote(view, pick('em'))).toBeUndefined()
    $('p').textContent = 'z'.repeat(FOLD_QUOTE_MAX + 1)
    expect(foldQuote(view, pick('p'))).toBeUndefined()
    expect(foldQuestion('passage', ' ')).toBeUndefined()
    expect(foldQuestion('a\nb', 'x'.repeat(7999))).toBeUndefined()
    expect(foldQuestion('a\nb', ' why? ')).toBe('> a\n> b\n\nwhy?')
  })

  it('quotes a selected passage without sending and rechecks the source before each insertion', async () => {
    const onQuote = vi.fn(), onAsk = vi.fn()
    root = createRoot($('#host'))
    await act(async () => root!.render(createElement(FoldAside, {
      scroller: { current: view }, msgs: [], onAsk, onQuote, onOpen: vi.fn(), onStop: vi.fn(),
    })))
    const select = () => act(() => {
      const sel = document.getSelection()!
      sel.removeAllRanges()
      sel.addRange(pick('em'))
      document.dispatchEvent(new Event('selectionchange'))
    })
    await select()
    await act(async () => $('.fa-insert').click())
    expect(onQuote).toHaveBeenCalledWith('有区别')
    expect($('.fold-aside')).toBeNull()
    await select()
    $('em').setAttribute('data-private', 'true')
    await act(async () => $('.fa-insert').click())
    expect(onQuote).toHaveBeenCalledOnce()
    expect(onAsk).not.toHaveBeenCalled()
  })

  it('opens via keyboard, dismisses and switches to native side chat without sending', async () => {
    const onAsk = vi.fn(), onOpen = vi.fn()
    root = createRoot($('#host'))
    await act(async () => root!.render(createElement(FoldAside, {
      scroller: { current: view }, msgs: [], onAsk, onOpen, onStop: vi.fn(),
    })))
    const select = () => act(() => {
      document.getSelection()!.removeAllRanges()
      document.getSelection()!.addRange(pick('em'))
      document.dispatchEvent(new Event('selectionchange'))
    })
    await select()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, code: 'KeyQ' }))
    })
    expect($('blockquote').textContent).toBe('有区别')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect($('.fold-aside')).toBeNull()
    await select()
    await act(async () => $('.fa-prompt').click())
    await act(async () => $('.fa-note header button').click())
    expect(onOpen).toHaveBeenCalledOnce()
    expect(onAsk).not.toHaveBeenCalled()
  })

  it('waits for an explicit send, ignores IME, scopes the stream and clears on a session switch', async () => {
    const onAsk = vi.fn(), onOpen = vi.fn(), onStop = vi.fn()
    const scroller = { current: view }
    const initial = sideDone(sideStart([], 'earlier', 's1'), 's1', { text: 'old answer' })
    root = createRoot($('#host'))
    const show = (msgs: SideMsg[], key = 'A') => act(() => {
      root!.render(createElement(FoldAside, { key, scroller, msgs, onAsk, onOpen, onStop }))
    })
    await show(initial)
    await act(async () => {
      const sel = document.getSelection()!
      sel.removeAllRanges()
      sel.addRange(pick('em'))
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect($('.fa-prompt').textContent).toContain('接着这句问')
    await act(async () => $('.fa-prompt').click())
    const input = $('textarea')
    expect(document.activeElement).toBe(input)
    expect($('.fa-note').textContent).not.toContain('old answer')
    expect($('blockquote').textContent).toBe('有区别')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '为什么？')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const enter = (isComposing: boolean) => act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing, bubbles: true }))
    })
    await enter(true)
    expect(onAsk).not.toHaveBeenCalled()
    await enter(false)
    expect(onAsk).toHaveBeenCalledWith('> 有区别\n\n为什么？')
    const started = sideStart(initial, onAsk.mock.calls[0][0], 's2')
    await show(sideDelta(started, 's2', '<img src=x>'))
    expect($('.fa-answer').textContent).toContain('<img src=x>')
    expect($('.fa-answer img')).toBeNull()
    await act(async () => $('[aria-label="停止"]').click())
    expect(onStop).toHaveBeenCalledOnce()
    await show(sideDone(started, 's2', { text: 'answer', aborted: true }))
    expect($('.fa-answer').textContent).toContain('已停止')
    await show([], 'B')
    expect($('.fold-aside')).toBeNull()
    expect(onAsk).toHaveBeenCalledOnce()
  })
})
