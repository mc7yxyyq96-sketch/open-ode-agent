import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PermissionEngine, ruleNamesFor } from '../src/permission/engine'
import { callTool, parseCallCheck, siteOf } from '../src/permission/call-check'

// BL-217: test file / web / MCP tool calls against the permission rules (not just shell commands)
const cwd = path.join(os.tmpdir(), 'bl217-proj')
const eng = (rules: { allow?: string[]; ask?: string[]; deny?: string[] } = {}, mode: 'default' | 'auto' | 'acceptEdits' | 'plan' = 'default') =>
  new PermissionEngine({ cwd, rules, mode, shell: 'bash' })

describe('parseCallCheck', () => {
  it('reads Tool(target) for known tools, any case, quotes stripped', () => {
    expect(parseCallCheck('Edit(src/app.ts)')).toEqual({ tool: 'Edit', target: 'src/app.ts' })
    expect(parseCallCheck('read(".env")')).toEqual({ tool: 'Read', target: '.env' })
    expect(parseCallCheck(' Write( notes/a b.md ) ')).toEqual({ tool: 'Write', target: 'notes/a b.md' })
    expect(parseCallCheck('webfetch(https://x.dev/a)')).toEqual({ tool: 'WebFetch', target: 'https://x.dev/a' })
  })
  it('a bare address is WebFetch, mcp__ names are MCP tools, Bash(...) unwraps', () => {
    expect(parseCallCheck('https://docs.example.com/page?q=1')).toEqual({ tool: 'WebFetch', target: 'https://docs.example.com/page?q=1' })
    expect(parseCallCheck('mcp__github__create_issue')).toEqual({ tool: 'mcp__github__create_issue' })
    expect(parseCallCheck('mcp__github__create_issue(repo x)')).toEqual({ tool: 'mcp__github__create_issue', target: 'repo x' })
    expect(parseCallCheck('Bash(git push)')).toEqual({ tool: 'Bash', target: 'git push' })
    expect(parseCallCheck('WebSearch')).toEqual({ tool: 'WebSearch' })
  })
  it('leaves shell commands alone', () => {
    for (const c of ['git status', 'read x', 'echo(hi)', 'npm test && Edit', 'Write-Host hi', 'ls -la', 'edit']) expect(parseCallCheck(c)).toBeUndefined()
  })
})

describe('callTool / ruleNamesFor / siteOf', () => {
  it('knows the kind of each tool', () => {
    expect(callTool('Write')).toMatchObject({ kind: 'edit', target: 'path', known: true })
    expect(callTool('grep')).toMatchObject({ tool: 'Grep', kind: 'read', optional: true })
    expect(callTool('WebFetch')).toMatchObject({ kind: 'exec', target: 'site' })
    expect(callTool('mcp__db__query')).toMatchObject({ kind: 'exec', target: 'none', known: true })
    expect(callTool('Frobnicate')).toMatchObject({ known: false })
  })
  it('lists the rule names that apply', () => {
    expect(ruleNamesFor('Write')).toEqual(['Write', 'Edit'])
    expect(ruleNamesFor('Grep')).toEqual(['Grep', 'Read'])
    expect(ruleNamesFor('Edit')).toEqual(['Edit'])
    expect(ruleNamesFor('mcp__github__get_issue')).toEqual(['mcp__github__get_issue', 'mcp__github'])
  })
  it('reads the site of an address or bare host', () => {
    expect(siteOf('https://www.Example.com/a')).toBe('example.com')
    expect(siteOf('docs.rs')).toBe('docs.rs')
    expect(siteOf('http://[::1]:8080/')).toBe('::1')
  })
})

