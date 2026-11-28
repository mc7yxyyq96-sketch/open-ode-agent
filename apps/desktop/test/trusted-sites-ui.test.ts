import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { canTrustSite, sensitiveKind, trustedSiteRows } from '../src/renderer/src/lib/sensitive'

/** BL-098 slice 2: "don't ask again on this site" + the Connectors → Browser section */
afterEach(() => _resetLocale({ pref: 'en' }))

const _src = (f: string) => fs.readFileSync(path.join(__dirname, '../src/renderer/src', f), 'utf8')

describe('trusted sites in the desktop', () => {
  it('only non-payment actions with a known site can be trusted', () => {
    expect(canTrustSite({ category: 'send', reason: 'x', site: 'forum.example' })).toBe(true)
    expect(canTrustSite({ category: 'payment', reason: 'x', site: 'shop.example' })).toBe(false)
    expect(canTrustSite({ category: 'send', reason: 'x' })).toBe(false)
    expect(canTrustSite({ category: 'weird', reason: 'x', site: 'a.example' })).toBe(false)
    expect(canTrustSite(undefined)).toBe(false)
  })

  it('kinds and rows, in English and Chinese', () => {
    expect(sensitiveKind('send')).toBe('posting or sending')
    expect(trustedSiteRows({ 'z.example': ['login'], 'a.example': ['send', 'delete'], 'empty.example': [] })).toEqual([
      { site: 'a.example', categories: ['send', 'delete'] },
      { site: 'z.example', categories: ['login'] },
    ])
    _resetLocale({ pref: 'zh-CN' })
    expect(sensitiveKind('send')).toBe('发帖或发送')
    expect(sensitiveKind('delete')).toBe('删除')
  })

})
