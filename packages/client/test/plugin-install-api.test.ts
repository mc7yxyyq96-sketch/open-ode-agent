import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installPlugin } from '@ode/core'
import { startServer, type PluginOp, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const write = (f: string, t: string) => {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, t)
}
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e.x', ...a], { cwd, stdio: 'pipe' }).toString().trim()
function plugin(dir: string, name: string, version = '1.0.0', skill = 'restock') {
  write(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version, description: `${name} helpers`, author: { name: 'Northwind' }, license: 'MIT' }))
  write(path.join(dir, 'skills', skill, 'SKILL.md'), `---\nname: ${skill}\ndescription: ${skill} skill\n---\nUse ${skill}.\n`)
  write(path.join(dir, 'commands', 'report.md'), '---\ndescription: Report\nargument-hint: <what>\n---\nReport $ARGUMENTS\n')
  return dir
}

describe('BL-080b plugin write API', () => {
  it('previews, installs with progress, updates a git plugin, and removes it', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pli-home-'))
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pli-ws-'))
    const src = plugin(fs.mkdtempSync(path.join(os.tmpdir(), 'pli-src-')), 'shop-tools')
    write(path.join(src, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo bye' }] }] } }))
    git(src, 'init', '-q', '-b', 'main')
    git(src, 'add', '-A')
    git(src, 'commit', '-qm', 'one')
    const s = await startServer({ home, env: {}, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    const pv = await c.previewPlugin({ source: `file://${src}#main` })
    expect(pv).toMatchObject({
      name: 'shop-tools',
      version: '1.0.0',
      author: 'Northwind',
      source: `file://${src}#main`,
      skills: [{ name: 'restock', description: 'restock skill' }],
      commands: [{ name: 'shop-tools:report', description: 'Report', argumentHint: '<what>' }],
      hookCommands: [{ event: 'Stop', command: 'echo bye' }],
    })
    expect(pv.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(pv.installed).toBeUndefined()
    expect((await c.plugins()).installed).toEqual([])

    const seen: PluginOp[] = []
    const op0 = await c.installPlugin({ source: `file://${src}#main` })
    expect(op0).toMatchObject({ kind: 'install', status: 'running', plan: ['fetch', 'checkout', 'read', 'copy', 'verify', 'save'] })
    const op = await c.waitPluginOp(op0, (o) => seen.push(o), { intervalMs: 20 })
    expect(op.status).toBe('done')
    expect(op.steps.map((x) => x.step)).toEqual(['fetch', 'checkout', 'read', 'copy', 'verify', 'save'])
    expect(op.steps[0]).toMatchObject({ label: 'Fetch source' })
    expect(op).toMatchObject({ name: 'shop-tools', replaced: false, plugin: { name: 'shop-tools', status: 'enabled', skills: ['shop-tools:restock'] } })
    expect(seen.at(-1)?.status).toBe('done')
    expect((await c.pluginOps()).ops[0]!.id).toBe(op.id)
    expect((await c.skills(ws)).map((x) => x.name)).toContain('shop-tools:restock')

    // second install of the same name fails inside the op (needs force)
    const dup = await c.waitPluginOp(await c.installPlugin({ source: `file://${src}#main` }), undefined, { intervalMs: 20 })
    expect(dup).toMatchObject({ status: 'failed' })
    expect(dup.error).toMatch(/already installed/)
    expect((await c.previewPlugin({ source: `file://${src}#main` })).installed).toMatchObject({ version: '1.0.0', sameDigest: true })

    // update picks up a new commit
    plugin(src, 'shop-tools', '1.1.0', 'pricing')
    git(src, 'add', '-A')
    git(src, 'commit', '-qm', 'two')
    const up = await c.waitPluginOp(await c.updatePlugin('shop-tools'), undefined, { intervalMs: 20 })
    expect(up).toMatchObject({ kind: 'update', status: 'done', replaced: true, previous: { version: '1.0.0' }, plugin: { version: '1.1.0' } })
    expect(up.plugin?.skills.sort()).toEqual(['shop-tools:pricing', 'shop-tools:restock'])

    // remove: the store copy goes, the source stays
    expect(await c.removePlugin('shop-tools')).toEqual({ removed: 'shop-tools' })
    expect((await c.plugins()).installed).toEqual([])
    expect(fs.existsSync(path.join(home, '.ode', 'plugins', 'store', 'shop-tools'))).toBe(false)
    expect(fs.existsSync(path.join(src, '.claude-plugin', 'plugin.json'))).toBe(true)
    expect((await c.skills(ws)).map((x) => x.name)).not.toContain('shop-tools:restock')
  })

  it('validates input and reports errors', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pli-home-'))
    const s = await startServer({ home, env: {}, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    await expect(c.previewPlugin({ source: '' })).rejects.toThrow(/folder path or a git URL/)
    await expect(c.previewPlugin({ source: 'relative/dir' })).rejects.toThrow(/absolute/)
    await expect(c.previewPlugin({ source: '/definitely/not/here' })).rejects.toThrow(/No plugin folder/)
    await expect(c.installPlugin({ source: 'relative/dir' })).rejects.toThrow(/absolute/)
    const failed = await c.waitPluginOp(await c.installPlugin({ source: '/definitely/not/here' }), undefined, { intervalMs: 20 })
    expect(failed).toMatchObject({ status: 'failed', steps: [{ step: 'fetch' }] })
    expect(failed.plan).not.toContain('checkout')
    await expect(c.updatePlugin('ghost')).rejects.toThrow(/not installed/)
    await expect(c.removePlugin('ghost')).rejects.toThrow(/not installed/)
    await expect(c.pluginOp('nope')).rejects.toThrow(/no such operation/)
  })

  it('a session can pick which plugins it loads (kept after reopening)', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pli-home-'))
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pli-ws-'))
    await installPlugin({ home, source: plugin(fs.mkdtempSync(path.join(os.tmpdir(), 'pli-a-')), 'shop-tools') })
    await installPlugin({ home, source: plugin(fs.mkdtempSync(path.join(os.tmpdir(), 'pli-b-')), 'docs-kit', '1.0.0', 'changelog') })
    const script = { turns: [[{ toolCalls: [{ name: 'Skill', input: { name: 'shop-tools:restock' } }] }, { text: 'ok' }]] }
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    await expect(c.createSession({ cwd: ws, provider: 'mock', plugins: ['ghost'] })).rejects.toThrow(/not installed: ghost/)
    const d = await c.createSession({ cwd: ws, provider: 'mock', mode: 'auto', plugins: ['docs-kit'] })
    expect(d.meta.plugins).toEqual(['docs-kit'])
    const events: WireEvent[] = []
    const done = new Promise<void>((resolve) => {
      const sub = c.subscribe(d.meta.id, (e) => {
        events.push(e)
        if (e.type === 'done') {
          sub.close()
          resolve()
        }
      })
    })
    await c.send(d.meta.id, 'restock')
    await done
    const res = events.find((e) => e.type === 'tool.result') as any
    expect(res).toMatchObject({ name: 'Skill', isError: true })
    expect(res.output).toMatch(/shop-tools:restock/)
    await s.close()
    servers.splice(servers.indexOf(s), 1)

    // reopened by a new server on the same home: still only docs-kit
    const script2 = { turns: [[{ text: 'first turn' }], [{ toolCalls: [{ name: 'Skill', input: { name: 'docs-kit:changelog' } }, { name: 'Skill', input: { name: 'shop-tools:restock' } }] }, { text: 'ok' }]] }
    const s2 = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script2 as any }, heartbeatMs: 50 })
    servers.push(s2)
    const c2 = new AgentClient(s2.url, s2.token)
    expect((await c2.getSession(d.meta.id)).meta.plugins).toEqual(['docs-kit'])
    const ev2: WireEvent[] = []
    const done2 = new Promise<void>((resolve) => {
      const sub = c2.subscribe(d.meta.id, (e) => {
        ev2.push(e)
        if (e.type === 'done') {
          sub.close()
          resolve()
        }
      })
    })
    await c2.send(d.meta.id, 'both')
    await done2
    const results = ev2.filter((e) => e.type === 'tool.result') as any[]
    expect(results.map((r) => r.isError)).toEqual([false, true])
  })
})
