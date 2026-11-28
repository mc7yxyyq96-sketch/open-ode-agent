// BL-217: the Rules & test box checks file / web / MCP tool calls (Edit(src/app.ts), Read(.env), a URL, mcp__x__y)
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { PermissionEngine, parseCallCheck, type PermissionMode } from '@ode/core'
import type { PermissionCheckResponse } from '@ode/server'
import { callRuleNames, callWhat, checkErrorText, sampleCommand, verdictNote } from '../src/renderer/src/lib/perm-rules'
import { CheckResult } from '../src/renderer/src/ui/PermRules'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => {
  setLangPref('en')
  localStorage.clear()
})

const rules = { allow: ['Edit(src/**)', 'WebFetch(domain:docs.rs)', 'mcp__github'], ask: [], deny: ['Read(.env*)', 'mcp__github__delete_repo'] }
function check(text: string, mode: PermissionMode = 'default'): PermissionCheckResponse {
  const e = new PermissionEngine({ cwd: '/tmp/proj', rules, mode, shell: 'bash' })
  const c = parseCallCheck(text)
  return { command: text, mode, explanation: c ? e.explainCall(c.tool, c.target) : e.explainCommand(text) }
}
const html = (x: PermissionCheckResponse, make = true) => renderToStaticMarkup(createElement(CheckResult, { x, ...(make ? { onMakeRule: () => {} } : {}) }))

describe('tool-call helpers', () => {
  it('describes what a call touches', () => {
    const w = check('Write(src/app.ts)').explanation.call!
    expect(callWhat(w)).toEqual({ icon: 'edit', text: 'changes', target: 'src/app.ts' })
    expect(callRuleNames(w)).toBe('Write(…) · Edit(…)')
    expect(callWhat(check('https://docs.rs/serde').explanation.call!)).toMatchObject({ icon: 'web', target: 'docs.rs' })
    const m = check('mcp__github__create_issue').explanation.call!
    expect(callWhat(m)).toEqual({ icon: 'mcp', text: 'an MCP tool' })
    expect(callRuleNames(m)).toContain('mcp__github')
    expect(callRuleNames(m)).not.toContain('(…)')
  })
  it('samples file, web and MCP rules for the test box', () => {
    expect(sampleCommand('Read(.env*)')).toBe('Read(.env)')
    expect(sampleCommand('Edit(src/**/*.ts)')).toBe('Edit(src/x.ts)')
    expect(sampleCommand('Edit(docs/)')).toBe('Edit(docs/file)')
    expect(sampleCommand('WebFetch(domain:docs.rs)')).toBe('https://docs.rs/')
    expect(sampleCommand('WebFetch(domain:*.github.com)')).toBe('https://www.github.com/')
    expect(sampleCommand('mcp__github__delete_repo')).toBe('mcp__github__delete_repo')
    expect(sampleCommand('mcp__github')).toBeUndefined()
    expect(sampleCommand('WebFetch')).toBeUndefined()
    expect(sampleCommand('mcp__github__create_issue(x)')).toBeUndefined()
  })
  it('translates missing-target errors', () => {
    expect(checkErrorText('Read needs a file path, e.g. Read(src/app.ts)')).toBe('Read needs a file path, e.g. Read(src/app.ts)')
    setLangPref('zh-CN')
    expect(checkErrorText('Read needs a file path, e.g. Read(src/app.ts)')).toBe('Read 需要一个文件路径，例如 Read(src/app.ts)')
    expect(checkErrorText('WebFetch needs a web address, e.g. WebFetch(https://example.com/page)')).toContain('需要一个网址')
    expect(checkErrorText('boom')).toBe('boom')
  })
  it('notes when the mode decided, not when a rule did', () => {
    expect(verdictNote(check('Write(src/app.ts)'))).toBeUndefined()
    expect(verdictNote(check('Edit(README.md)'))).toMatch(/No rule decided this/)
  })
})

describe('CheckResult for a tool call', () => {
  it('shows the allow rule that decided a file edit', () => {
    const h = html(check('Write(src/app.ts)'))
    expect(h).toContain('data-testid="perm-call"')
    expect(h).toContain('Runs without asking')
    expect(h).toContain('src/app.ts')
    expect(h).toContain('Allowed by')
    expect(h).toContain('Edit(src/**)')
    expect(h).not.toContain('perm-make-allow')
  })
  it('shows a deny rule on a secret file', () => {
    const h = html(check('Read(.env.local)'))
    expect(h).toContain('Refused')
    expect(h).toContain('Read(.env*)')
  })
  it('offers Allow / Deny with a rule for the path when no rule matched', () => {
    const x = check('Edit(README.md)')
    expect(x.explanation.call!.suggest).toBe('Edit(README.md)')
    expect(html(x)).toContain('perm-make-allow')
    expect(html(x, false)).not.toContain('perm-make-allow')
  })
  it('marks files outside the project', () => {
    const h = html(check('Read(/etc/hosts)'))
    expect(h).toContain('outside the project')
  })
  it('in Chinese', () => {
    setLangPref('zh-CN')
    const h = html(check('Edit(README.md)'))
    expect(h).toContain('更改')
    expect(h).toContain('适用的规则')
  })
})
