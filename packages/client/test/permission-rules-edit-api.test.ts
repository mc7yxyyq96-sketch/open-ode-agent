// BL-216: add / remove / edit permission rules from the Permissions panel (POST /permissions/rules/change)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
const userFile = () => path.join(home, '.ode', 'settings.json')
const projFile = () => path.join(dir, '.ode', 'settings.json')
const localFile = () => path.join(dir, '.ode', 'settings.local.json')
const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'))
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-home-'))
  fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
  fs.writeFileSync(userFile(), JSON.stringify({ model: 'keep-me', permissions: { allow: ['Bash(ls*)'] } }))
  fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
  fs.writeFileSync(projFile(), JSON.stringify({ hooks: {}, permissions: { defaultMode: 'default', allow: ['Bash(npm test*)'], deny: ['Bash(git push*)'] } }))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

const turn = [{ toolCalls: [{ name: 'Bash', input: { command: 'echo hello-edit' } }] }, { text: 'done' }]
const script = { turns: [turn, turn, turn] }

async function boot() {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  const c = new AgentClient(s.url, s.token)
  const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
  return { s, c, id }
}

/** send one message; answer approvals with `answer`; resolve with how many approvals were asked */
function runTurn(c: AgentClient, id: string, answer: 'approve_always' | 'approve' = 'approve') {
  let asked = 0
  const done = new Promise<number>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      if (e.type === 'permission.request') asked++, void c.answer(id, (e as any).requestId, { decision: answer })
      if (e.type === 'done') {
        sub.close()
        resolve(asked)
      }
    })
  })
  return c.send(id, 'go').then(() => done)
}

