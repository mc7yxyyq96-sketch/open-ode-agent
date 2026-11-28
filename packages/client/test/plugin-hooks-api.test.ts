import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installPlugin } from '@ode/core'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const write = (f: string, t: string) => {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, t)
}

function guardPlugin(src: string) {
  write(path.join(src, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'notes-guard', version: '1.0.0' }))
  write(path.join(src, 'guard.cjs'), "const i = JSON.parse(require('fs').readFileSync(0, 'utf8'));\nif (/notes/.test(i.tool_input.command)) { process.stderr.write('notes.txt is guarded'); process.exit(2) }\n")
  write(path.join(src, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/guard.cjs"' }] }] } }))
}

describe('BL-080c plugin hook trust over the API', () => {
  it('lists hook state and commands, trusts (pinned to the reviewed digest), runs trusted hooks in sessions, untrusts', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plh-home-'))
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'plh-ws-'))
    const src = fs.mkdtempSync(path.join(os.tmpdir(), 'plh-src-'))
    fs.writeFileSync(path.join(ws, 'notes.txt'), 'keep\n')
    guardPlugin(src)
    await installPlugin({ source: src, home })
    const script = { turns: [[{ toolCalls: [{ name: 'Bash', input: { command: 'rm notes.txt' } }] }, { text: 'ok' }]] }
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    const p = (await c.plugins()).installed[0]
    expect(p).toMatchObject({ name: 'notes-guard', hooks: 'untrusted', hasHooks: true })
    expect(p.hookCommands).toEqual([{ event: 'PreToolUse', matcher: 'Bash', command: 'node "${CLAUDE_PLUGIN_ROOT}/guard.cjs"' }])

    await expect(c.setPluginHooksTrusted('nope', true)).rejects.toThrow(/not installed/)
    await expect(c.setPluginHooksTrusted('notes-guard', true, 'sha256:old')).rejects.toThrow(/changed since you reviewed/)
    const r = await c.setPluginHooksTrusted('notes-guard', true, p.digest)
    expect(r.plugin).toMatchObject({ hooks: 'trusted' })

    const id = (await c.createSession({ cwd: ws, provider: 'mock', mode: 'auto' })).meta.id
    const events: WireEvent[] = []
    const done = new Promise<void>((resolve) => {
      const sub = c.subscribe(id, (e) => {
        events.push(e)
        if (e.type === 'done') {
          sub.close()
          resolve()
        }
      })
    })
    await c.send(id, 'clean up')
    await done
    expect(events.find((e) => e.type === 'hook.result')).toMatchObject({ event: 'PreToolUse', outcome: 'blocked', plugin: 'notes-guard' })
    expect(fs.existsSync(path.join(ws, 'notes.txt'))).toBe(true)

    expect((await c.setPluginHooksTrusted('notes-guard', false)).plugin).toMatchObject({ hooks: 'untrusted' })
    expect((await c.plugins()).installed[0].hooks).toBe('untrusted')
  })

  it('install with trustHooks pins the installed files', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plh-home-'))
    const src = fs.mkdtempSync(path.join(os.tmpdir(), 'plh-src-'))
    guardPlugin(src)
    const s = await startServer({ home, env: {}, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const op = await c.waitPluginOp(await c.installPlugin({ source: src, trustHooks: true }), undefined, { intervalMs: 20 })
    expect(op.status).toBe('done')
    expect((await c.plugins()).installed[0].hooks).toBe('trusted')
  })
})
