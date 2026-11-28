// BL-full-access: Codex-like Full access mode labels (the confirm is the SA-17 risk-switch dialog, sa-risk-ui.test.ts)
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { MODE_HINT, MODE_LABEL } from '../src/renderer/src/ui/Composer'
import { setLangPref, _resetLocale } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))

describe('Full access mode (BL-full-access)', () => {
  it('labels and hints cover fullAccess in en and zh', () => {
    _resetLocale({ langs: ['en-US'] })
    expect(MODE_LABEL.fullAccess).toBe('Full access')
    expect(MODE_HINT.fullAccess.toLowerCase()).toMatch(/codex|approve|deny/)
    _resetLocale({ langs: ['zh-CN'] })
    expect(MODE_LABEL.fullAccess).toBe('完整权限')
    expect(MODE_HINT.fullAccess).toMatch(/完整权限|拒绝|批准/)
    _resetLocale({ langs: ['en-US'] })
  })
})
