// The divider of a compaction that runs because the model did not start answering a long chat in time
// (core engine/slow-chat.ts) says so while it runs, instead of "Context is getting full", which may not be true.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ChatItem } from '@ode/client'
import { setLangPref } from '../src/renderer/src/i18n'
import { CompactionDivider } from '../src/renderer/src/ui/Compaction'

afterEach(() => setLangPref('en'))
type Item = Extract<ChatItem, { kind: 'compaction' }>
const text = (item: Item) => renderToStaticMarkup(createElement(CompactionDivider, { item })).replace(/<[^>]+>/g, '')
const running = (extra: Partial<Item> = {}): Item => ({ kind: 'compaction', id: 'c1', status: 'running', reason: 'auto', beforeTokens: 90_000, ...extra })

describe('compaction divider: why an automatic compaction runs', () => {
  it('a full context and a model that is not answering are told apart, in English and in Chinese', () => {
    expect(text(running())).toBe('Context is getting full · compacting…')
    expect(text(running({ cause: 'slow' }))).toBe('The model is not answering this long chat · compacting it…')
    setLangPref('zh-CN')
    expect(text(running())).toBe('上下文快满了 · 正在压缩…')
    expect(text(running({ cause: 'slow' }))).toBe('对话太长，模型迟迟没有回应 · 正在压缩…')
    // once it is done it is an automatic compaction like any other
    expect(text(running({ cause: 'slow', status: 'done', afterTokens: 4_000, messagesCompacted: 40 }))).toContain('已自动压缩上下文')
  })
})
