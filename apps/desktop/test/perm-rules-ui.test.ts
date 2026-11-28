// BL-214: Permissions panel → Rules & test (rule lists with sources, the "Test a command" box)
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { PermissionEngine, type CommandShell, type PermissionMode } from '@ode/core'
import type { PermissionCheckResponse } from '@ode/server'
import { commandStatus, groupRules, otherForms, sampleCommand, sourceLabel, verdict, verdictNote } from '../src/renderer/src/lib/perm-rules'
import { CheckResult } from '../src/renderer/src/ui/PermRules'
import { PermissionsPanel } from '../src/renderer/src/ui/Audit'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => {
  setLangPref('en')
  localStorage.clear()
})

const rules = { allow: ['Bash(npm test*)', 'Bash(git status*)'], ask: ['Bash(npm publish*)'], deny: ['Bash(git push*)', 'Bash(Remove-Item*)'] }
function check(command: string, shell: CommandShell = 'bash', mode: PermissionMode = 'default'): PermissionCheckResponse {
  const e = new PermissionEngine({ cwd: '/tmp/proj', rules, mode, shell })
  return { command, mode, explanation: e.explainCommand(command) }
}

describe('rule helpers', () => {
  it('groups rules deny → ask → allow and labels sources', () => {
    const g = groupRules([
      { list: 'allow', rule: 'a', source: 'user' },
      { list: 'deny', rule: 'd', source: 'project' },
      { list: 'allow', rule: 'b', source: 'session' },
    ])
    expect(g.deny.map((r) => r.rule)).toEqual(['d'])
    expect(g.ask).toEqual([])
    expect(g.allow.map((r) => r.rule)).toEqual(['a', 'b'])
    expect(['user', 'project', 'local', 'session'].map((s) => sourceLabel(s as any))).toEqual(['Your settings', 'Project', 'Project · local', 'This chat'])
  })
  it('turns a Bash rule into a sample command for the test box', () => {
    expect(sampleCommand('Bash(git push*)')).toBe('git push')
    expect(sampleCommand('Bash(npm run lint:*)')).toBe('npm run lint')
    expect(sampleCommand('Bash(*)')).toBeUndefined()
    expect(sampleCommand('Edit(src/**)')).toBe('Edit(src/file)') // BL-217: file rules can be tried too
  })
  it('explains each part of a command line and the overall verdict', () => {
    const x = check('git status --short && npm test; git push origin main')
    expect(verdict(x.explanation.result).label).toBe('Refused')
    expect(x.explanation.commands.map((c) => [commandStatus(c).label, commandStatus(c).rule])).toEqual([
      ['Allowed by', 'Bash(git status*)'],
      ['Allowed by', 'Bash(npm test*)'],
      ['Denied by', 'Bash(git push*)'],
    ])
    const ok = check('npm test')
    expect(verdict(ok.explanation.result)).toMatchObject({ tone: 'ok', label: 'Runs without asking' })
    expect(verdictNote(ok)).toBeUndefined()
    const mixed = check('npm test && make')
    expect(verdict(mixed.explanation.result).tone).toBe('warn')
    expect(verdictNote(mixed)).toBe('Some parts have no allow rule, so the whole line asks.')
    expect(verdictNote(check('make build'))).toMatch(/^No rule decided this, so the mode did/)
  })
  it('shows the PowerShell spellings a rule was matched against', () => {
    const x = check('del -r -fo .\\dist', 'powershell')
    expect(x.explanation.result.decision).toBe('deny')
    const c = x.explanation.commands[0]!
    expect(commandStatus(c)).toMatchObject({ tone: 'err', rule: 'Bash(Remove-Item*)' })
    expect(otherForms(c).some((f) => f.startsWith('Remove-Item'))).toBe(true)
    expect(otherForms(c)).not.toContain(c.command)
  })
})

describe('rendering', () => {
  it('the result lists every part with its rule', () => {
    const html = renderToStaticMarkup(createElement(CheckResult, { x: check('npm test; git push') }))
    expect(html).toContain('data-testid="perm-test-result"')
    expect(html).toContain('perm-result err')
    expect(html).toContain('Refused')
    expect(html).toContain('Bash(npm test*)')
    expect(html).toContain('Bash(git push*)')
    expect(html.match(/class="perm-cmd /g)?.length).toBe(2)
  })
  it('in Chinese', () => {
    setLangPref('zh-CN')
    const html = renderToStaticMarkup(createElement(CheckResult, { x: check('npm test') }))
    expect(html).toContain('无需询问即可运行')
    expect(html).toContain('已允许，规则')
  })
  it('the panel switch remembers the last view', () => {
    const p = { sid: 's1', onRefresh() {} }
    let html = renderToStaticMarkup(createElement(PermissionsPanel, p))
    expect(html).toContain('data-testid="perm-view-rules"')
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="perm-view-decisions"/)
    localStorage.setItem('agent.permView', 'rules')
    html = renderToStaticMarkup(createElement(PermissionsPanel, p))
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="perm-view-rules"/)
    // the palette's "Test a command…" opens the Rules view whatever was last used
    localStorage.setItem('agent.permView', 'decisions')
    html = renderToStaticMarkup(createElement(PermissionsPanel, { ...p, viewRequest: { view: 'rules', n: 1 } }))
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="perm-view-rules"/)
  })
})
