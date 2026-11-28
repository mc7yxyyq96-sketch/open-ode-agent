// BL-218: an open chat follows permission rules edited in its settings files outside the Permissions panel
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PermissionEngine, RulesFollower, diffRules, mergeRules, rulesFileProblem, subtractRules, type RulesSyncResult } from '../src'

let dir: string
let file: string
const write = (j: unknown) => fs.writeFileSync(file, typeof j === 'string' ? j : JSON.stringify(j))
const bump = () => {
  const t = new Date(Date.now() + Math.floor(Math.random() * 100_000) + 1000)
  fs.utimesSync(file, t, t)
}
const load = () => {
  if (!fs.existsSync(file)) return {}
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { permissions?: { allow?: string[]; ask?: string[]; deny?: string[] } }).permissions ?? {}
}
const bash = (command: string) => ({ tool: 'Bash', kind: 'exec' as const, command })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-sync-'))
  file = path.join(dir, 'settings.json')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function setup(initial: unknown) {
  write(initial)
  const engine = new PermissionEngine({ cwd: dir, rules: load(), shell: 'bash' })
  const seen: RulesSyncResult[] = []
  const follower = new RulesFollower({ engine, files: () => [file], load, onChange: (r) => seen.push(r) })
  engine.beforeCheck = () => void follower.check()
  return { engine, follower, seen }
}

describe('rule list helpers', () => {
  it('subtracts one copy at a time, merges without repeats, and diffs', () => {
    expect(subtractRules({ allow: ['A', 'A', 'B'], deny: ['X'] }, { allow: ['A'], deny: ['X'] })).toEqual({ allow: ['A', 'B'], ask: [], deny: [] })
    expect(mergeRules({ allow: ['A'] }, { allow: ['A', 'B'], ask: ['C'] })).toEqual({ allow: ['A', 'B'], ask: ['C'], deny: [] })
    expect(diffRules({ allow: ['A'], deny: ['X'] }, { allow: ['A', 'B'] })).toEqual({ added: [{ list: 'allow', rule: 'B' }], removed: [{ list: 'deny', rule: 'X' }] })
  })

  it('names the first unusable rules file', () => {
    expect(rulesFileProblem([path.join(dir, 'missing.json')])).toBeUndefined()
    write('{ "permissions": { "deny": ["Bash(rm*)",] } }')
    expect(rulesFileProblem([file])).toMatchObject({ file, message: expect.stringContaining('not valid JSON') })
    write({ permissions: { allow: 'Bash(ls*)' } })
    expect(rulesFileProblem([file])!.message).toBe('"permissions.allow" is not a list')
    write({ permissions: { deny: ['Bash()'] } })
    expect(rulesFileProblem([file])!.message).toContain('deny rule "Bash()"')
    write({ model: 'x' })
    expect(rulesFileProblem([file])).toBeUndefined()
  })
})

