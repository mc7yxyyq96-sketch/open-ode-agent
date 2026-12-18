// @vitest-environment jsdom
import type { ChatItem } from '@ode/client'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { localizeReport } from '../src/renderer/src/lib/core-text'
import { buildChatRenderers } from '../src/renderer/src/ui/app-chat-items'

afterEach(() => setLangPref('en'))

function render(retryTranscript: boolean) {
  const items: ChatItem[] = [
    { kind: 'user', id: 'u', index: 0, text: 'Delivery estimate' },
    { kind: 'assistant', id: 'a', text: 'Check complete.', streaming: false },
  ]
  const { renderItem, withStepRewind } = buildChatRenderers({
    detail: { meta: { id: 'child' }, retryTranscript },
    state: { busy: false, items, jobs: [] },
    reviews: new Map([['a', { files: 1, index: 0 }]]),
    forks: new Map([['a', 0]]),
    onEditUser: vi.fn(), onRegenerate: vi.fn(),
  })
  const rows = createElement(Fragment, null, ...items.map(item => renderItem(item)))
  if (retryTranscript) expect(withStepRewind(rows)).toBe(rows)
  return renderToStaticMarkup(rows)
}

describe('retry transcript actions', () => {
  it('leaves user and assistant text intact, removing edit, fork, rewind and review only on retry sessions', () => {
    const main = render(false)
    const child = render(true)
    for (const control of ['review-chip', 'branch-btn', 'rewind-btn', 'edit-user-turn', 'dl-reply-actions']) {
      expect(main).toContain(control)
      expect(child).not.toContain(control)
    }
    expect(child).toContain('Delivery estimate')
    expect(child).toContain('Check complete.')
  })

  it('translates a stopped child summary without rewriting the original response', () => {
    const message = 'keep my words\n(The user stopped this sub-agent before it finished; its work may be incomplete. Carry on without it or ask the user.)'
    setLangPref('zh-CN')
    expect(localizeReport(message)).toBe('keep my words\n你提前停止了这项任务，改动可能不完整。')
    setLangPref('en')
    expect(localizeReport(message)).toBe(message)
  })
})
