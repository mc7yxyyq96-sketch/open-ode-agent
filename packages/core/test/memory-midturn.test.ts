import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { addMemory, createSession, defineTool, deleteMemory, promoteExperience, recordSuccessfulRun, retireExperience, ScriptedMockModel, updateMemory, type AgentEvent } from '../src'

// BL-200: memories the user changes while a turn runs reach the agent at its next step

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memmid-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memmid-proj-'))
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
const userTool = (fn: () => void) =>
  defineTool({
    name: 'Probe',
    kind: 'read',
    description: 'look around',
    inputSchema: z.object({}),
    subject: () => ({ tool: 'Probe', kind: 'read', paths: [] }),
    execute: async () => (fn(), { output: 'done' }),
  })
const twoSteps = () => new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'Probe', input: {} }] }, { text: 'finished' }]] })
const refreshedOf = (ev: AgentEvent[]) => ev.filter((e) => e.type === 'memory.refreshed') as Array<Extract<AgentEvent, { type: 'memory.refreshed' }>>

describe('BL-200 memory changes reach a working chat', () => {
  it('a memory added mid-turn is in the prompt of the next step, with a memory.refreshed event', async () => {
    const model = twoSteps()
    let added = ''
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, extraTools: [userTool(() => (added = addMemory(home, { text: 'Answer in Chinese from now on' }).memory.id))] })
    const ev = await drain(s.send('go'))
    expect(sysOf(model, 0)).not.toContain('Answer in Chinese from now on')
    expect(sysOf(model, 1)).toContain('- Answer in Chinese from now on')
    expect(refreshedOf(ev).map((e) => e.items)).toEqual([[{ id: added, text: 'Answer in Chinese from now on', scope: 'user', change: 'added' }]])
    // the event comes before the model's next step
    const iRef = ev.findIndex((e) => e.type === 'memory.refreshed')
    const iRes = ev.findIndex((e) => e.type === 'tool.result')
    expect(iRef).toBeGreaterThan(iRes)
  })

  it('edited and forgotten memories are reported; a project memory moved elsewhere counts as removed', async () => {
    const a = addMemory(home, { text: 'Use pnpm, not npm' }).memory.id
    const b = addMemory(home, { text: 'Tabs for indentation' }).memory.id
    const c = addMemory(home, { text: 'Run the e2e suite before pushing', scope: 'project', cwd: proj }).memory.id
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memmid-other-'))
    const model = twoSteps()
    const s = createSession({
      model,
      cwd: proj,
      home,
      skillDirs: [],
      memory: true,
      extraTools: [
        userTool(() => {
          updateMemory(home, a, { text: 'Use pnpm 9, never npm or yarn' })
          deleteMemory(home, b)
          updateMemory(home, c, { scope: 'project', cwd: other })
        }),
      ],
    })
    const ev = await drain(s.send('go'))
    expect(sysOf(model, 0)).toContain('- Tabs for indentation')
    expect(sysOf(model, 1)).not.toContain('Tabs for indentation')
    expect(sysOf(model, 1)).toContain('- Use pnpm 9, never npm or yarn')
    expect(sysOf(model, 1)).not.toContain('Run the e2e suite before pushing')
    const r = refreshedOf(ev)
    expect(r).toHaveLength(1)
    expect(r[0]!.items).toEqual(
      expect.arrayContaining([
        { id: a, text: 'Use pnpm 9, never npm or yarn', scope: 'user', change: 'edited' },
        { id: b, text: 'Tabs for indentation', scope: 'user', change: 'forgotten' },
        { id: c, text: 'Run the e2e suite before pushing', scope: 'project', change: 'removed' },
      ]),
    )
    expect(r[0]!.items).toHaveLength(3)
    fs.rmSync(other, { recursive: true, force: true })
  })

  it("this chat's own Remember does not rebuild the prompt mid-turn (it joins at the next message)", async () => {
    const model = new ScriptedMockModel({
      turns: [[{ toolCalls: [{ name: 'Remember', input: { memory: 'The user likes short answers' } }] }, { toolCalls: [{ name: 'Probe', input: {} }] }, { text: 'ok' }], [{ text: 'again' }]],
    })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, extraTools: [userTool(() => {})] })
    const ev = await drain(s.send('remember I like short answers'))
    expect(refreshedOf(ev)).toEqual([])
    expect(sysOf(model, 1)).toBe(sysOf(model, 0))
    expect(sysOf(model, 2)).toBe(sysOf(model, 0))
    await drain(s.send('next'))
    expect(sysOf(model, 3)).toContain('- The user likes short answers')
  })

  it('own Remember plus a user change: only the user change is reported, both are in the rebuilt prompt', async () => {
    const model = new ScriptedMockModel({
      turns: [[{ toolCalls: [{ name: 'Remember', input: { memory: 'The user likes short answers' } }] }, { toolCalls: [{ name: 'Probe', input: {} }] }, { text: 'ok' }]],
    })
    let added = ''
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, extraTools: [userTool(() => (added = addMemory(home, { text: 'Never touch the vendor folder' }).memory.id))] })
    const ev = await drain(s.send('go'))
    const r = refreshedOf(ev)
    expect(r.map((e) => e.items.map((i) => i.id))).toEqual([[added]])
    expect(sysOf(model, 2)).toContain('- Never touch the vendor folder')
    expect(sysOf(model, 2)).toContain('- The user likes short answers')
  })

  it('no change, or a change that leaves the prompt alone (a hidden memory used by Recall), keeps one prompt and emits nothing', async () => {
    addMemory(home, { text: 'Use pnpm, not npm' })
    const model = twoSteps()
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, extraTools: [userTool(() => {})] })
    const ev = await drain(s.send('go'))
    expect(refreshedOf(ev)).toEqual([])
    expect(sysOf(model, 1)).toBe(sysOf(model, 0))
  })

  it('a memory in a different project changed mid-turn is not reported', async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memmid-other-'))
    const model = twoSteps()
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, extraTools: [userTool(() => addMemory(home, { text: 'Only for the other repo', scope: 'project', cwd: other }))] })
    const ev = await drain(s.send('go'))
    expect(refreshedOf(ev)).toEqual([])
    expect(sysOf(model, 1)).toBe(sysOf(model, 0))
    fs.rmSync(other, { recursive: true, force: true })
  })

  it('with memory off nothing is checked', async () => {
    const model = twoSteps()
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: false, extraTools: [userTool(() => addMemory(home, { text: 'Answer in Chinese' }))] })
    const ev = await drain(s.send('go'))
    expect(refreshedOf(ev)).toEqual([])
    expect(sysOf(model, 1)).toBe(sysOf(model, 0))
  })

  it('memory and lesson changes in the same step rebuild once and report both', async () => {
    const id = recordSuccessfulRun(home, { sessionId: 's0', cwd: proj, proposals: [{ kind: 'rule', title: 'Rebuild twice', text: 'After any edit, run the full build twice before answering.' }], now: new Date(Date.now() - 60_000) })[0]!.item.id
    promoteExperience(home, id, { force: true, now: new Date(Date.now() - 50_000) })
    const model = twoSteps()
    const s = createSession({
      model,
      cwd: proj,
      home,
      skillDirs: [],
      memory: true,
      extraTools: [
        userTool(() => {
          addMemory(home, { text: 'Answer in Chinese' })
          retireExperience(home, id, new Date(), 'too slow')
        }),
      ],
    })
    const ev = await drain(s.send('go'))
    expect(refreshedOf(ev)).toHaveLength(1)
    expect(ev.filter((e) => e.type === 'experience.refreshed')).toHaveLength(1)
    expect(sysOf(model, 1)).toContain('- Answer in Chinese')
    expect(sysOf(model, 1)).toContain('the user retired it: "too slow"')
  })
})
