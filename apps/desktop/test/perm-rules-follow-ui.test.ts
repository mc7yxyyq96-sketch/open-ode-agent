// BL-218: the Rules & test view follows settings files edited outside the panel
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import type { PermissionRulesResponse } from '@ode/server'
import { outsideSummary, ruleFileLabel, rulesErrorText, type OutsideRulesEvent } from '../src/renderer/src/lib/perm-rules'
import { PermRules } from '../src/renderer/src/ui/PermRules'
import { setLangPref } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => {
  setLangPref('en')
  localStorage.clear()
})

const files: PermissionRulesResponse['files'] = [
  { source: 'user', path: '/home/u/.ode/settings.json', exists: false },
  { source: 'project', path: '/p/.ode/settings.json', exists: true },
  { source: 'local', path: '/p/.ode/settings.local.json', exists: false },
]
const ev = (x: Partial<OutsideRulesEvent>): OutsideRulesEvent => ({ type: 'permissions.rules', changed: true, files: [{ path: '/p/.ode/settings.json', source: 'project' }], added: [], removed: [], ...x })

describe('outside edit texts', () => {
  it('says which file changed and how', () => {
    expect(ruleFileLabel('user')).toBe('~/.ode/settings.json')
    expect(ruleFileLabel(undefined, '/x/y.json')).toBe('/x/y.json')
    expect(outsideSummary(ev({ added: [{ list: 'deny', rule: 'Bash(curl*)' }], removed: [{ list: 'allow', rule: 'Bash(make*)' }] }))).toBe('Rules updated from .ode/settings.json: 1 added, 1 removed')
    expect(outsideSummary(ev({ changed: false }))).toBe('.ode/settings.json is readable again. The rules didn’t change.')
    expect(outsideSummary(ev({ changed: false, error: { file: '/p/.ode/settings.json', message: 'x' } }))).toBeUndefined()
    const t = rulesErrorText({ file: '/p/.ode/settings.json', source: 'project', message: 'not valid JSON', kept: true })
    expect(t.title).toBe('.ode/settings.json has a problem')
    expect(t.after).toMatch(/keeps using the rules it had before/)
    setLangPref('zh-CN')
    expect(outsideSummary(ev({ added: [{ list: 'deny', rule: 'Bash(curl*)' }] }))).toBe('已按 .ode/settings.json 更新规则：新增 1 条')
  })
})

describe('PermRules with an outside edit', () => {
  it('reloads on the event, notes the change, highlights new rules, and shows a broken-file banner', async () => {
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    let resp: PermissionRulesResponse = { sessionId: 's', mode: 'default', shell: 'bash', files, rules: [{ list: 'allow', rule: 'Bash(npm test*)', source: 'project' }] }
    let loads = 0
    const client = { permissionRules: async () => (loads++, resp) } as any
    const el = document.createElement('div')
    document.body.append(el)
    const root = createRoot(el)
    const render = (outside?: { seq: number; e: OutsideRulesEvent }) => root.render(createElement(PermRules, { client, sid: 's', outside }))
    await act(async () => render())
    expect(loads).toBe(1)
    expect(el.querySelector('[data-testid="perm-outside"]')).toBeNull()

    resp = { ...resp, rules: [...resp.rules, { list: 'deny', rule: 'Bash(curl*)', source: 'project' }] }
    await act(async () => render({ seq: 1, e: ev({ added: [{ list: 'deny', rule: 'Bash(curl*)' }] }) }))
    expect(loads).toBe(2)
    expect(el.querySelector('[data-testid="perm-outside"]')!.textContent).toContain('Rules updated from .ode/settings.json: 1 added')
    expect(el.querySelector('.perm-list.deny .perm-rule.fresh')!.textContent).toContain('Bash(curl*)')
    expect(el.querySelector('.perm-list.allow .perm-rule.fresh')).toBeNull()

    resp = { ...resp, rulesError: { file: '/p/.ode/settings.json', source: 'project', message: 'not valid JSON: Unexpected token }', kept: true } }
    await act(async () => render({ seq: 2, e: ev({ changed: false, error: { file: '/p/.ode/settings.json', source: 'project', message: 'x' } }) }))
    expect(loads).toBe(3)
    const banner = el.querySelector('[data-testid="perm-rules-error"]')!
    expect(banner.textContent).toContain('.ode/settings.json has a problem')
    expect(banner.textContent).toContain('Unexpected token')
    expect(banner.textContent).toContain('keeps using the rules it had before')
    expect(el.querySelector('[data-testid="perm-outside"]')).toBeNull()
    expect(el.querySelector('.perm-file-broken')).not.toBeNull()
    await act(async () => root.unmount())
    el.remove()
  })
})
