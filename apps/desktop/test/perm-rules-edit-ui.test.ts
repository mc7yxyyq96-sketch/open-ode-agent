// BL-216: add / edit / remove permission rules from the Rules & test view
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { PermissionEngine } from '@ode/core'
import type { PermissionCheckResponse } from '@ode/server'
import { RULE_HOMES, changeSummary, editable, homeLabel, ruleInputProblem, ruleMeaning, suggestRuleFor, undoChange } from '../src/renderer/src/lib/perm-rules'
import { CheckResult, RuleForm } from '../src/renderer/src/ui/PermRules'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => {
  setLangPref('en')
  localStorage.clear()
})

const noop = () => {}
function check(command: string): PermissionCheckResponse {
  const e = new PermissionEngine({ cwd: '/tmp/proj', rules: { allow: ['Bash(npm test*)'], ask: [], deny: ['Bash(git push*)'] }, mode: 'default', shell: 'bash' })
  return { command, mode: 'default', explanation: e.explainCommand(command) }
}

describe('rule edit helpers', () => {
  it('checks a rule as you type, like the server does', () => {
    expect(ruleInputProblem('')).toMatch(/Write a rule/)
    expect(ruleInputProblem('Bash(npm test*)')).toBeUndefined()
    expect(ruleInputProblem('  Edit(src/**)  ')).toBeUndefined()
    expect(ruleInputProblem('WebFetch')).toBeUndefined()
    expect(ruleInputProblem('Bash()')).toMatch(/brackets are empty/)
    expect(ruleInputProblem('Bash(a)\nBash(b)')).toMatch(/one line/)
    expect(ruleInputProblem('npm test')).toMatch(/Tool or Tool\(pattern\)/)
    expect(ruleInputProblem(`Bash(${'x'.repeat(600)})`)).toMatch(/500/)
  })
  it('says what a rule covers', () => {
    expect(ruleMeaning('Bash(npm test*)')).toBe('Commands that start with “npm test”')
    expect(ruleMeaning('Bash(npm run lint:*)')).toBe('Commands that start with “npm run lint”')
    expect(ruleMeaning('Bash(git status)')).toBe('Only the exact command “git status”')
    expect(ruleMeaning('Bash(*)')).toBe('Every command')
    expect(ruleMeaning('Bash(rm * -rf*)')).toBe('Commands matching “rm * -rf*” (* = anything)')
    expect(ruleMeaning('Edit')).toBe('Every Edit call')
    expect(ruleMeaning('mcp__github')).toBe('Every tool of github')
    expect(ruleMeaning('WebFetch(domain:example.com)')).toBe('Web pages on example.com')
    expect(ruleMeaning('Edit(src/**)')).toBe('Edit on files matching src/**')
    expect(ruleMeaning('Bash()')).toBeUndefined()
  })
  it('suggests a rule for an unmatched command', () => {
    expect(suggestRuleFor('npm run build --watch')).toBe('Bash(npm run*)')
    expect(suggestRuleFor('  ls  ')).toBe('Bash(ls*)')
  })
  it('undoes and summarises changes; bot rules are read-only', () => {
    const add = { list: 'allow' as const, rule: 'Bash(ls*)', source: 'local' as const }
    const rm = { list: 'allow' as const, rule: 'Bash(ls*)', source: 'session' as const }
    expect(undoChange({ add })).toEqual({ remove: add })
    expect(undoChange({ remove: rm, add })).toEqual({ remove: add, add: rm })
    expect(changeSummary({ add })).toBe('Added Bash(ls*) to Run without asking')
    expect(changeSummary({ remove: rm })).toBe('Removed Bash(ls*) from Run without asking')
    expect(changeSummary({ remove: rm, add })).toBe('Moved Bash(ls*) to Project · local')
    expect(changeSummary({ remove: rm, add: { ...add, list: 'deny' } })).toMatch(/^Moved Bash\(ls\*\) to /)
    expect(changeSummary({ remove: rm, add: { ...add, rule: 'Bash(ls -la*)' } })).toBe('Changed Bash(ls*) to Bash(ls -la*)')
    expect(editable('bot')).toBe(false)
    expect(['user', 'project', 'local', 'session'].every((s) => editable(s as any))).toBe(true)
    expect(RULE_HOMES[0]).toBe('local')
    expect(new Set(RULE_HOMES.map(homeLabel)).size).toBe(4)
  })
  it('speaks Chinese', () => {
    setLangPref('zh-CN')
    expect(homeLabel('local')).toBe('此项目，仅本机')
    expect(ruleMeaning('Bash(*)')).toBe('所有命令')
  })
})

describe('rule form', () => {
  it('renders the list choice, the rule box, the meaning and where it is saved', () => {
    const html = renderToStaticMarkup(createElement(RuleForm, { draft: { list: 'allow', rule: 'Bash(npm test*)', source: 'local' }, onChange: noop, onSave: noop, onCancel: noop }))
    expect(html).toContain('data-testid="perm-rule-form"')
    expect(html).toMatch(/role="radio" aria-checked="true" class="perm-form-list allow on"/)
    expect(html).toContain('Commands that start with “npm test”')
    expect(html).toContain('This project, only on this computer')
    expect(html).toContain('Add rule')
    expect(html).not.toMatch(/data-testid="perm-rule-save" disabled/)
  })
  it('blocks a bad rule and an unchanged edit, and shows server errors', () => {
    const bad = renderToStaticMarkup(createElement(RuleForm, { draft: { list: 'deny', rule: 'Bash()', source: 'local' }, error: 'boom', onChange: noop, onSave: noop, onCancel: noop }))
    expect(bad).toMatch(/aria-invalid="true"/)
    expect(bad).toContain('brackets are empty')
    expect(bad).toMatch(/disabled=""[^>]*data-testid="perm-rule-save"|data-testid="perm-rule-save"[^>]*disabled=""/)
    expect(bad).toContain('role="alert">boom')
    const from = { list: 'allow' as const, rule: 'Bash(ls*)', source: 'project' as const }
    const same = renderToStaticMarkup(createElement(RuleForm, { draft: { ...from, from }, onChange: noop, onSave: noop, onCancel: noop }))
    expect(same).toContain('Save rule')
    expect(same).toMatch(/data-testid="perm-rule-save"[^>]*disabled=""|disabled=""[^>]*data-testid="perm-rule-save"/)
  })
  it('offers Allow / Deny for a command no rule matches, only when it can save', () => {
    const x = check('cargo build --release')
    expect(renderToStaticMarkup(createElement(CheckResult, { x, onMakeRule: noop }))).toContain('data-testid="perm-make-allow"')
    expect(renderToStaticMarkup(createElement(CheckResult, { x }))).not.toContain('perm-make-allow')
    expect(renderToStaticMarkup(createElement(CheckResult, { x: check('git push origin'), onMakeRule: noop }))).not.toContain('perm-make-allow')
  })
})