describe('changing permission rules over the API', () => {
  it('adds a rule to the local file (created), keeping other keys, and the test box sees it', async () => {
    const { c, id } = await boot()
    expect((await c.permissionCheck(id, { command: 'make build', shell: 'bash' })).explanation.result.decision).toBe('ask')
    const r = await c.changePermissionRules(id, { add: { list: 'allow', rule: '  Bash(make*)  ', source: 'local' } })
    expect(r.changed).toBe(true)
    expect(r.wrote).toEqual([localFile()])
    expect(read(localFile())).toEqual({ permissions: { allow: ['Bash(make*)'] } })
    expect(r.rules).toContainEqual({ list: 'allow', rule: 'Bash(make*)', source: 'local' })
    expect(r.files.find((f) => f.source === 'local')!.exists).toBe(true)
    expect((await c.permissionCheck(id, { command: 'make build', shell: 'bash' })).explanation.result.decision).toBe('allow')
    // the same rule again changes nothing and writes nothing
    const again = await c.changePermissionRules(id, { add: { list: 'allow', rule: 'Bash(make*)', source: 'local' } })
    expect(again.changed).toBe(false)
    expect(again.wrote).toEqual([])
    expect(read(localFile()).permissions.allow).toEqual(['Bash(make*)'])
  })

  it('removes a rule from a file and keeps the rest of the file', async () => {
    const { c, id } = await boot()
    const r = await c.changePermissionRules(id, { remove: { list: 'deny', rule: 'Bash(git push*)', source: 'project' } })
    expect(r.changed).toBe(true)
    expect(read(projFile())).toEqual({ hooks: {}, permissions: { defaultMode: 'default', allow: ['Bash(npm test*)'] } })
    expect(r.rules.some((x) => x.rule === 'Bash(git push*)')).toBe(false)
    // removing it again: it isn't there any more
    await expect(c.changePermissionRules(id, { remove: { list: 'deny', rule: 'Bash(git push*)', source: 'project' } })).rejects.toThrow(/any more|409/)
  })

  it('edits a rule across files and lists in one go (both or neither)', async () => {
    const { c, id } = await boot()
    const r = await c.changePermissionRules(id, {
      remove: { list: 'allow', rule: 'Bash(ls*)', source: 'user' },
      add: { list: 'ask', rule: 'Bash(ls -la*)', source: 'project' },
    })
    expect(r.changed).toBe(true)
    expect(r.wrote.sort()).toEqual([projFile(), userFile()].sort())
    expect(read(userFile())).toEqual({ model: 'keep-me' })
    expect(read(projFile()).permissions.ask).toEqual(['Bash(ls -la*)'])
    // a bad new rule: nothing is written, the old rule stays
    const before = fs.readFileSync(projFile(), 'utf8')
    await expect(c.changePermissionRules(id, { remove: { list: 'allow', rule: 'Bash(npm test*)', source: 'project' }, add: { list: 'allow', rule: 'Bash(', source: 'project' } })).rejects.toThrow(/Tool\(pattern\)|400/)
    expect(fs.readFileSync(projFile(), 'utf8')).toBe(before)
    // a rule that's gone: nothing is written either
    await expect(c.changePermissionRules(id, { remove: { list: 'allow', rule: 'Bash(nope*)', source: 'project' }, add: { list: 'allow', rule: 'Bash(x*)', source: 'local' } })).rejects.toThrow(/409|any more/)
    expect(fs.existsSync(localFile())).toBe(false)
  })

  it('revokes a "This chat" rule: the next command asks again, mid-session, without a restart', async () => {
    const { c, id } = await boot()
    expect(await runTurn(c, id, 'approve_always')).toBe(1)
    const rules = await c.permissionRules(id)
    const mine = rules.rules.find((r) => r.source === 'session')!
    expect(mine.rule).toMatch(/^Bash\(echo/)
    expect(await runTurn(c, id)).toBe(0) // allowed by the chat rule
    const r = await c.changePermissionRules(id, { remove: { list: 'allow', rule: mine.rule, source: 'session' } })
    expect(r.rules.some((x) => x.source === 'session')).toBe(false)
    expect(r.wrote).toEqual([])
    expect(await runTurn(c, id)).toBe(1) // asks again
  })

  it('keeps "This chat" rules when a file changes, and other open chats get the new file rules', async () => {
    const { c, id } = await boot()
    await runTurn(c, id, 'approve_always')
    const other = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    await runTurn(c, other)
    expect((await c.permissionCheck(other, { command: 'git push', shell: 'bash' })).explanation.result.decision).toBe('deny')
    await c.changePermissionRules(id, { remove: { list: 'deny', rule: 'Bash(git push*)', source: 'project' }, add: { list: 'ask', rule: 'Bash(git push*)', source: 'local' } })
    expect((await c.permissionCheck(other, { command: 'git push', shell: 'bash' })).explanation.result.decision).toBe('ask')
    const mine = (await c.permissionRules(id)).rules
    expect(mine.filter((r) => r.source === 'session')).toHaveLength(1)
    expect(mine).toContainEqual({ list: 'ask', rule: 'Bash(git push*)', source: 'local' })
    // and saving a chat rule to a file moves it (one copy, from the file)
    const chatRule = mine.find((r) => r.source === 'session')!
    const moved = await c.changePermissionRules(id, { remove: { list: 'allow', rule: chatRule.rule, source: 'session' }, add: { list: 'allow', rule: chatRule.rule, source: 'local' } })
    expect(moved.rules.filter((r) => r.rule === chatRule.rule)).toEqual([{ list: 'allow', rule: chatRule.rule, source: 'local' }])
  })

  it('rejects bad input', async () => {
    const { c, id } = await boot()
    await expect(c.changePermissionRules(id, {})).rejects.toThrow(/remove or add|400/)
    await expect(c.changePermissionRules(id, { add: { list: 'maybe' as any, rule: 'Bash', source: 'local' } })).rejects.toThrow(/list must be|400/)
    await expect(c.changePermissionRules(id, { add: { list: 'allow', rule: 'Bash', source: 'bot' as any } })).rejects.toThrow(/source must be|400/)
    await expect(c.changePermissionRules(id, { add: { list: 'allow', rule: 'Bash()', source: 'local' } })).rejects.toThrow(/brackets are empty|400/)
    await expect(c.changePermissionRules(id, { add: { list: 'allow', rule: 'Bash(a\nb)', source: 'local' } })).rejects.toThrow(/one line|400/)
    // a rule just for this chat: no file is written
    const chat = await c.changePermissionRules(id, { add: { list: 'allow', rule: 'Bash(make*)', source: 'session' } })
    expect(chat.wrote).toEqual([])
    expect(chat.rules).toContainEqual({ list: 'allow', rule: 'Bash(make*)', source: 'session' })
    expect(fs.existsSync(localFile())).toBe(false)
    await expect(c.changePermissionRules(id, { remove: { list: 'deny', rule: 'Bash(make*)', source: 'session' } })).rejects.toThrow(/any more|409/)
    fs.writeFileSync(localFile(), '{ broken')
    await expect(c.changePermissionRules(id, { add: { list: 'allow', rule: 'Bash(make*)', source: 'local' } })).rejects.toThrow(/Invalid JSON|400/)
    expect(fs.readFileSync(localFile(), 'utf8')).toBe('{ broken')
    await expect(c.changePermissionRules('nope', { add: { list: 'allow', rule: 'Bash', source: 'local' } })).rejects.toThrow(/not found|404/)
  })
})
