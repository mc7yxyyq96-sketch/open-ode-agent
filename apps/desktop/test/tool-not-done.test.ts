import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { failHint, isUserDenial, notDoneKey, PermNote, shortUrl, toolArg, ToolRow, verb } from '../src/renderer/src/ui/Tool'
import { setLangPref } from '../src/renderer/src/i18n'

// BL-117: rows for steps that didn't happen read as such (declined → “Didn’t …”, failed → “Couldn’t …”)
afterEach(() => setLangPref('en'))
const DENIAL = 'The user denied this tool call. Do not retry it unchanged.'
const tool = (name: string, over: any = {}) => ({ kind: 'tool', id: 't1', name, input: {}, status: 'done', ...over }) as any

describe('BL-117 tool rows for steps that did not happen', () => {
  it('verbs: declined → Didn’t, failed → Couldn’t, a failed command still ran', () => {
    expect(verb(tool('WebFetch', { status: 'denied' }))).toBe('Didn’t read web page')
    expect(verb(tool('Edit', { status: 'denied' }))).toBe('Didn’t edit')
    expect(verb(tool('Read', { status: 'error' }))).toBe('Couldn’t read')
    expect(verb(tool('WebSearch', { status: 'error' }))).toBe('Couldn’t search the web')
    expect(verb(tool('Bash', { status: 'error' }))).toBe('Ran')
    expect(verb(tool('Bash', { status: 'denied' }))).toBe('Didn’t run')
    expect(verb(tool('Read'))).toBe('Read')
    expect(verb(tool('Read', { status: 'running' }))).toBe('Reading')
    expect(verb(tool('mcp__gh__search', { status: 'denied' }))).toBe('gh · search')
    expect(notDoneKey('Nope', 'denied')).toBeUndefined()
    setLangPref('zh-CN')
    expect(verb(tool('WebFetch', { status: 'denied' }))).toBe('未读取网页')
    expect(verb(tool('Read', { status: 'error' }))).toBe('无法读取')
    expect(verb(tool('Bash', { status: 'denied' }))).toBe('未运行')
  })
  it('web addresses are shortened on the row', () => {
    expect(shortUrl('https://www.npmjs.com/package/x?tab=versions')).toBe('npmjs.com/package/x?tab=versions')
    expect(shortUrl('http://example.org/')).toBe('example.org')
    expect(toolArg('WebFetch', { url: 'https://www.a.example/x' })).toBe('a.example/x')
  })
  it('failed rows say why in one line; commands and web-content fences are skipped', () => {
    expect(failHint(tool('Read', { status: 'error', output: 'File not found: /p/docs/RELEASE.md\nmore' }))).toBe('File not found: /p/docs/RELEASE.md')
    expect(failHint(tool('Bash', { status: 'error', output: 'exit 1' }))).toBeUndefined()
    expect(failHint(tool('Read', { status: 'done', output: 'x' }))).toBeUndefined()
    expect(failHint(tool('WebFetch', { status: 'error', output: '<web-content untrusted="true">\nBlocked\n</web-content>' }))).toBe('Blocked')
    expect(failHint(tool('Read', { status: 'error', output: 'x'.repeat(200) }))!.length).toBe(110)
  })
  it('a plain “no” shows no model-facing text and no second “Denied”; a reason reads “You said”', () => {
    const denied = tool('WebFetch', { status: 'denied', isError: true, output: DENIAL, input: { url: 'https://www.npmjs.com/x' }, permission: { decision: 'deny' } })
    expect(isUserDenial(denied)).toBe(true)
    const html = renderToStaticMarkup(createElement(ToolRow, { t: denied }))
    expect(html).toContain('Didn’t read web page')
    expect(html).toContain('npmjs.com/x')
    expect(html).not.toContain('Do not retry')
    expect(html).not.toContain('perm-note')
    expect(html.match(/Denied/g)).toHaveLength(1)
    expect(html).not.toContain('chev')
    expect(renderToStaticMarkup(createElement(PermNote, { t: { ...denied, permission: { decision: 'deny', message: 'not yet' } } }))).toContain('You said: “not yet”')
    expect(renderToStaticMarkup(createElement(PermNote, { t: { ...denied, permission: { decision: 'deny', outsideSandbox: true } } }))).toContain('stayed in the sandbox')
    // a rule's block keeps its output (it names the rule)
    expect(isUserDenial({ ...denied, permission: { decision: 'deny_rule' } })).toBe(false)
  })
  it('a failed row shows its hint under the head', () => {
    const html = renderToStaticMarkup(createElement(ToolRow, { t: tool('Read', { status: 'error', isError: true, output: 'File not found: docs/RELEASE.md', input: { file_path: 'docs/RELEASE.md' } }) }))
    expect(html).toContain('Couldn’t read')
    expect(html).toContain('trow-hint')
    expect(html).toContain('File not found: docs/RELEASE.md')
  })
})

describe('BL-117 hint paths', () => {
  it('drops the project folder from the hint', () => {
    expect(failHint(tool('Read', { status: 'error', output: 'File not found: /p/docs/RELEASE.md' }), '/p')).toBe('File not found: docs/RELEASE.md')
  })
})
