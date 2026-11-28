// BL-246: the composer's "Don't remember this message" switch and the "Not remembered" tag
import { afterEach, describe, expect, it } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { noRememberArmed, noRememberTitle, notRememberedTag, offerNoRemember } from '../src/renderer/src/lib/no-remember'

afterEach(() => setLangPref('en'))

describe('BL-246 no-remember', () => {
  it('is offered only while the chat uses memory, and only for the chat it was turned on in', () => {
    expect(offerNoRemember(undefined)).toBe(false)
    expect(offerNoRemember({ on: false } as any)).toBe(false)
    expect(offerNoRemember({ on: true } as any)).toBe(true)
    expect(noRememberArmed('a', 'a')).toBe(true)
    expect(noRememberArmed('a', 'b')).toBe(false)
    expect(noRememberArmed(null, 'a')).toBe(false)
    expect(noRememberArmed('a', undefined)).toBe(false)
  })
  it('words the switch and the tag in English and Chinese', () => {
    expect(noRememberTitle(false)).toMatch(/^Don’t remember this message/)
    expect(noRememberTitle(true)).toMatch(/^On:/)
    expect(notRememberedTag('switch')).toEqual({ label: 'Not remembered', title: expect.stringContaining('“Don’t remember this message” on') })
    expect(notRememberedTag('words').title).toMatch(/You asked in the message/)
    setLangPref('zh-CN')
    expect(notRememberedTag('switch').label).toBe('不记住')
    expect(noRememberTitle(true)).not.toMatch(/^On:/)
    expect(noRememberTitle(false)).not.toMatch(/Don’t/)
  })
})
