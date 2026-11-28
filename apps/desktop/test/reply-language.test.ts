import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { languageMenuItems, parseLangMenuId, replyChoiceLabel, REPLY_CHOICES, replySetting, replySummary, replyTagName } from '../src/renderer/src/lib/reply-language'

// BL-112: sidebar language menu (interface + agent replies) and palette entries
const res = (o: object = {}) => ({ setting: 'auto', settingsFile: '/h/.ode/settings.json', ...o }) as any
afterEach(() => _resetLocale())

describe('reply language menu', () => {
  it('lists interface languages, then reply choices, with the current ones checked', () => {
    const items = languageMenuItems({ pref: 'system', system: 'zh-CN', locale: 'zh-CN', reply: res() })
    expect(items.map((i) => i.id)).toEqual(['ui:system', 'ui:en', 'ui:zh-CN', 'reply:auto', 'reply:match', 'reply:en', 'reply:zh-CN'])
    expect(items.filter((i) => i.checked).map((i) => i.id)).toEqual(['ui:system', 'reply:auto'])
    expect(new Set(items.map((i) => i.section))).toEqual(new Set(['Interface', 'Agent replies']))
    expect(items.find((i) => i.id === 'reply:auto')!.hint).toBe('简体中文')
    // English interface: "follow interface" means no hint, so no language name either
    expect(languageMenuItems({ pref: 'en', system: 'zh-CN', locale: 'en' }).find((i) => i.id === 'reply:auto')!.hint).toBeUndefined()
  })

  it('keeps a tag saved elsewhere visible and notes a folder that pins its own language', () => {
    const items = languageMenuItems({ pref: 'system', system: 'en', locale: 'en', reply: res({ setting: 'ja', project: 'zh-CN' }) })
    const last = items.at(-1)!
    expect(last).toMatchObject({ id: 'reply:ja', label: '日本語', checked: true, description: 'This folder pins 简体中文' })
    expect(items.filter((i) => i.checked && i.section === 'Agent replies')).toHaveLength(1)
  })

  it('translates the labels', () => {
    _resetLocale({ langs: ['zh-CN'] })
    const items = languageMenuItems({ pref: 'system', system: 'zh-CN', locale: 'zh-CN', reply: res({ setting: 'match' }) })
    expect(items.find((i) => i.id === 'reply:match')).toMatchObject({ label: '与我的消息相同', section: '智能体回复', checked: true })
    expect(items[0]!.section).toBe('界面')
  })

  it('parses menu ids', () => {
    expect(parseLangMenuId('ui:zh-CN')).toEqual({ ui: 'zh-CN' })
    expect(parseLangMenuId('ui:system')).toEqual({ ui: 'system' })
    expect(parseLangMenuId('ui:fr')).toBeUndefined()
    expect(parseLangMenuId('reply:match')).toEqual({ reply: 'match' })
    expect(parseLangMenuId('reply:')).toBeUndefined()
    expect(parseLangMenuId('zh-CN')).toBeUndefined()
  })

  it('summarizes what replies use now', () => {
    expect(replySetting(undefined)).toBe('auto')
    expect(replySummary(undefined, 'zh-CN')).toBe('简体中文')
    expect(replySummary(undefined, 'en')).toBe('Same as my messages')
    expect(replySummary(res({ setting: 'en' }), 'zh-CN')).toBe('English')
    expect(replySummary(res({ setting: 'match' }), 'zh-CN')).toBe('Same as my messages')
    expect(replyTagName('ko')).toBe('한국어')
    expect(replyTagName('xx')).toBe('xx')
    expect(REPLY_CHOICES.map(replyChoiceLabel)).toEqual(['Follow interface', 'Same as my messages', 'English', '简体中文'])
  })
})