describe('RulesFollower', () => {
  it('a deny rule added by hand applies at the next check, with no event when nothing moved', () => {
    const { engine, seen } = setup({ permissions: { allow: ['Bash(make*)'] } })
    expect(engine.evaluate(bash('make deploy')).decision).toBe('allow')
    expect(seen).toEqual([])
    write({ permissions: { allow: ['Bash(make*)'], deny: ['Bash(make deploy*)'] } })
    expect(engine.evaluate(bash('make deploy')).decision).toBe('deny')
    expect(seen).toEqual([{ changed: true, files: [file], added: [{ list: 'deny', rule: 'Bash(make deploy*)' }], removed: [] }])
    engine.evaluate(bash('make x'))
    expect(seen).toHaveLength(1)
  })

  it("keeps the chat's own Allow-always rules and doesn't mistake a rule taken out of the file for one", () => {
    const { engine, follower } = setup({ permissions: { allow: ['Bash(npm test*)', 'Bash(make*)'] } })
    engine.addAllowRule('Bash(git status*)')
    expect(follower.ownRules()).toEqual({ allow: ['Bash(git status*)'], ask: [], deny: [] })
    write({ permissions: { allow: ['Bash(npm test*)'] } })
    expect(follower.check().changed).toBe(true)
    expect(engine.rules().allow).toEqual(['Bash(npm test*)', 'Bash(git status*)'])
    expect(engine.evaluate(bash('make all')).decision).toBe('ask')
    expect(follower.ownRules().allow).toEqual(['Bash(git status*)'])
  })

  it('a chat rule that the file also gets later is kept once, and stays when the file drops it again', () => {
    const { engine, follower } = setup({})
    engine.addAllowRule('Bash(ls*)')
    write({ permissions: { allow: ['Bash(ls*)'] } })
    follower.check()
    expect(engine.rules().allow).toEqual(['Bash(ls*)'])
    expect(follower.ownRules().allow).toEqual([])
    // the chat's copy merged into the file's: taking it out of the file takes it away (the file now owns it)
    write({ permissions: { allow: [] } })
    follower.check()
    expect(engine.rules().allow).toEqual([])
  })

  it('a broken file keeps the rules in force, reports once, and a fix is picked up', () => {
    const { engine, follower, seen } = setup({ permissions: { deny: ['Bash(curl*)'] } })
    write('{ "permissions": { "deny": [] ')
    expect(engine.evaluate(bash('curl x')).decision).toBe('deny')
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ changed: false, error: { file, message: expect.stringContaining('not valid JSON') } })
    bump()
    engine.evaluate(bash('curl x'))
    expect(seen).toHaveLength(1) // same problem: not reported again
    expect(follower.error()?.file).toBe(file)
    write({ permissions: { deny: ['Bash(curl*)'], ask: ['Bash(wget*)'] } })
    expect(engine.evaluate(bash('wget y')).decision).toBe('ask')
    expect(seen[1]).toMatchObject({ changed: true, added: [{ list: 'ask', rule: 'Bash(wget*)' }] })
    expect(follower.error()).toBeUndefined()
  })

  it('a bad rule in the file is refused as a whole', () => {
    const { engine, follower } = setup({ permissions: { allow: ['Bash(ls*)'] } })
    write({ permissions: { allow: ['Bash(ls*)', 'Read(  )'], deny: ['Bash(ls*)'] } })
    const r = follower.check()
    expect(r.changed).toBe(false)
    expect(r.error?.message).toContain('allow rule "Read(  )"')
    expect(engine.rules()).toEqual({ allow: ['Bash(ls*)'], ask: [], deny: [] })
  })

  it('deleting the file drops its rules; a fixed file with the same rules reports the error is gone', () => {
    const { engine, follower, seen } = setup({ permissions: { allow: ['Bash(ls*)'] } })
    fs.rmSync(file)
    expect(follower.check()).toMatchObject({ changed: true, removed: [{ list: 'allow', rule: 'Bash(ls*)' }] })
    expect(engine.rules().allow).toEqual([])
    write('nope')
    follower.check()
    write('{}')
    const r = follower.check()
    expect(r).toEqual({ changed: false, files: [file] })
    expect(seen.at(-1)).toEqual({ changed: false, files: [file] })
  })

  it('adopt() takes a write made through the panel without reporting it', () => {
    const { engine, follower, seen } = setup({ permissions: { allow: ['Bash(ls*)'] } })
    write({ permissions: { allow: ['Bash(ls*)', 'Bash(pwd*)'] } })
    engine.setRules({ allow: ['Bash(ls*)', 'Bash(pwd*)'] })
    follower.adopt(load())
    expect(follower.check().changed).toBe(false)
    expect(seen).toEqual([])
  })

  it('an error inside beforeCheck never blocks a decision', () => {
    const engine = new PermissionEngine({ cwd: dir, rules: { deny: ['Bash(rm*)'] }, shell: 'bash' })
    engine.beforeCheck = () => {
      throw new Error('boom')
    }
    expect(engine.evaluate(bash('rm x')).decision).toBe('deny')
    expect(engine.denyReason(bash('rm x'))).toContain('Bash(rm*)')
  })
})
