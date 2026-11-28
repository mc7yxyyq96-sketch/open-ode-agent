import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { DEFAULT_SUBAGENT_STEPS, MemorySessionStore, ROLE_MAX_STEPS, STEP_LIMIT_CONTINUE, cleanStepLimit, cliMaxSteps, createSession, defineTool, loadSettings, parseRoleFile, resolveSessionMaxSteps, saveStepLimits, ScriptedMockModel, type AgentEvent, type MockStep, type Session } from '../src'

const ping = defineTool({
  name: 'Ping',
  description: 'ping',
  kind: 'read',
  inputSchema: z.object({ n: z.number().optional() }),
  subject: () => ({ tool: 'Ping', kind: 'read' as const, paths: [] as string[] }),
  async execute() {
    return { output: 'ok' }
  },
})

const role = { name: 'explore', description: 'Look around the code', prompt: 'Look.', tools: ['Ping'], source: 'builtin' as const }

function pings(n: number, tail?: string): MockStep[] {
  const steps: MockStep[] = Array.from({ length: n }, (_, i) => ({ text: 'x', toolCalls: [{ name: 'Ping', input: { n: i } }] }))
  if (tail) steps.push({ text: tail })
  return steps
}

const task = (prompt: string) => ({ name: 'Task', input: { description: 'explore task', prompt, subagent_type: 'explore' } })

async function collect(s: Session, text: string) {
  const events: AgentEvent[] = []
  for await (const e of s.send(text)) events.push(e)
  return events
}

function session(script: ConstructorParameters<typeof ScriptedMockModel>[0], extra: Partial<Parameters<typeof createSession>[0]> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-steps-'))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-steps-home-'))
  const store = new MemorySessionStore()
  const s = createSession({
    model: new ScriptedMockModel(script),
    cwd: dir,
    home,
    skillDirs: [],
    mode: 'auto',
    store,
    sessionId: 's',
    extraTools: [ping],
    compaction: { auto: false },
    ...extra,
  })
  return { s, store, dir, home }
}

const lastDone = (events: AgentEvent[]) => events.filter((e) => e.type === 'done').at(-1)

describe('step limit', () => {
  it('interactive turns default to no cap, and an explicit cap is respected', async () => {
    expect(resolveSessionMaxSteps({})).toBe(Number.POSITIVE_INFINITY)
    expect(resolveSessionMaxSteps({ maxSteps: 0 })).toBe(Number.POSITIVE_INFINITY)
    expect(resolveSessionMaxSteps({ maxSteps: 100 })).toBe(100)
    const open = session({ turns: [pings(51, 'finished the long task')] })
    const events = await collect(open.s, 'go')
    expect(lastDone(events)).toMatchObject({ type: 'done', reason: 'stop' })
    expect(events.some((e) => e.type === 'message.done' && e.text === 'finished the long task')).toBe(true)
    expect(open.store.get('s')!.meta.stepPause).toBeUndefined()
    const capped = session({ turns: [pings(10, 'too late')] }, { maxSteps: 3 })
    const stopped = await collect(capped.s, 'go')
    expect(lastDone(stopped)).toMatchObject({ type: 'done', reason: 'max_steps', steps: 3 })
    expect(capped.store.get('s')!.meta.stepPause).toMatchObject({ steps: 3 })
  })

  it('continue resumes the same session after the cap, and the pause marker goes away', async () => {
    const { s, store } = session({ turns: [pings(4, 'too late'), [{ text: 'picked up the task' }]] }, { maxSteps: 2 })
    const first = await collect(s, 'go')
    expect(lastDone(first)).toMatchObject({ reason: 'max_steps', steps: 2 })
    expect(store.get('s')!.meta.stepPause?.steps).toBe(2)
    const second = await collect(s, STEP_LIMIT_CONTINUE)
    expect(lastDone(second)).toMatchObject({ reason: 'stop' })
    expect(second.some((e) => e.type === 'message.done' && e.text === 'picked up the task')).toBe(true)
    expect(store.get('s')!.meta.stepPause).toBeFalsy()
  })

  it('sub-agents default to 150 and still tell the parent when the report may be incomplete', async () => {
    expect(DEFAULT_SUBAGENT_STEPS).toBe(150)
    expect(DEFAULT_SUBAGENT_STEPS).toBeLessThanOrEqual(ROLE_MAX_STEPS)
    const short = session(
      { turns: [[{ toolCalls: [task('find it')] }, { text: 'parent done' }]], subagents: [{ match: 'find it', steps: [...pings(31), { text: 'full report' }] }] },
      { agents: [role] },
    )
    const ok = await collect(short.s, 'go')
    const okTask = ok.find((e) => e.type === 'tool.result' && e.name === 'Task')
    expect(okTask && okTask.type === 'tool.result' && okTask.output).toContain('full report')
    expect(okTask && okTask.type === 'tool.result' && okTask.output).not.toContain('step limit')
    const long = session(
      { turns: [[{ toolCalls: [task('keep going')] }, { text: 'parent done' }]], subagents: [{ match: 'keep going', steps: pings(160) }] },
      { agents: [role] },
    )
    const hit = await collect(long.s, 'go')
    const child = hit.find((e) => e.type === 'subagent.done')
    expect(child).toMatchObject({ type: 'subagent.done', steps: 150, status: 'failed' })
    const taskResult = hit.find((e) => e.type === 'tool.result' && e.name === 'Task')
    expect(taskResult && taskResult.type === 'tool.result' && taskResult.output).toContain('The sub-agent hit its step limit; this report may be incomplete.')
  })


  it('the user settings file stores the chat cap; a project file cannot set it', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-steps-home-'))
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-steps-proj-'))
    fs.mkdirSync(path.join(proj, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.ode', 'settings.json'), JSON.stringify({ maxSteps: 100 }))
    expect(loadSettings(proj, home).maxSteps).toBeUndefined()
    expect(cleanStepLimit(100)).toBe(100)
    expect(cleanStepLimit(50)).toBeUndefined()
    expect(cliMaxSteps(undefined, undefined)).toEqual({})
    expect(cliMaxSteps(0, 100)).toEqual({ maxSteps: 0 })
    expect(cliMaxSteps(7, 100)).toEqual({ maxSteps: 7 })
    expect(cliMaxSteps(undefined, 300)).toEqual({ maxSteps: 300 })
    saveStepLimits(home, { maxSteps: 300 })
    expect(loadSettings(proj, home)).toMatchObject({ maxSteps: 300 })
    expect(() => saveStepLimits(home, { maxSteps: 50 })).toThrow(/100/)
    const file = path.join(proj, 'wide.md')
    fs.writeFileSync(file, '---\ndescription: Wide runner\nmaxSteps: 500\n---\nDo the work.\n')
    expect(parseRoleFile(file, 'project')).toMatchObject({ maxSteps: ROLE_MAX_STEPS })
    fs.writeFileSync(file, '---\ndescription: Wide runner\nmaxSteps: 150\n---\nDo the work.\n')
    expect(parseRoleFile(file, 'project')).toMatchObject({ maxSteps: 150 })
  })
})
