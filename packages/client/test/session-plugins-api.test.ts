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
function plugin(name: string, skill: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `spl-${name}-`))
  write(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version: '1.0.0', description: `${name} helpers` }))
  write(path.join(dir, 'skills', skill, 'SKILL.md'), `---\nname: ${skill}\ndescription: ${skill} skill\n---\nUse ${skill}.\n`)
  return dir
}
async function turn(c: AgentClient, id: string, text: string) {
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
  await c.send(id, text)
  await done
  return events
}

describe('BL-080d per-session plugin pick', () => {
  it('PATCH plugins narrows, widens and clears the pick; skills?session= follows it', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spl-home-'))
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'spl-ws-'))
    await installPlugin({ home, source: plugin('shop-tools', 'restock') })
    await installPlugin({ home, source: plugin('docs-kit', 'changelog') })
    const call = (name: string) => [{ toolCalls: [{ name: 'Skill', input: { name } }] }, { text: 'ok' }]
    const script = { turns: [call('docs-kit:changelog'), call('docs-kit:changelog'), call('docs-kit:changelog')] }
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const d = await c.createSession({ cwd: ws, provider: 'mock', mode: 'auto' })
    expect(d.meta.plugins).toBeUndefined()
    const pluginSkills = async (sid?: string) => (await c.skills(ws, sid)).filter((x) => x.plugin).map((x) => x.name).sort()
    expect(await pluginSkills(d.meta.id)).toEqual(['docs-kit:changelog', 'shop-tools:restock'])

    // validation: bad shapes and unknown names change nothing
    await expect(c.updateSession(d.meta.id, { plugins: 'docs-kit' as any })).rejects.toThrow(/list of plugin names or null/)
    await expect(c.updateSession(d.meta.id, { plugins: ['ghost'] })).rejects.toThrow(/not installed: ghost/)
    expect((await c.getSession(d.meta.id)).meta.plugins).toBeUndefined()

    // narrow to shop-tools: docs-kit's skill is gone for this session only
    const n = await c.updateSession(d.meta.id, { plugins: ['shop-tools', 'shop-tools'] })
    expect(n.meta.plugins).toEqual(['shop-tools'])
    expect(await pluginSkills(d.meta.id)).toEqual(['shop-tools:restock'])
    expect(await pluginSkills()).toEqual(['docs-kit:changelog', 'shop-tools:restock'])
    let r = (await turn(c, d.meta.id, 'one')).find((e) => e.type === 'tool.result') as any
    expect(r).toMatchObject({ name: 'Skill', isError: true })

    // an empty pick = no plugins at all
    expect((await c.updateSession(d.meta.id, { plugins: [] })).meta.plugins).toEqual([])
    expect(await pluginSkills(d.meta.id)).toEqual([])

    // null clears the pick: every enabled plugin again, from the next turn
    const cleared = await c.updateSession(d.meta.id, { plugins: null })
    expect(cleared.meta.plugins).toBeUndefined()
    r = (await turn(c, d.meta.id, 'two')).find((e) => e.type === 'tool.result') as any
    expect(r).toMatchObject({ name: 'Skill', isError: false })
    // the earlier messages are still there after the rebuild
    expect((await c.getSession(d.meta.id)).messages.filter((m) => m.role === 'user').length).toBe(2)
  })

  it('refuses to change plugins while a turn runs', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spl-home-'))
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'spl-ws-'))
    await installPlugin({ home, source: plugin('shop-tools', 'restock') })
    const script = { turns: [[{ text: 'a slow answer '.repeat(40) }]] }
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any, mockChunkDelayMs: 20 }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const d = await c.createSession({ cwd: ws, provider: 'mock' })
    const done = turn(c, d.meta.id, 'go')
    await new Promise((r) => setTimeout(r, 60))
    await expect(c.updateSession(d.meta.id, { plugins: [] })).rejects.toThrow(/during a turn/)
    await done
    expect((await c.updateSession(d.meta.id, { plugins: [] })).meta.plugins).toEqual([])
  })
})
