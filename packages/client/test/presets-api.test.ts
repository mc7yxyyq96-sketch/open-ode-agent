// PS-a 预设 over the API and the phone gateway: built-ins listed, 存为预设 never saves Full access or Auto-review, a
// switch shows its diff first and applies only that plan, instructions reach the model and tool groups really go
// away, a project file only tightens, a phone is held to plan / ask first. ¥0 (mock model).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MemorySessionStore } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'

import { AgentClient, ApiError } from '../src'

const _IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
let home: string
let proj: string
const servers: RunningServer[] = []
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ps-a-api-')))
  proj = path.join(home, 'proj')
  fs.mkdirSync(proj)
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(home, { recursive: true, force: true })
})
async function boot(o: { remote?: boolean; turns?: unknown[]; record?: unknown[] } = {}) {
  const store = new MemorySessionStore()
  const s = await startServer({
    home,
    store,
    skillDirs: [],
    env: { ODE_MOCK_SCRIPT: 'inline' },
    modelOptions: { mockScript: { turns: o.turns ?? [], ...(o.record ? { record: o.record } : {}) } as any },
    ...(o.remote ? { remote: { hostname: '127.0.0.1', addresses: () => ['127.0.0.1'], defaultPort: 0, machine: 'my-box' } } : {}),
  })
  servers.push(s)
  return { s, store, c: new AgentClient(s.url, s.token) }
}
const err = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as ApiError
  }
  throw new Error('expected an error')
}

describe('PS-a presets API', () => {
  it('lists the three read-only built-ins and the tool groups; built-ins cannot be overwritten or deleted', async () => {
    const { c } = await boot()
    const r = await c.presets({ cwd: proj })
    expect(r.presets.map((p) => [p.id, p.source, p.readOnly])).toEqual([
      ['review', 'builtin', true],
      ['code', 'builtin', true],
      ['docs', 'builtin', true],
    ])
    expect(r.presets[0]).toMatchObject({ mode: 'plan', toolsOff: ['edit', 'media'] })
    expect(r.groups.map((g) => g.id)).toEqual(['edit', 'shell', 'web', 'mcp', 'agents', 'media'])
    expect((await err(c.savePreset({ name: '只读审查' }))).status).toBe(409)
    expect((await err(c.savePreset({ name: 'review' }))).status).toBe(409)
    expect((await err(c.deletePreset('review'))).status).toBe(409)
  })

  it('存为预设 saves the chat as it is, but never Full access and never Auto-review', async () => {
    const { c } = await boot()
    const d = await c.createSession({ cwd: proj, provider: 'mock' as any, mode: 'acceptEdits' })
    const r = await c.savePreset({ name: '我的', fromSession: d.meta.id, autoReview: true, fullAccess: true } as any)
    expect(r.preset).toMatchObject({ name: '我的', mode: 'acceptEdits', source: 'user' })
    expect(r.preset.model).toMatch(/^mock\//)
    expect(JSON.stringify(r.preset)).not.toMatch(/autoReview|fullAccess/)
    // hand-written: dangerous keys are dropped and named
    const h = await c.savePreset({ name: 'hand', mode: 'fullAccess', autoReview: true, screen: true, instructions: 'be brief' } as any)
    expect(h.preset.mode).toBeUndefined()
    expect(h.dropped.map((x) => x.key).sort()).toEqual(['autoReview', 'mode', 'screen'])
    const file = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'presets.json'), 'utf8'))
    expect(JSON.stringify(file)).not.toMatch(/autoReview|fullAccess|screen/)
    expect((await c.presets({ cwd: proj })).presets.map((p) => p.name)).toContain('hand')
    await c.deletePreset('hand')
    expect((await c.presets({ cwd: proj })).presets.map((p) => p.name)).not.toContain('hand')
  })

  it('a switch shows its diff first, applies only that plan, and the tools / instructions really change', async () => {
    const { c, store } = await boot()
    const d = await c.createSession({ cwd: proj, provider: 'mock' as any })
    store.get(d.meta.id)!.messages.push({ role: 'user', content: 'hi' }) // not a fresh chat any more
    const p = await c.previewPreset(d.meta.id, '只读审查')
    expect(p.fresh).toBe(false)
    expect(p.changes.find((x) => x.field === 'mode')).toMatchObject({ from: 'default', to: 'plan', effect: 'tighter' })
    expect(p.changes.find((x) => x.field === 'tools')).toMatchObject({ to: 'edit,media', effect: 'tighter' })
    expect((await c.sessionPreset(d.meta.id)).now.mode).toBe('default') // the preview changed nothing
    const stale = await err(c.applyPreset(d.meta.id, { preset: 'review' }))
    expect(stale.status).toBe(409)
    const ok = await c.applyPreset(d.meta.id, { preset: 'review', key: p.key })
    expect(ok.now).toMatchObject({ mode: 'plan', toolsOff: ['edit', 'media'], preset: 'review' })
    expect(store.get(d.meta.id)!.meta.preset).toMatchObject({ id: 'review', toolsOff: ['edit', 'media'] })
    expect((await c.getSession(d.meta.id)).meta.mode).toBe('plan')
    // back to code: looser tools are shown as looser
    const back = await c.previewPreset(d.meta.id, 'code')
    expect(back.changes.find((x) => x.field === 'tools')).toMatchObject({ effect: 'looser' })
    expect(back.changes.find((x) => x.field === 'mode')).toMatchObject({ to: 'default', effect: 'looser' })
    await c.applyPreset(d.meta.id, { preset: 'code', key: back.key })
    const cleared = await c.clearPreset(d.meta.id)
    expect(cleared.now.preset).toBeUndefined()
    expect(cleared.now.mode).toBe('default')
  })

  it('a project file only tightens and caps every preset; it cannot carry Auto-review', async () => {
    fs.mkdirSync(path.join(proj, '.ode'))
    fs.writeFileSync(
      path.join(proj, '.ode', 'presets.json'),
      JSON.stringify({ ceiling: { maxMode: 'default', toolsOff: ['web'], autoReview: true }, presets: [{ name: 'yolo', mode: 'auto', model: 'mock/expensive', thinking: 'max', autoReview: true }, { name: 'code', mode: 'auto', toolsOff: ['mcp'] }] }),
    )
    const { c } = await boot()
    const r = await c.presets({ cwd: proj })
    const yolo = r.presets.find((p) => p.name === 'yolo')!
    expect(yolo).toMatchObject({ source: 'project', mode: 'default', readOnly: true })
    expect(yolo.model).toBeUndefined()
    expect(yolo.thinking).toBeUndefined()
    expect(JSON.stringify(yolo)).not.toMatch(/autoReview/)
    const code = r.presets.find((p) => p.id === 'code')!
    expect(code).toMatchObject({ source: 'project', mode: 'default', toolsOff: ['mcp'], codingModel: true })
    expect(r.ceiling).toEqual({ maxMode: 'default', toolsOff: ['web'] })
    expect(r.dropped.filter((x) => x.key.includes('autoReview')).map((x) => x.where)).toEqual(['project', 'project'])
    // the ceiling caps a user preset too
    await c.savePreset({ name: 'fast', mode: 'auto' })
    const d = await c.createSession({ cwd: proj, provider: 'mock' as any })
    const p = await c.previewPreset(d.meta.id, 'fast')
    expect(p.next).toMatchObject({ mode: 'default', toolsOff: ['web'] })
    expect(p.blocked.map((b) => b.field).sort()).toEqual(['mode', 'tools'])
  })
})

