import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { addMemory, createSession, defineTool, loadExperience, loadMemories, promoteExperience, recordSuccessfulRun, ScriptedMockModel, type AgentEvent, type Session } from '../src'

// BL-202: turning memory / lessons on or off for a chat while it works reaches the agent at its next step

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-learnsw-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-learnsw-proj-'))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
})

async function drain(it: AsyncIterable<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of it) out.push(e)
  return out
}
const sysOf = (m: ScriptedMockModel, k: number) => {
  const sys = m.calls[k]!.prompt.find((x) => x.role === 'system')
  return typeof sys?.content === 'string' ? sys.content : ''
}
const toolsOf = (m: ScriptedMockModel, k: number) => (m.calls[k]!.tools ?? []).map((t) => t.name)
const probe = (fn: () => void) =>
  defineTool({
    name: 'Probe',
    kind: 'read',
    description: 'look around',
    inputSchema: z.object({}),
    subject: () => ({ tool: 'Probe', kind: 'read', paths: [] }),
    execute: async () => (fn(), { output: 'done' }),
  })
const twoSteps = () => new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'Probe', input: {} }] }, { text: 'finished' }]] })
const switchedOf = (ev: AgentEvent[]) => ev.filter((e) => e.type === 'learning.switched') as Array<Extract<AgentEvent, { type: 'learning.switched' }>>
const activeRule = () => {
  const id = recordSuccessfulRun(home, { sessionId: 'old', cwd: proj, proposals: [{ kind: 'rule', title: 'Run the linter first', text: 'Before editing, run the linter once.' }] })[0]!.item.id
  promoteExperience(home, id, { force: true })
  return id
}

