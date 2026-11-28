import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  applyRoleModels,
  BUILTIN_ROLES,
  cleanRoleModels,
  createSession,
  loadSettings,
  MemorySessionStore,
  readRoleModels,
  ScriptedMockModel,
  setRoleModel,
  userSettingsFile,
  type AgentEvent,
  type MockScript,
  type Session,
} from '../src'

let dir: string
let home: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rm-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rm-home-'))
})

const task = (subagent_type: string, model?: string) => ({ name: 'Task', input: { description: `${subagent_type} task`, prompt: 'look', subagent_type, ...(model ? { model } : {}) } })

async function collect(s: Session, text: string) {
  const events: AgentEvent[] = []
  for await (const e of s.send(text)) events.push(e)
  return events
}

function run(script: MockScript, extra: Partial<Parameters<typeof createSession>[0]>) {
  const model = new ScriptedMockModel(script)
  const resolved: string[] = []
  const s = createSession({
    model,
    modelId: 'mock/main',
    cwd: dir,
    home,
    skillDirs: [],
    mode: 'auto',
    store: new MemorySessionStore(),
    resolveModel: (id) => {
      resolved.push(id)
      return { model: new ScriptedMockModel(undefined, { modelId: id }), id: id.includes('/') ? id : `mock/${id}` }
    },
    ...extra,
  })
  return { s, resolved }
}

describe('BL-051 role models', () => {
  it('cleans values, applies pins and reports where a model comes from', () => {
    expect(cleanRoleModels({ explore: ' mock/fast ', review: 'main', 'Bad Name': 'x', test: 'has space', build: 3 })).toEqual({ explore: 'mock/fast', review: 'inherit' })
    expect(cleanRoleModels(null)).toEqual({})
    const roles = [...BUILTIN_ROLES.slice(0, 2), { ...BUILTIN_ROLES[2], model: 'mock/own' }, { ...BUILTIN_ROLES[3], model: 'mock/own' }]
    const out = applyRoleModels(roles, { explore: 'mock/fast', research: 'inherit' })
    expect(out.map((r) => [r.name, r.model, r.modelSource, r.pinned])).toEqual([
      ['explore', 'mock/fast', 'settings', 'mock/fast'],
      ['review', undefined, 'main', undefined],
      ['research', undefined, 'settings', 'inherit'],
      ['test', 'mock/own', 'role', undefined],
    ])
  })

  it('saves to ~/.ode/settings.json keeping other keys, resets, and merges per role across files', () => {
    const file = userSettingsFile(home)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ model: 'x', permissions: { allow: ['Read'] } }))
    expect(setRoleModel(file, 'explore', 'mock/fast')).toEqual({ explore: 'mock/fast' })
    expect(setRoleModel(file, 'review', 'inherit')).toEqual({ explore: 'mock/fast', review: 'inherit' })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ model: 'x', permissions: { allow: ['Read'] } })
    expect(() => setRoleModel(file, 'Bad', 'x')).toThrow(/invalid role/)
    expect(() => setRoleModel(file, 'explore', '   ')).toThrow(/model must be/)
    fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ agentModels: { review: 'mock/project' } }))
    expect(loadSettings(dir, home).agentModels).toEqual({ explore: 'mock/fast', review: 'mock/project' })
    expect(setRoleModel(file, 'explore', null)).toEqual({ review: 'inherit' })
    setRoleModel(file, 'review', null)
    expect(readRoleModels(file)).toEqual({})
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).agentModels).toBeUndefined()
  })

  it('a pinned model beats the Task call model and the role file; "inherit" runs on the main model', async () => {
    fs.mkdirSync(path.join(dir, '.ode', 'agents'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.ode', 'agents', 'cheap.md'), '---\ndescription: Cheap reader\nmodel: mock/cheap\n---\nRead things.\n')
    const script: MockScript = { turns: [[{ toolCalls: [task('explore', 'mock/asked'), task('cheap'), task('review', 'mock/asked')] }, { text: 'ok' }]] }
    const { s, resolved } = run(script, { roleModels: { explore: 'mock/pinned', cheap: 'inherit' } })
    expect(s.agents.find((r) => r.name === 'cheap')).toMatchObject({ modelSource: 'settings', pinned: 'inherit' })
    const events = await collect(s, 'go')
    const starts = events.filter((e) => e.type === 'subagent.start') as any[]
    const byRole = Object.fromEntries(starts.map((e) => [e.agent?.role ?? e.role, e.model]))
    expect(byRole).toEqual({ explore: 'mock/pinned', cheap: 'mock/main', review: 'mock/asked' })
    expect(resolved.sort()).toEqual(['mock/asked', 'mock/pinned'])
  })

  it('names Settings in the error when a pinned model cannot be used', async () => {
    const { s } = run({ turns: [[{ toolCalls: [task('explore')] }, { text: 'ok' }]] }, {
      roleModels: { explore: 'nope/x' },
      resolveModel: () => {
        throw new Error('unknown model')
      },
    })
    const r = (await collect(s, 'go')).find((e) => e.type === 'tool.result') as any
    expect(r.output).toMatch(/Settings → Sub-agents/)
  })
})