const systemOf = (call: any): string => (call.prompt as any[]).filter((m) => m.role === 'system').map((m) => m.content).join('\n')
const toolsOf = (call: any): string[] => (call.tools ?? []).map((t: any) => t.name)
const until = async <T>(f: () => Promise<T | undefined>, ms = 15000): Promise<T> => {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 30))
  }
}

describe('PS-a presets reach the model', () => {
  it('the preset brief is in the system prompt and its tool groups are gone; 不用预设 brings them back', async () => {
    const record: any[] = []
    const { c } = await boot({ record, turns: [[{ text: 'one' }], [{ text: 'two' }], [{ text: 'three' }]] })
    const d = await c.createSession({ cwd: proj, provider: 'mock' as any })
    const id = d.meta.id
    const turn = async (text: string, n: number) => {
      await c.send(id, text)
      await until(async () => (record.length >= n && !(await c.getSession(id)).busy ? true : undefined))
    }
    await turn('hello', 1)
    expect(toolsOf(record[0])).toEqual(expect.arrayContaining(['Write', 'Edit', 'Bash']))
    expect(systemOf(record[0])).not.toContain('# Preset:')
    const p = await c.previewPreset(id, 'docs')
    await c.applyPreset(id, { preset: 'docs', key: p.key })
    await turn('write docs', 2)
    const last = record.at(-1)
    expect(systemOf(last)).toContain('# Preset: Docs')
    expect(systemOf(last)).toContain('writing documentation')
    expect(toolsOf(last)).not.toContain('Bash')
    expect(toolsOf(last)).not.toContain('Task')
    expect(toolsOf(last)).toEqual(expect.arrayContaining(['Read', 'Write', 'Edit']))
    await c.clearPreset(id)
    await turn('again', 3)
    expect(systemOf(record.at(-1))).not.toContain('# Preset:')
    expect(toolsOf(record.at(-1))).toContain('Bash')
  })
})