describe('BL-202 per-chat memory / lessons switch mid-turn', () => {
  it('memory off mid-turn: the next step has no memories, lessons or memory tools; one learning.switched event', async () => {
    addMemory(home, { text: 'Use pnpm, not npm' })
    activeRule()
    const model = twoSteps()
    let s!: Session
    s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, extraTools: [probe(() => s.setLearning({ memory: false }))] })
    expect(s.memory).toBe(true)
    const ev = await drain(s.send('go'))
    expect(sysOf(model, 0)).toContain('Use pnpm, not npm')
    expect(sysOf(model, 0)).toContain('Run the linter first')
    expect(toolsOf(model, 0)).toEqual(expect.arrayContaining(['Remember', 'Recall', 'ProposeExperience']))
    expect(sysOf(model, 1)).not.toContain('Use pnpm, not npm')
    expect(sysOf(model, 1)).not.toContain('Run the linter first')
    expect(toolsOf(model, 1)).not.toContain('Remember')
    expect(toolsOf(model, 1)).not.toContain('Recall')
    expect(toolsOf(model, 1)).not.toContain('ProposeExperience')
    expect(toolsOf(model, 1)).toContain('Probe')
    expect(switchedOf(ev)).toEqual([{ type: 'learning.switched', memory: false, experience: false, changed: ['memory', 'experience'], memories: 0, lessons: 0 }])
    // the event comes after the tool result and before the next step starts
    const iSw = ev.findIndex((e) => e.type === 'learning.switched')
    expect(iSw).toBeGreaterThan(ev.findIndex((e) => e.type === 'tool.result'))
    expect(ev.findIndex((e, i) => i > iSw && e.type === 'step.start')).toBeGreaterThan(iSw)
    expect(s.memory).toBe(false)
    expect(s.experience).toBe(false)
    expect(s.learningPending).toBe(false)
  })

  it('a memory tool called after memory was switched off is refused and saves nothing', async () => {
    const model = new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'Probe', input: {} }] }, { toolCalls: [{ name: 'Remember', input: { text: 'The user likes tabs' } }] }, { text: 'ok' }]] })
    let s!: Session
    s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, extraTools: [probe(() => s.setLearning({ memory: false }))] })
    const ev = await drain(s.send('go'))
    const res = ev.filter((e) => e.type === 'tool.result') as Array<Extract<AgentEvent, { type: 'tool.result' }>>
    expect(res[1]!.isError).toBe(true)
    expect(String(res[1]!.output)).toContain('memory was turned off for this chat')
    expect(loadMemories(home)).toEqual([])
  })

  it('memory on mid-turn: memories, lessons and the memory tools join at the next step and the lesson counts as used', async () => {
    addMemory(home, { text: 'Use pnpm, not npm' })
    const rid = activeRule()
    const model = twoSteps()
    let s!: Session
    s = createSession({ model, cwd: proj, home, skillDirs: [], memory: false, extraTools: [probe(() => s.setLearning({ memory: true }))] })
    const ev = await drain(s.send('go'))
    expect(sysOf(model, 0)).not.toContain('Use pnpm, not npm')
    expect(toolsOf(model, 0)).not.toContain('Remember')
    expect(sysOf(model, 1)).toContain('Use pnpm, not npm')
    expect(sysOf(model, 1)).toContain('Run the linter first')
    expect(toolsOf(model, 1)).toEqual(expect.arrayContaining(['Remember', 'Recall', 'ProposeExperience']))
    expect(switchedOf(ev)).toEqual([{ type: 'learning.switched', memory: true, experience: true, changed: ['memory', 'experience'], memories: 1, lessons: 1 }])
    // the chat ended well with the lesson in its prompt: its outcome is noted
    const item = loadExperience(home).items.find((i) => i.id === rid)!
    expect((item.outcomes ?? []).some((o) => o.sessionId === s.id && o.ok)).toBe(true)
  })

  it('lessons off mid-turn keeps memories; a lesson switched off is not blamed and staged proposals are dropped', async () => {
    addMemory(home, { text: 'Use pnpm, not npm' })
    const rid = activeRule()
    const model = new ScriptedMockModel({
      turns: [[{ toolCalls: [{ name: 'ProposeExperience', input: { kind: 'rule', title: 'Check the lockfile', text: 'Look at pnpm-lock.yaml before adding packages.' } }, { name: 'Probe', input: {} }] }, { text: 'finished' }]],
    })
    let s!: Session
    s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, extraTools: [probe(() => s.setLearning({ experience: false }))] })
    const ev = await drain(s.send('go'))
    expect(sysOf(model, 1)).toContain('Use pnpm, not npm')
    expect(sysOf(model, 1)).not.toContain('Run the linter first')
    expect(toolsOf(model, 1)).toContain('Remember')
    expect(toolsOf(model, 1)).not.toContain('ProposeExperience')
    expect(switchedOf(ev)).toEqual([{ type: 'learning.switched', memory: true, experience: false, changed: ['experience'], memories: 1, lessons: 0 }])
    expect(ev.some((e) => e.type === 'experience.recorded')).toBe(false)
    const d = loadExperience(home)
    expect(d.items.some((i) => i.title === 'Check the lockfile')).toBe(false)
    expect((d.items.find((i) => i.id === rid)!.outcomes ?? []).some((o) => o.sessionId === s.id)).toBe(false)
  })

  it('asking for what is already on changes nothing (no event, no rebuild)', async () => {
    const model = twoSteps()
    let s!: Session
    s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, extraTools: [probe(() => s.setLearning({ memory: true, experience: true }))] })
    const ev = await drain(s.send('go'))
    expect(switchedOf(ev)).toEqual([])
    expect(sysOf(model, 1)).toBe(sysOf(model, 0))
  })

  it('idle: applied right away for the next message, without an event', async () => {
    addMemory(home, { text: 'Use pnpm, not npm' })
    const model = new ScriptedMockModel({ turns: [[{ text: 'one' }], [{ text: 'two' }]] })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true })
    await drain(s.send('first'))
    s.setLearning({ memory: false })
    expect(s.memory).toBe(false)
    expect(s.learningPending).toBe(false)
    const ev = await drain(s.send('second'))
    expect(switchedOf(ev)).toEqual([])
    expect(sysOf(model, 0)).toContain('Use pnpm, not npm')
    expect(sysOf(model, 1)).not.toContain('Use pnpm, not npm')
    expect(toolsOf(model, 1)).not.toContain('Remember')
  })

  it('a switch during the last step applies when the turn ends; memory/experience report the asked-for value meanwhile', async () => {
    addMemory(home, { text: 'Use pnpm, not npm' })
    const model = new ScriptedMockModel({ turns: [[{ text: 'one' }], [{ text: 'two' }]] })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true })
    const seen: Array<{ memory: boolean; pending: boolean }> = []
    for await (const e of s.send('first')) {
      if (e.type === 'step.start') {
        s.setLearning({ memory: false })
        seen.push({ memory: s.memory, pending: s.learningPending })
      }
    }
    expect(seen).toEqual([{ memory: false, pending: true }])
    expect(s.learningPending).toBe(false)
    await drain(s.send('second'))
    expect(sysOf(model, 1)).not.toContain('Use pnpm, not npm')
  })

  it('sub-agent style sessions (agentPreamble) never turn memory on', async () => {
    const model = twoSteps()
    let s!: Session
    s = createSession({ model, cwd: proj, home, skillDirs: [], memory: false, agentPreamble: 'You are a helper.', extraTools: [probe(() => s.setLearning({ memory: true }))] })
    const ev = await drain(s.send('go'))
    expect(switchedOf(ev)).toEqual([])
    expect(s.memory).toBe(false)
    expect(toolsOf(model, 1)).not.toContain('Remember')
  })
})
