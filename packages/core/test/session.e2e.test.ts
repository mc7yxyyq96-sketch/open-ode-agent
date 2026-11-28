import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createSession, JsonlSessionStore, ScriptedMockModel, buildSystemPrompt, builtinTools, type AgentEvent, type ApprovalDecision, type MockStep } from '../src'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-e2e-'))
  fs.writeFileSync(path.join(dir, 'math.js'), 'export const add = (a, b) => a - b\n')
})

const script: MockStep[] = [
  { text: 'Reading the file.', toolCalls: [{ name: 'Read', input: { file_path: 'math.js' } }] },
  { text: 'Fixing it.', toolCalls: [{ name: 'Edit', input: { file_path: 'math.js', old_string: 'a - b', new_string: 'a + b' } }] },
  { toolCalls: [{ name: 'Bash', input: { command: 'cat math.js' } }] },
  { text: 'Done.' },
]

async function run(session: ReturnType<typeof createSession>, prompt: string, answer: (e: Extract<AgentEvent, { type: 'permission.request' }>) => ApprovalDecision) {
  const events: AgentEvent[] = []
  for await (const e of session.send(prompt)) {
    events.push(e)
    if (e.type === 'permission.request') session.respond(e.requestId, answer(e))
  }
  return events
}

describe('agent loop with mock provider', () => {
  it('streams text, asks permission, runs tools and finishes', async () => {
    const model = new ScriptedMockModel(script)
    const s = createSession({ model, cwd: dir, skillDirs: [] })
    const events = await run(s, 'fix add', () => 'approve')
    const types = events.map((e) => e.type)
    expect(types.filter((t) => t === 'message.delta').length).toBeGreaterThan(3)
    expect(events.filter((e) => e.type === 'permission.request').map((e: any) => e.name)).toEqual(['Edit', 'Bash'])
    expect(fs.readFileSync(path.join(dir, 'math.js'), 'utf8')).toBe('export const add = (a, b) => a + b\n')
    const bashResult = events.find((e) => e.type === 'tool.result' && e.name === 'Bash') as any
    expect(bashResult.output).toContain('a + b')
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    // model saw the tool results on later steps
    expect(model.calls).toHaveLength(4)
    expect(JSON.stringify(model.calls[1].prompt)).toContain('a - b')
    // history: user, (assistant, tool) x3, assistant
    expect(s.messages().map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant', 'tool', 'assistant'])
  })

  it('a denied tool call is reported back to the model and nothing changes', async () => {
    const model = new ScriptedMockModel(script)
    const s = createSession({ model, cwd: dir, skillDirs: [] })
    const events = await run(s, 'fix add', () => 'deny')
    expect(fs.readFileSync(path.join(dir, 'math.js'), 'utf8')).toContain('a - b')
    const results = events.filter((e) => e.type === 'tool.result') as any[]
    expect(results[1]).toMatchObject({ name: 'Edit', isError: true })
    expect(JSON.stringify(model.calls[2].prompt)).toContain('denied')
  })

  it('auto mode runs without prompts; plan mode denies edits without asking', async () => {
    const auto = createSession({ model: new ScriptedMockModel(script), cwd: dir, mode: 'auto', skillDirs: [] })
    const ev = await run(auto, 'fix', () => { throw new Error('should not ask') })
    expect(ev.some((e) => e.type === 'permission.request')).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'math.js'), 'utf8')).toContain('a + b')

    fs.writeFileSync(path.join(dir, 'math.js'), 'export const add = (a, b) => a - b\n')
    const plan = createSession({ model: new ScriptedMockModel(script), cwd: dir, mode: 'plan', skillDirs: [] })
    const ev2 = await run(plan, 'fix', () => { throw new Error('should not ask') })
    expect(fs.readFileSync(path.join(dir, 'math.js'), 'utf8')).toContain('a - b')
    expect(ev2.filter((e) => e.type === 'tool.result' && e.isError).length).toBe(2)
    expect(plan.system.text).toContain('permission mode: plan')
  })

  it('"approve_always" adds a session rule so the next matching call does not ask', async () => {
    const steps: MockStep[] = [
      { toolCalls: [{ name: 'Bash', input: { command: 'echo one' } }] },
      { toolCalls: [{ name: 'Bash', input: { command: 'echo one two' } }] },
      { text: 'ok' },
    ]
    const s = createSession({ model: new ScriptedMockModel(steps), cwd: dir, skillDirs: [] })
    const ev = await run(s, 'go', () => 'approve_always')
    expect(ev.filter((e) => e.type === 'permission.request')).toHaveLength(1)
    expect((ev.filter((e) => e.type === 'tool.result')[1] as any).output).toBe('one two')
  })

  it('multi-turn scripts and JSONL persistence', async () => {
    const store = new JsonlSessionStore(path.join(dir, 'sessions'))
    const model = new ScriptedMockModel({ turns: [[{ text: 'first' }], [{ text: 'second' }]] })
    const s = createSession({ model, cwd: dir, store, skillDirs: [] })
    await run(s, 'one', () => 'approve')
    const ev = await run(s, 'two', () => 'approve')
    expect((ev.find((e) => e.type === 'message.done') as any).text).toBe('second')
    const fresh = new JsonlSessionStore(path.join(dir, 'sessions'))
    expect(fresh.get(s.id)!.messages).toHaveLength(4)
    expect(fresh.list()[0].id).toBe(s.id)
  })
})

describe('system prompt', () => {
  it('includes AGENTS.md and lists skills by name and description', () => {
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'Always use tabs.')
    const skills = path.join(dir, 'skills')
    fs.mkdirSync(path.join(skills, 'pdf'), { recursive: true })
    fs.writeFileSync(path.join(skills, 'pdf', 'SKILL.md'), '---\nname: pdf\ndescription: Work with PDF files\n---\n# body')
    const p = buildSystemPrompt({ cwd: dir, mode: 'default', tools: builtinTools(), skillDirs: [skills], home: dir })
    expect(p.text).toContain('Always use tabs.')
    expect(p.text).toContain('- pdf: Work with PDF files')
    expect(p.skills).toHaveLength(1)
    expect(p.text).toMatch(/tools: AskUserQuestion, Bash, BashOutput, .*Read, .*Write/)
    expect(p.text.indexOf('<instructions')).toBeLessThan(p.text.indexOf('date:'))
  })
})