describe('PermissionEngine.explainCall', () => {
  it('file edits: Edit rules cover Write; deny beats allow; mode decides when no rule matches', () => {
    const e = eng({ allow: ['Edit(src/**)'], deny: ['Write(src/generated/**)'] })
    const a = e.explainCall('Write', 'src/app.ts')
    expect(a.result.decision).toBe('allow')
    expect(a.call).toMatchObject({ tool: 'Write', kind: 'edit', relPath: 'src/app.ts', rule: { list: 'allow', raw: 'Edit(src/**)' }, ruleNames: ['Write', 'Edit'] })
    expect(a.commands).toEqual([])
    const d = e.explainCall('Write', 'src/generated/x.ts')
    expect(d.result.decision).toBe('deny')
    expect(d.call?.rule).toEqual({ list: 'deny', raw: 'Write(src/generated/**)' })
    const n = e.explainCall('Edit', 'README.md')
    expect(n.result).toMatchObject({ decision: 'ask', reason: 'file edits require approval' })
    expect(n.call?.rule).toBeUndefined()
    expect(n.call?.suggest).toBe('Edit(README.md)')
    expect(eng({}, 'acceptEdits').explainCall('Edit', 'README.md').result.decision).toBe('allow')
    expect(eng({}, 'plan').explainCall('Edit', 'README.md').result.decision).toBe('deny')
  })
  it('outside the project and secret files are safety checks', () => {
    const e = eng({ allow: ['Edit'] }, 'auto')
    const o = e.explainCall('Edit', '../other/x.ts')
    expect(o.result).toMatchObject({ decision: 'ask', safety: true })
    expect(o.call).toMatchObject({ outside: true, relPath: path.resolve(cwd, '../other/x.ts') })
    expect(o.call?.suggest).toBe(`Edit(${path.resolve(cwd, '../other/x.ts')})`)
    const r = eng({}, 'auto').explainCall('Read', '.env.local')
    expect(r.result).toMatchObject({ decision: 'ask', safety: true })
    expect(r.call?.suggest).toBe('Read(.env.local)')
    expect(eng({ deny: ['Read(.env*)'] }).explainCall('Read', '.env').result.decision).toBe('deny')
  })
  it('reads: allowed by default; Glob/Grep default to the project; Read needs a path', () => {
    const g = eng().explainCall('Grep')
    expect(g.result.decision).toBe('allow')
    expect(g.call).toMatchObject({ relPath: '.', suggest: 'Read(**)' })
    expect(eng({ ask: ['Read(secrets/**)'] }).explainCall('Grep', 'secrets/a.txt').call?.rule).toEqual({ list: 'ask', raw: 'Read(secrets/**)' })
    expect(() => eng().explainCall('Read')).toThrow(/needs a file path/)
    expect(() => eng().explainCall('Bash', ' ')).toThrow(/needs a command/)
  })
  it('web pages match domain rules', () => {
    const e = eng({ allow: ['WebFetch(domain:example.com)'], deny: ['WebFetch(domain:*.evil.dev)'] })
    expect(e.explainCall('WebFetch', 'https://docs.example.com/x')).toMatchObject({ result: { decision: 'allow' }, call: { host: 'docs.example.com', rule: { list: 'allow' } } })
    expect(e.explainCall('WebFetch', 'https://a.evil.dev').result.decision).toBe('deny')
    const n = e.explainCall('WebFetch', 'rust-lang.org')
    expect(n.result).toMatchObject({ decision: 'ask', reason: 'reads a web page on rust-lang.org' })
    expect(n.call?.suggest).toBe('WebFetch(domain:rust-lang.org)')
    expect(() => e.explainCall('WebFetch')).toThrow(/needs a web address/)
  })
  it('MCP tools match whole-server and tool rules', () => {
    const e = eng({ allow: ['mcp__github'], deny: ['mcp__github__delete_repo'] })
    expect(e.explainCall('mcp__github__get_issue')).toMatchObject({ result: { decision: 'allow' }, call: { rule: { list: 'allow', raw: 'mcp__github' } } })
    expect(e.explainCall('mcp__github__delete_repo').result.decision).toBe('deny')
    const n = e.explainCall('mcp__db__query')
    expect(n.result).toMatchObject({ decision: 'ask', reason: 'commands require approval' })
    expect(n.call?.suggest).toBe('mcp__db__query')
  })
  it('Bash goes to explainCommand; plain tools keep their own default', () => {
    const b = eng({ allow: ['Bash(git status*)'] }).explainCall('Bash', 'git status')
    expect(b.call).toBeUndefined()
    expect(b.commands).toHaveLength(1)
    expect(eng().explainCall('Remind').result.reason).toBe('reminders are set only after you approve')
    expect(eng().explainCall('WebSearch').result.decision).toBe('allow')
  })
})
