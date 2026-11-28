// BL-118: approval cards say what is about to happen
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { aboutToKey, GenericApproval, verb, VERB } from '../src/renderer/src/ui/Tool'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'

afterEach(() => setLangPref('en'))
const tool = (name: string, over: any = {}) => ({ kind: 'tool', id: 't1', name, input: {}, status: 'awaiting', ...over }) as any

describe('BL-118 approval cards use an “about to” verb', () => {
  it('waiting rows say “Wants to …”, never the done verb', () => {
    expect(verb(tool('Bash'))).toBe('Wants to run')
    expect(verb(tool('Write'))).toBe('Wants to write')
    expect(verb(tool('WebFetch'))).toBe('Wants to read web page')
    expect(verb(tool('mcp__gh__create_issue'))).toBe('gh · create_issue')
    expect(aboutToKey('Nope')).toBeUndefined()
    // done / running rows are unchanged
    expect(verb(tool('Write', { status: 'done' }))).toBe('Wrote')
    expect(verb(tool('Write', { status: 'running' }))).toBe('Writing')
  })
  it('every verb has a zh “Wants to …” form', () => {
    const missing = Object.keys(VERB).map((k) => aboutToKey(k)!).filter((k) => !ZH_CN[k])
    expect(missing).toEqual([])
    setLangPref('zh-CN')
    expect(verb(tool('WebFetch'))).toBe('想要读取网页')
  })
  it('GenericApproval renders the about-to title', () => {
    const html = renderToStaticMarkup(createElement(GenericApproval, { t: tool('WebFetch', { input: { url: 'https://example.com/a' }, permission: { requestId: 'r1' } }), onAnswer: () => {} }))
    expect(html).toContain('Wants to read web page')
    expect(html).toContain('approval-title')
  })
})

