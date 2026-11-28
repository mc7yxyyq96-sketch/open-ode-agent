import { applyEvent, emptyState } from '@ode/client'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { isEscalation } from '../src/renderer/src/lib/sandbox'
import { sensitiveOf, sensitiveReason, sensitiveTitle } from '../src/renderer/src/lib/sensitive'

/** BL-098: sensitive browser actions in the desktop approval card */
afterEach(() => _resetLocale({ pref: 'en' }))

const pay = { category: 'payment', reason: 'clicks button "Pay $42.00" on shop.example', site: 'shop.example' }

describe('sensitive browser approvals', () => {
  it('the client keeps the sensitive info; the card offers Allow once / Don’t only', () => {
    let s = emptyState()
    s = applyEvent(s, { type: 'tool.call', toolCallId: 'c1', name: 'browser_click', input: { ref: 'e3' } } as any)
    s = applyEvent(s, { type: 'permission.request', requestId: 'r1', toolCallId: 'c1', name: 'browser_click', input: { ref: 'e3' }, reason: 'sensitive browser action (payment): clicks…', sensitive: pay } as any)
    const tool = s.items.find((i: any) => i.kind === 'tool') as any
    expect(tool.permission.sensitive).toEqual(pay)
    expect(tool.permission.suggestedRule).toBeUndefined()
    expect(sensitiveOf(tool)).toEqual(pay)
    expect(isEscalation(tool)).toBe(true)
    expect(isEscalation({ permission: {} })).toBe(false)
  })

  it('titles and reasons, in English and Chinese', () => {
    expect(sensitiveTitle('payment')).toBe('Pay on this site?')
    expect(sensitiveTitle('weird')).toBe('Allow this sensitive action?')
    expect(sensitiveReason(pay)).toBe('clicks button "Pay $42.00" on shop.example')
    _resetLocale({ pref: 'zh-CN' })
    expect(sensitiveTitle('payment')).toBe('在此网站付款？')
    expect(sensitiveTitle('login')).toBe('在此网站登录？')
    expect(sensitiveReason(pay)).toBe('点击 button "Pay $42.00"（网站：shop.example）')
    expect(sensitiveReason({ category: 'login', reason: 'types a password into textbox "Password"' })).toBe('在 textbox "Password" 中输入密码')
    expect(sensitiveReason({ category: 'payment', reason: 'something new' })).toBe('something new')
  })
})
