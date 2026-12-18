// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QuestionCard } from '../src/renderer/src/ui/Question'
import type { ToolItem } from '../src/renderer/src/lib/group'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLElement, root: Root
const answer = vi.fn()
const question = { question: 'Which output?', options: [{ label: 'PDF' }, { label: 'HTML' }] }
const item = { kind: 'tool', id: 'tool', name: 'AskUserQuestion', input: {}, status: 'awaiting',
  question: { requestId: 'request', questions: [question] } } as ToolItem
const card = () => host.querySelector<HTMLElement>('.qcard')!
const send = () => host.querySelector<HTMLButtonElement>('.q-submit')!
const key = async (el: HTMLElement, name: string, composing = false) => {
  const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: name, isComposing: composing })
  await act(async () => { el.dispatchEvent(ev) })
  return ev.defaultPrevented
}
const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
beforeEach(async () => {
  answer.mockReset()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(createElement(QuestionCard, { t: item, onAnswer: answer })))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

it('only handles question shortcuts inside the right card and outside IME composition', async () => {
  const elsewhere = document.createElement('input')
  host.append(elsewhere)
  expect(await key(elsewhere, '1')).toBe(false)
  expect(await key(card(), '1', true)).toBe(false)
  expect(send().disabled).toBe(true)
  expect(await key(card(), '2')).toBe(true)
  expect(send().disabled).toBe(false)
  expect(await key(elsewhere, 'Enter')).toBe(false)
  expect(await key(elsewhere, 'Escape')).toBe(false)
  expect(await key(card(), 'Enter', true)).toBe(false)
  expect(await key(host.querySelector('button')!, 'Enter')).toBe(false)
  expect(answer).not.toHaveBeenCalled()
  expect(await key(card(), 'Enter')).toBe(true)
  expect(answer).toHaveBeenCalledOnce()
})
it('keeps the choice and allows a retry after a failed answer, without duplicating a pending one', async () => {
  answer.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  await key(card(), '1')
  await act(async () => send().click())
  expect(host.querySelector('[role="alert"]')).toBeTruthy()
  expect(send().disabled).toBe(false)
  await act(async () => { send().click(); send().click() })
  expect(answer).toHaveBeenCalledTimes(2)
  expect(answer.mock.calls[0]).toEqual(answer.mock.calls[1])
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(send().disabled).toBe(true)
})
