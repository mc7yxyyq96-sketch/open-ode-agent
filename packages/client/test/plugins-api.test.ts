import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installPlugin, setPluginSkillEnabled } from '@ode/core'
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

describe('plugins over the API', () => {
  it('lists installed plugins, merges plugin skills, scopes by workspace, and sessions can use plugin skills', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-home-'))
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-ws-'))
    const off = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-off-'))
    const src = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-src-'))
    write(path.join(src, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'docs-kit', version: '0.3.0', description: 'Docs helpers' }))
    write(path.join(src, 'skills', 'changelog', 'SKILL.md'), '---\nname: changelog\ndescription: Write a changelog entry\n---\nUse Keep a Changelog headings.\n')
    write(path.join(src, 'skills', 'tone', 'SKILL.md'), '---\nname: tone\ndescription: Tone check\n---\nBe direct.\n')
    write(path.join(src, 'commands', 'release-notes.md'), 'Draft release notes for $ARGUMENTS\n')
    write(path.join(src, 'hooks', 'hooks.json'), '{"hooks":{}}')
    await installPlugin({ source: src, home })
    setPluginSkillEnabled('docs-kit', 'tone', false, home)
    write(path.join(off, '.ode', 'settings.json'), JSON.stringify({ enabledPlugins: { 'docs-kit@local': false } }))

    const script = { turns: [[{ toolCalls: [{ name: 'Skill', input: { name: 'docs-kit:changelog' } }] }, { text: 'ok' }]] }
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    const all = await c.plugins()
    expect(all.loaded).toBeUndefined()
    expect(all.installed).toHaveLength(1)
    expect(all.installed[0]).toMatchObject({
      name: 'docs-kit',
      version: '0.3.0',
      description: 'Docs helpers',
      source: src,
      status: 'enabled',
      enabled: true,
      disabledSkills: ['tone'],
      skills: ['docs-kit:changelog'],
      commands: ['docs-kit:release-notes'],
      hasHooks: true,
    })
    expect((await c.plugins(ws)).loaded).toEqual(['docs-kit'])
    const offRes = await c.plugins(off)
    expect(offRes.loaded).toEqual([])
    expect(offRes.skipped?.[0]?.name).toBe('docs-kit')
    await expect(c.plugins('relative/dir')).rejects.toThrow(/absolute/)

    const skills = await c.skills(ws)
    expect(skills.find((x) => x.name === 'docs-kit:changelog')).toMatchObject({ plugin: 'docs-kit' })
    expect(skills.some((x) => x.name === 'docs-kit:tone')).toBe(false)
    expect((await c.skills(off)).some((x) => x.plugin)).toBe(false)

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
    await c.send(id, 'add a changelog entry')
    await done
    const end = events.find((e) => e.type === 'tool.result') as any
    expect(end).toMatchObject({ name: 'Skill', isError: false })
    expect(end.output).toContain('Keep a Changelog')
  })

  it('BL-081: details for the Extensions page, skill and plugin toggles, and sub-agent roles', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-home-'))
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-ws-'))
    const src = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-src-'))
    write(
      path.join(src, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'shop-tools', version: '1.0.0', description: 'Shop helpers', author: { name: 'Northwind' }, license: 'MIT', keywords: ['commerce', 7], examples: ['Reorder low stock'], requires: { env: ['SHOP_TOKEN_X'] } }),
    )
    write(path.join(src, 'skills', 'restock', 'SKILL.md'), '---\nname: restock\ndescription: Plan restocking\n---\nbody\n')
    write(path.join(src, 'skills', 'pricing', 'SKILL.md'), '---\nname: pricing\ndescription: Check margins\n---\nbody\n')
    write(path.join(src, 'commands', 'restock.md'), '---\ndescription: Reorder report\nargument-hint: <category>\n---\nReport $ARGUMENTS\n')
    write(path.join(src, 'agents', 'auditor.md'), '---\nname: auditor\ndescription: Audits stock\ntools: Read, Grep\n---\nAudit.\n')
    write(path.join(ws, '.ode', 'agents', 'docs.md'), '---\nname: docs\ndescription: Update docs\ntools: Read, Edit\n---\nDocs only.\n')
    await installPlugin({ source: src, home })
    const s = await startServer({ home, env: {}, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    const p = (await c.plugins(ws)).installed[0]
    expect(p).toMatchObject({
      author: 'Northwind',
      license: 'MIT',
      keywords: ['commerce'],
      examples: ['Reorder low stock'],
      missingEnv: ['SHOP_TOKEN_X'],
      skillInfo: [
        { name: 'pricing', description: 'Check margins', enabled: true },
        { name: 'restock', description: 'Plan restocking', enabled: true },
      ],
      commandInfo: [{ name: 'shop-tools:restock', description: 'Reorder report', argumentHint: '<category>' }],
      agentInfo: [{ name: 'shop-tools-auditor', description: 'Audits stock', tools: ['Read', 'Grep'] }],
      errors: [],
    })

    // one skill off: still listed in skillInfo (so it can be turned back on), gone from the workspace skills
    const r1 = await c.setPluginEnabled('shop-tools', false, 'pricing')
    expect(r1.plugin?.skillInfo.map((x) => `${x.name}:${x.enabled}`)).toEqual(['pricing:false', 'restock:true'])
    expect(r1.plugin?.skills).toEqual(['shop-tools:restock'])
    expect((await c.skills(ws)).map((x) => x.name)).not.toContain('shop-tools:pricing')
    await c.setPluginEnabled('shop-tools', true, 'pricing')
    expect((await c.skills(ws)).map((x) => x.name)).toContain('shop-tools:pricing')
    await expect(c.setPluginEnabled('shop-tools', false, 'nope')).rejects.toThrow(/no skill/)

    // roles: built-ins, the project role, and the plugin's role
    let roles = (await c.roles(ws)).roles
    expect(roles.find((r) => r.name === 'explore')?.source).toBe('builtin')
    expect(roles.find((r) => r.name === 'docs')).toMatchObject({ source: 'project', tools: ['Read', 'Edit'] })
    expect(roles.find((r) => r.name === 'shop-tools-auditor')).toMatchObject({ source: 'plugin', plugin: 'shop-tools' })

    // whole plugin off
    const r2 = await c.setPluginEnabled('shop-tools', false)
    expect(r2.plugin).toMatchObject({ enabled: false, status: 'disabled' })
    expect((await c.plugins(ws)).loaded).toEqual([])
    roles = (await c.roles(ws)).roles
    expect(roles.some((r) => r.source === 'plugin')).toBe(false)
    await c.setPluginEnabled('shop-tools', true)
    expect((await c.plugins(ws)).loaded).toEqual(['shop-tools'])

    await expect(c.setPluginEnabled('ghost', true)).rejects.toThrow(/not installed/)
    await expect(c.roles('rel/dir')).rejects.toThrow(/absolute/)
    const bad = await fetch(`${s.url}/api/plugins/shop-tools/enabled`, { method: 'POST', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: '{"enabled":"yes"}' })
    expect(bad.status).toBe(400)
  })
})
