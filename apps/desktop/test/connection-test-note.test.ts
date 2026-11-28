import { describe, expect, it } from 'vitest'
import { testNote } from '../src/renderer/src/lib/connections'
import { _resetLocale } from '../src/renderer/src/i18n'

describe('BL-273c plain Test button', () => {
  it('speaks the same plain words in zh-CN', () => {
    _resetLocale({ pref: 'zh-CN', langs: ['zh-CN'] })
    expect(testNote({ ok: false, kind: 'html', models: [], latencyMs: 5 }).text).toBe('这个地址返回的是网页，不是接口。接口通常在同一个地址后面加 /v1。')
    expect(testNote({ ok: true, kind: 'empty', models: [], latencyMs: 12 }).text).toContain('没有列出任何模型')
    _resetLocale({ pref: 'en', langs: ['en'] })
  })
})
