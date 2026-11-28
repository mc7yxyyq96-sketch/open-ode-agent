// BL-216: rule edits in settings files + PermissionEngine.setRules
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PermissionEngine, RuleFileError, changeRuleFile, planRuleFileChange, ruleProblem } from '../src'

let d: string
beforeEach(() => (d = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-file-'))))
afterEach(() => fs.rmSync(d, { recursive: true, force: true }))

describe('ruleProblem', () => {
  it('accepts tool and tool(pattern) rules and explains the rest', () => {
    for (const ok of ['Bash', 'Bash(npm test*)', 'Edit(src/**)', 'mcp__github', 'WebFetch(domain:example.com)']) expect(ruleProblem(ok)).toBeUndefined()
    expect(ruleProblem('')).toBe('rule is empty')
    expect(ruleProblem('Bash(')).toMatch(/Tool\(pattern\)/)
    expect(ruleProblem('Bash()')).toMatch(/brackets are empty/)
    expect(ruleProblem('Bash(a\nb)')).toMatch(/one line/)
    expect(ruleProblem('Bash(' + 'x'.repeat(600) + ')')).toMatch(/longer than 500/)
    expect(ruleProblem(3)).toMatch(/string/)
  })
})

describe('changeRuleFile', () => {
  it('adds, removes and keeps other keys; drops empty lists', () => {
    const f = path.join(d, 'sub', 's.json')
    expect(changeRuleFile(f, [{ op: 'add', list: 'deny', rule: ' Bash(rm*) ' }])).toBe(true)
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ permissions: { deny: ['Bash(rm*)'] } })
    fs.writeFileSync(f, JSON.stringify({ model: 'm', permissions: { defaultMode: 'plan', deny: ['Bash(rm*)', 'Bash(rm*)'] } }))
    expect(changeRuleFile(f, [{ op: 'remove', list: 'deny', rule: 'Bash(rm*)' }])).toBe(true)
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ model: 'm', permissions: { defaultMode: 'plan', deny: ['Bash(rm*)'] } })
    expect(changeRuleFile(f, [{ op: 'remove', list: 'deny', rule: 'Bash(rm*)' }])).toBe(true)
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ model: 'm', permissions: { defaultMode: 'plan' } })
    expect(changeRuleFile(f, [{ op: 'add', list: 'allow', rule: 'Bash(ls*)' }, { op: 'add', list: 'allow', rule: 'Bash(ls*)' }])).toBe(true)
    expect(JSON.parse(fs.readFileSync(f, 'utf8')).permissions.allow).toEqual(['Bash(ls*)'])
    // nothing to change: the file isn't rewritten
    const m = fs.statSync(f).mtimeMs
    expect(changeRuleFile(f, [{ op: 'add', list: 'allow', rule: 'Bash(ls*)' }])).toBe(false)
    expect(fs.statSync(f).mtimeMs).toBe(m)
  })
  it('refuses broken files and missing rules without writing', () => {
    const f = path.join(d, 's.json')
    fs.writeFileSync(f, '[1]')
    expect(() => planRuleFileChange(f, [{ op: 'add', list: 'allow', rule: 'Bash' }])).toThrow(/not a JSON object/)
    fs.writeFileSync(f, JSON.stringify({ permissions: { allow: 'Bash' } }))
    expect(() => planRuleFileChange(f, [{ op: 'add', list: 'allow', rule: 'Bash' }])).toThrow(/not a list/)
    fs.writeFileSync(f, JSON.stringify({ permissions: { allow: [] } }))
    try {
      planRuleFileChange(f, [{ op: 'remove', list: 'allow', rule: 'Bash' }])
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(RuleFileError)
      expect((e as RuleFileError).code).toBe('not_found')
    }
    expect(() => planRuleFileChange(path.join(d, 'none.json'), [{ op: 'add', list: 'allow', rule: 'Bash(' }])).toThrow(RuleFileError)
    expect(fs.existsSync(path.join(d, 'none.json'))).toBe(false)
  })
})

describe('PermissionEngine.setRules', () => {
  it('replaces the rules in force and keeps the mode and shell', () => {
    const e = new PermissionEngine({ cwd: d, mode: 'auto', shell: 'bash', rules: { deny: ['Bash(git push*)'] } })
    expect(e.evaluate({ tool: 'Bash', kind: 'exec', command: 'git push' }).decision).toBe('deny')
    e.setRules({ ask: ['Bash(git push*)'] })
    expect(e.evaluate({ tool: 'Bash', kind: 'exec', command: 'git push' }).decision).toBe('ask')
    expect(e.rules()).toEqual({ allow: [], ask: ['Bash(git push*)'], deny: [] })
    expect(e.mode).toBe('auto')
    expect(e.shell).toBe('bash')
    expect(() => e.setRules({ allow: ['Bash('] })).toThrow(/Invalid permission rule/)
    expect(e.rules().ask).toEqual(['Bash(git push*)'])
  })
})
