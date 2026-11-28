// BL-214: the Permissions panel's "Rules & test" view — rules in force with their source, and a dry-run command check
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, permissionRuleSources, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-home-'))
  fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
  fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(ls*)'] } }))
  fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, '.ode', 'settings.json'),
    JSON.stringify({ permissions: { allow: ['Bash(npm test*)'], ask: ['Bash(npm publish*)'], deny: ['Bash(git push*)', 'Bash(Remove-Item*)'] } }),
  )
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

const script = { turns: [[{ toolCalls: [{ name: 'Bash', input: { command: 'echo hello-rules' } }] }, { text: 'done' }]] }

async function boot() {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  const c = new AgentClient(s.url, s.token)
  const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
  return { s, c, id }
}

describe('permission rules over the API', () => {
  it('lists the rules in force with where each one comes from, including "Allow always" answers', async () => {
    const { c, id } = await boot()
    const before = await c.permissionRules(id)
    expect(before.sessionId).toBe(id)
    expect(['bash', 'powershell', 'cmd']).toContain(before.shell)
    expect(before.rules).toEqual(
      expect.arrayContaining([
        { list: 'allow', rule: 'Bash(ls*)', source: 'user' },
        { list: 'allow', rule: 'Bash(npm test*)', source: 'project' },
        { list: 'ask', rule: 'Bash(npm publish*)', source: 'project' },
        { list: 'deny', rule: 'Bash(git push*)', source: 'project' },
      ]),
    )
    expect(before.rules.some((r) => r.source === 'session')).toBe(false)
    expect(before.files.map((f) => [f.source, f.exists])).toEqual([
      ['user', true],
      ['project', true],
      ['local', false],
    ])

    // answering "Allow always" adds a rule that only lives in this chat
    const done = new Promise<void>((resolve) => {
      const sub = c.subscribe(id, (e) => {
        if (e.type === 'permission.request') void c.answer(id, (e as any).requestId, { decision: 'approve_always' })
        if (e.type === 'done') {
          sub.close()
          resolve()
        }
      })
    })
    await c.send(id, 'go')
    await done
    const after = await c.permissionRules(id)
    const session = after.rules.filter((r) => r.source === 'session')
    expect(session.length).toBe(1)
    expect(session[0]!.list).toBe('allow')
    expect(session[0]!.rule).toMatch(/^Bash\(echo/)
    // and the test box sees it
    const chk = await c.permissionCheck(id, { command: 'echo hello-rules' })
    expect(chk.explanation.result.decision).toBe('allow')
  })

  it('explains a command line part by part without running it, in the shell you pick', async () => {
    const { c, id } = await boot()
    const r = await c.permissionCheck(id, { command: '  npm test && git push origin main  ', shell: 'bash' })
    expect(r.command).toBe('npm test && git push origin main')
    expect(r.explanation.shell).toBe('bash')
    expect(r.explanation.result.decision).toBe('deny')
    expect(r.explanation.commands.map((x) => [x.command, x.rule?.list, x.rule?.raw])).toEqual([
      ['npm test', 'allow', 'Bash(npm test*)'],
      ['git push origin main', 'deny', 'Bash(git push*)'],
    ])

    const ok = await c.permissionCheck(id, { command: 'npm test', shell: 'bash' })
    expect(ok.explanation.result.decision).toBe('allow')
    const ask = await c.permissionCheck(id, { command: 'npm publish', shell: 'bash' })
    expect(ask.explanation.result.decision).toBe('ask')

    // PowerShell aliases match rules written with the full cmdlet name (BL-213)
    const ps = await c.permissionCheck(id, { command: 'del -r -fo .\\dist', shell: 'powershell' })
    expect(ps.explanation.shell).toBe('powershell')
    expect(ps.explanation.result.decision).toBe('deny')

    // mode override: a command no rule covers asks in default mode and runs in auto mode; deny still wins
    const plain = await c.permissionCheck(id, { command: 'make build', shell: 'bash' })
    expect(plain.mode).toBe('default')
    expect(plain.explanation.result.decision).toBe('ask')
    const auto = await c.permissionCheck(id, { command: 'make build', shell: 'bash', mode: 'auto' })
    expect(auto.mode).toBe('auto')
    expect(auto.explanation.result.decision).toBe('allow')
    expect((await c.permissionCheck(id, { command: 'git push', shell: 'bash', mode: 'auto' })).explanation.result.decision).toBe('deny')

    // nothing was run
    expect(fs.readdirSync(dir)).toEqual(['.ode'])
  })

  it('rejects bad input and unknown chats', async () => {
    const { c, id } = await boot()
    await expect(c.permissionCheck(id, { command: '   ' })).rejects.toThrow(/command is required|400/)
    await expect(c.permissionCheck(id, { command: 'x'.repeat(4001) })).rejects.toThrow(/too long|400/)
    await expect(c.permissionCheck(id, { command: 'ls', shell: 'zsh' as any })).rejects.toThrow(/shell must be|400/)
    await expect(c.permissionCheck(id, { command: 'ls', mode: 'yolo' as any })).rejects.toThrow(/mode must be|400/)
    await expect(c.permissionRules('nope')).rejects.toThrow(/not found|404/)
    await expect(c.permissionCheck('nope', { command: 'ls' })).rejects.toThrow(/not found|404/)
  })
})

describe('permissionRuleSources', () => {
  it('attributes duplicates in file order, then the rest to this chat', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-src-'))
    try {
      const u = path.join(d, 'u.json')
      const p = path.join(d, 'p.json')
      fs.writeFileSync(u, JSON.stringify({ permissions: { allow: ['Bash(ls*)'] } }))
      fs.writeFileSync(p, JSON.stringify({ permissions: { allow: ['Bash(ls*)'], deny: ['Bash(rm*)'] } }))
      const out = permissionRuleSources(
        { allow: ['Bash(ls*)', 'Bash(ls*)', 'Bash(make*)', 'Bash(echo hi)'], deny: ['Bash(rm*)', 'Bash(sudo*)'], ask: [] },
        [
          { source: 'user', path: u },
          { source: 'project', path: p },
          { source: 'local', path: path.join(d, 'missing.json') },
        ],
      )
      expect(out).toEqual([
        { list: 'deny', rule: 'Bash(rm*)', source: 'project' },
        { list: 'deny', rule: 'Bash(sudo*)', source: 'session' },
        { list: 'allow', rule: 'Bash(ls*)', source: 'user' },
        { list: 'allow', rule: 'Bash(ls*)', source: 'project' },
        { list: 'allow', rule: 'Bash(make*)', source: 'session' },
        { list: 'allow', rule: 'Bash(echo hi)', source: 'session' },
      ])
    } finally {
      fs.rmSync(d, { recursive: true, force: true })
    }
  })
})
