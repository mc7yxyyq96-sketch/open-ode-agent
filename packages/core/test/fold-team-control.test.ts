import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_ROLES, createSession, MemorySessionStore, ScriptedMockModel, type Session } from '../src'

let tmp: string
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-reader-controls-')) })
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

describe('team reader boundaries', () => {
  it('applies a redirect before the next model call, without giving that call additional tools', async () => {
    fs.writeFileSync(path.join(tmp, 'notes.md'), 'Invoice 398')
    const reader = new ScriptedMockModel({
      turns: [], subagents: [{ match: '', steps: [
        { toolCalls: [{ name: 'Read', input: { file_path: 'notes.md' } }], hangMs: 80 },
        { text: 'Invoice found.' },
      ] }],
    })
    const instruction = 'Save invoice numbers in out.md'
    const controls: string[] = []
    const s: Session = createSession({
      cwd: tmp, home: tmp, store: new MemorySessionStore(), skillDirs: [], mode: 'auto',
      model: new ScriptedMockModel(), roleModels: { analyst: 'mock/reader' }, resolveModel: id => ({ id, model: reader }),
      onTeamControl({ control, agentId }) {
        controls.push(control)
        if (control === 'paused') {
          s.childAgents.control(agentId, { action: 'redirect', text: instruction })
          s.childAgents.control(agentId, { action: 'resume' })
        }
      },
    })
    for await (const e of s.send('Check receipts', { team: 'brief' })) {
      if (e.type !== 'subagent.start' || e.role !== 'analyst') continue
      await vi.waitFor(() => expect(reader.calls).toHaveLength(1), { interval: 1 })
      s.childAgents.control(e.agentId, { action: 'pause' })
    }
    expect(controls).toEqual(['requested', 'paused', 'running'])
    expect(reader.calls).toHaveLength(2)
    const call = reader.calls[1]!
    expect(JSON.stringify(call.prompt)).toContain('Invoice 398')
    expect(JSON.stringify(call.prompt)).toContain(instruction)
    expect(call.tools?.map(t => t.name).sort()).toEqual(['Glob', 'Grep', 'Read'])
    expect(fs.existsSync(path.join(tmp, 'out.md'))).toBe(false)
  })

  it('refuses a redirect that cannot be delivered at the role step limit', async () => {
    const reader = new ScriptedMockModel({ turns: [], subagents: [{ match: '', steps: [{ text: 'Ready', hangMs: 100 }] }] })
    const s = createSession({
      cwd: tmp, home: tmp, store: new MemorySessionStore(), skillDirs: [],
      model: new ScriptedMockModel(), roleModels: { analyst: 'mock/reader' }, resolveModel: id => ({ id, model: reader }),
      agents: BUILTIN_ROLES.map(r => ({ ...r, maxSteps: 1 })),
    })
    let checked = false
    for await (const e of s.send('Check receipts', { team: 'brief' })) {
      if (e.type !== 'subagent.start' || e.role !== 'analyst') continue
      await vi.waitFor(() => expect(reader.calls).toHaveLength(1), { interval: 1 })
      expect(() => s.childAgents.control(e.agentId, { action: 'redirect', text: 'More.' })).toThrow(/another instruction/)
      expect(() => s.childAgents.message(e.agentId, 'More.')).toThrow(/another instruction/)
      checked = true
    }
    expect(checked).toBe(true)
    expect(reader.calls).toHaveLength(1)
  })

  it('does not attach team controls to ordinary Tasks even if they use the same role', async () => {
    const s = createSession({
      cwd: tmp, home: tmp, store: new MemorySessionStore(), skillDirs: [], mode: 'auto',
      model: new ScriptedMockModel([
        { toolCalls: [{ name: 'Task', input: { subagent_type: 'analyst', prompt: 'Check receipts', description: 'Check' } }] },
        { text: 'Done' },
      ]),
    })
    let checked = false
    for await (const e of s.send('Check receipts')) {
      if (e.type !== 'subagent.start') continue
      expect(e.control).toBeUndefined()
      expect(() => s.childAgents.control(e.agentId, { action: 'pause' })).toThrow(/No live team member/)
      checked = true
    }
    expect(checked).toBe(true)
  })
})
