// BL-270c: Auto-review for ordinary chats shows up on the Permissions panel (the switch and the counts)
// and on the chat's approval card (「自动审查仍要你确认：…」). Tool rows already say 「自动审查已放行：…」 (BL-270a).
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { ChatAutoReviewCard } from '../src/renderer/src/ui/ChatAutoReview'
import { t as tr, setLangPref } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))

describe('BL-270c Auto-review for ordinary chats, on the desktop', () => {
  it('the Permissions row is off by default, shows the counts once it has reviewed, and says it is not for bots', () => {
    const off = renderToStaticMarkup(createElement(ChatAutoReviewCard, { data: { autoReview: false, settingsFile: '/tmp/settings.json' }, onToggle() {} }))
    expect(off).toContain('data-testid="chat-review"')
    expect(off).toContain('aria-checked="false"')
    expect(off).toContain('Off by default')
    expect(off).not.toContain('chat-review-stats')
    expect(off).toContain('Applies to ordinary chats (Assistant and Coding). Each bot has its own switch on its Computer tab.')
    const on = renderToStaticMarkup(createElement(ChatAutoReviewCard, { data: { autoReview: true, reviewed: { allowed: 3, asked: 1 }, settingsFile: '/tmp/settings.json' }, onToggle() {} }))
    expect(on).toContain('aria-checked="true"')
    expect(on).not.toContain('Off by default')
    expect(on).toContain('Since Ode Agent started: 3 let through · 1 handed to you')
    setLangPref('zh-CN')
    const zh = renderToStaticMarkup(createElement(ChatAutoReviewCard, { data: { autoReview: true, reviewed: { allowed: 3, asked: 1 }, settingsFile: '/tmp/settings.json' }, onToggle() {} }))
    expect(zh).toContain('自动审查')
    expect(zh).toContain('本次启动以来：放行 3 步 · 交给你 1 步')
    expect(zh).toContain('适用于普通对话（助手 / 编程）。每个机器人在自己的「电脑」页上另有开关。')
  })

  it('the approval card shows why Auto-review still asks, in Chinese', () => {
    setLangPref('zh-CN')
    const why = tr('Auto-review still asks you: {why}', { why: '看不到 cleanup.py 会做什么' })
    expect(why).toBe('自动审查仍要你确认：看不到 cleanup.py 会做什么')
  })
})

describe('BL-270e the reviewer model on the Permissions row', () => {
  it('shows a picker, the current choice, and the note in Chinese', () => {
    const off = renderToStaticMarkup(
      createElement(ChatAutoReviewCard, {
        data: { autoReview: true, settingsFile: '/tmp/settings.json' },
        models: [{ id: 'mock/cheap', label: 'mock · cheap' }],
        onToggle() {},
        onModel() {},
      }),
    )
    expect(off).toContain('data-testid="chat-review-model"')
    expect(off).toContain('Same as this chat or bot')
    expect(off).toContain('mock · cheap')
    expect(off).toContain('value="mock/cheap"')
    // default option selected when unset
    expect(off).toMatch(/<option[^>]*value=""[^>]*>Same as this chat or bot/)
    const on = renderToStaticMarkup(
      createElement(ChatAutoReviewCard, {
        data: { autoReview: true, autoReviewModel: 'mock/cheap', settingsFile: '/tmp/settings.json' },
        models: [{ id: 'mock/cheap', label: 'mock · cheap' }],
        onToggle() {},
        onModel() {},
      }),
    )
    expect(on).toMatch(/<option[^>]*value="mock\/cheap"[^>]*selected/)
    setLangPref('zh-CN')
    const zh = renderToStaticMarkup(
      createElement(ChatAutoReviewCard, {
        data: { autoReview: true, autoReviewModel: 'mock/cheap', settingsFile: '/tmp/settings.json' },
        models: [{ id: 'mock/cheap', label: 'mock · cheap' }],
        onToggle() {},
        onModel() {},
      }),
    )
    expect(zh).toContain('审查用的模型')
    expect(zh).toContain('和这轮对话或机器人同一个模型')
    expect(zh).toContain('另选一个更便宜的可以少花钱')
    expect(zh).toContain('如果这个模型现在用不了，步骤仍会问你')
  })
})
