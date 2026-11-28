// BL-218: an open chat follows permission rules edited in its settings files outside the Permissions panel
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
const projFile = () => path.join(dir, '.ode', 'settings.json')
const localFile = () => path.join(dir, '.ode', 'settings.local.json')
const write = (f: string, j: unknown) => fs.writeFileSync(f, typeof j === 'string' ? j : JSON.stringify(j, null, 2))
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-home-'))
  fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
  fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
  write(projFile(), { permissions: { allow: ['Bash(echo*)'] } })
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

const turn = [{ toolCalls: [{ name: 'Bash', input: { command: 'echo hello-follow' } }] }, { text: 'done' }]
const script = { turns: [turn, turn, turn, turn] }

async function boot(rulesWatchMs = 0) {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50, rulesWatchMs })
  servers.push(s)
  const c = new AgentClient(s.url, s.token)
  const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
  return { s, c, id }
}

/** one message; approvals answered `answer`; resolves with [approvals asked, tool results] */
function runTurn(c: AgentClient, id: string, answer: 'approve_always' | 'approve' = 'approve') {
  let asked = 0
  const results: string[] = []
  const done = new Promise<[number, string[]]>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      if (e.type === 'permission.request') asked++, void c.answer(id, (e as any).requestId, { decision: answer })
      if (e.type === 'tool.result') results.push(String((e as any).output ?? (e as any).content ?? JSON.stringify(e)))
      if (e.type === 'done') {
        sub.close()
        resolve([asked, results])
      }
    })
  })
  return c.send(id, 'go').then(() => done)
}

describe('open chats follow permission rules edited by hand', () => {
  it('a deny rule written into the project file stops the next command without restarting the chat', async () => {
    const { c, id } = await boot()
    expect((await runTurn(c, id))[0]).toBe(0) // allowed by the file
    write(projFile(), { permissions: { allow: ['Bash(echo*)'], deny: ['Bash(echo hello*)'] } })
    const [asked, results] = await runTurn(c, id)
    expect(asked).toBe(0)
    expect(results.join('\n')).toMatch(/deny|denied|not allowed|blocked/i)
    expect((await c.permissionCheck(id, { command: 'echo hello', shell: 'bash' })).explanation.result.decision).toBe('deny')
  })

  it("a rule taken out of a file by hand is gone, and isn't listed as the chat's own", async () => {
    write(localFile(), { permissions: { allow: ['Bash(make*)'] } })
    const { c, id } = await boot()
    await runTurn(c, id)
    expect((await c.permissionRules(id)).rules).toContainEqual({ list: 'allow', rule: 'Bash(make*)', source: 'local' })
    write(localFile(), { permissions: {} })
    const r = await c.permissionRules(id)
    expect(r.rules.some((x) => x.rule === 'Bash(make*)')).toBe(false)
    expect((await c.permissionCheck(id, { command: 'make all', shell: 'bash' })).explanation.result.decision).toBe('ask')
  })

  it("keeps the chat's own Allow always rules through an outside edit", async () => {
    write(projFile(), { permissions: {} })
    const { c, id } = await boot()
    expect((await runTurn(c, id, 'approve_always'))[0]).toBe(1)
    write(projFile(), { permissions: { deny: ['Bash(curl*)'] } })
    const r = await c.permissionRules(id)
    expect(r.rules).toContainEqual({ list: 'deny', rule: 'Bash(curl*)', source: 'project' })
    expect(r.rules.filter((x) => x.source === 'session').length).toBe(1)
    expect((await runTurn(c, id))[0]).toBe(0)
  })

  it('a broken file keeps the rules in force and the panel says which file and why', async () => {
    const { c, id } = await boot()
    await runTurn(c, id)
    write(projFile(), '{ "permissions": { "allow": ["Bash(echo*)"], }')
    const r = await c.permissionRules(id)
    expect(r.rulesError).toMatchObject({ file: projFile(), source: 'project', kept: true, message: expect.stringContaining('not valid JSON') })
    expect(r.rules).toContainEqual({ list: 'allow', rule: 'Bash(echo*)', source: 'project' })
    expect((await runTurn(c, id))[0]).toBe(0)
    write(projFile(), { permissions: { allow: ['Bash(echo*)'] } })
    expect((await c.permissionRules(id)).rulesError).toBeUndefined()
  })

  it('a bad rule in a file is reported with the file it is in', async () => {
    write(projFile(), { permissions: { deny: ['Bash()'] } })
    const { c, id } = await boot()
    const r = await c.permissionRules(id)
    expect(r.rulesError).toMatchObject({ file: projFile(), source: 'project', message: expect.stringContaining('deny rule "Bash()"') })
  })

  it('open views get a permissions.rules event for outside edits, not for panel changes', async () => {
    const { c, id } = await boot(40)
    await runTurn(c, id)
    const events: any[] = []
    const sub = c.subscribe(id, (e) => {
      if (e.type === 'permissions.rules') events.push(e)
    })
    await new Promise((r) => setTimeout(r, 150))
    await c.changePermissionRules(id, { add: { list: 'ask', rule: 'Bash(git push*)', source: 'local' } })
    await new Promise((r) => setTimeout(r, 200))
    expect(events).toEqual([])
    write(projFile(), { permissions: { allow: ['Bash(echo*)', 'Bash(ls*)'] } })
    const t0 = Date.now()
    while (!events.length && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 20))
    sub.close()
    expect(events[0]).toMatchObject({
      type: 'permissions.rules',
      changed: true,
      files: [{ path: projFile(), source: 'project' }],
      added: [{ list: 'allow', rule: 'Bash(ls*)' }],
      removed: [],
    })
    // the panel's own rule is still there
    expect((await c.permissionRules(id)).rules).toContainEqual({ list: 'ask', rule: 'Bash(git push*)', source: 'local' })
  })
})
