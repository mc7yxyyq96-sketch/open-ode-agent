import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  BUILTIN_ROLES,
  builtinTools,
  createSession,
  loadAgentRoles,
  MemorySessionStore,
  mergeGenerators,
  parseRoleFile,
  ScriptedMockModel,
  Slots,
  toolsForRole,
  type AgentEvent,
  type MockScript,
  type Session,
} from '../src'

let dir: string
let home: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sub-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sub-home-'))
  fs.writeFileSync(path.join(dir, 'app.ts'), 'export const answer = 42\n')
})

const task = (subagent_type: string, prompt: string, description = `${subagent_type} task`) => ({ name: 'Task', input: { description, prompt, subagent_type } })

function session(script: MockScript, extra: Partial<Parameters<typeof createSession>[0]> = {}, delay = 0) {
  const model = new ScriptedMockModel(script, { chunkDelayMs: delay })
  const store = new MemorySessionStore()
  const s = createSession({ model, cwd: dir, home, skillDirs: [], mode: 'auto', store, ...extra })
  return { s, model, store }
}

async function collect(s: Session, text: string, onEvent?: (e: AgentEvent) => void) {
  const events: AgentEvent[] = []
  for await (const e of s.send(text)) {
    events.push(e)
    onEvent?.(e)
  }
  return events
}

describe('roles', () => {
  it('ships 11 built-in roles and loads user/project roles from .ode/agents', () => {
    expect(BUILTIN_ROLES.map((r) => r.name)).toEqual(['explore', 'review', 'research', 'test', 'build', 'map', 'trace', 'reverse', 'analyst', 'challenger', 'verifier'])
    fs.mkdirSync(path.join(home, '.ode', 'agents'), { recursive: true })
    fs.mkdirSync(path.join(dir, '.ode', 'agents'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'agents', 'docs.md'), '---\ndescription: User docs writer\ntools: Read, Write\n---\nWrite docs.\n')
    fs.writeFileSync(path.join(dir, '.ode', 'agents', 'docs.md'), '---\ndescription: Project docs writer\ntools: [Read]\nmodel: mock/other\nmaxSteps: 5\n---\nProject docs.\n')
    fs.writeFileSync(path.join(dir, '.ode', 'agents', 'explore.md'), '---\ndescription: Our explorer\n---\nLook around.\n')
    fs.writeFileSync(path.join(dir, '.ode', 'agents', 'Bad Name.md'), '---\nname: Bad Name\ndescription: x\n---\nbody\n')
    const { roles, errors } = loadAgentRoles(dir, home)
    const docs = roles.find((r) => r.name === 'docs')!
    expect(docs).toMatchObject({ description: 'Project docs writer', tools: ['Read'], model: 'mock/other', maxSteps: 5, source: 'project' })
    expect(roles.find((r) => r.name === 'explore')).toMatchObject({ description: 'Our explorer', source: 'project', tools: ['Read', 'Grep', 'Glob', 'RepoMap', 'CodeOutline', 'CodeSymbol', 'CodeImpact', 'CodeCalls', 'Diagnostics', 'FindReferences', 'GoToDefinition', 'TypeInfo', 'Symbols'] })
    expect(roles).toHaveLength(BUILTIN_ROLES.length + 1)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/invalid name/)
    fs.writeFileSync(path.join(dir, 'nodesc.md'), 'just a body\n')
    expect(parseRoleFile(path.join(dir, 'nodesc.md'), 'project')).toMatch(/missing description/)
  })

  it('never gives a child Task or AskUserQuestion, and matches mcp__* patterns', () => {
    const mcp = { ...builtinTools()[0], name: 'mcp__docs__search', source: 'mcp:docs' }
    const all = [...builtinTools(), mcp, { ...builtinTools()[0], name: 'Task' }]
    const role = { name: 'x', description: 'x', prompt: 'x', tools: ['*'], source: 'project' as const }
    const names = toolsForRole(role, all).map((t) => t.name)
    expect(names).not.toContain('Task')
    expect(names).not.toContain('AskUserQuestion')
    expect(toolsForRole(BUILTIN_ROLES.find((r) => r.name === 'research')!, all).map((t) => t.name)).toEqual(['Read', 'Glob', 'Grep', 'RepoMap', 'CodeOutline', 'CodeSymbol', 'CodeImpact', 'CodeCalls', 'Diagnostics', 'FindReferences', 'GoToDefinition', 'TypeInfo', 'Symbols', 'mcp__docs__search'])
  })
})

describe('read-only team roles', () => {
  it.each(['analyst', 'challenger', 'verifier'])('%s cannot delegate or use tools outside the allowed reads', async (name) => {
    const { s, model, store } = session({
      turns: [[{ toolCalls: [task(name, 'First pass')] }, { text: 'ok' }]],
      subagents: [{ match: 'First pass', steps: [{ toolCalls: [task('build', 'nested')] }, { text: 'Checked.' }] }],
    }, { maxAgentDepth: 3, memory: true })
    await collect(s, 'go')
    const childCalls = model.calls.filter((c) => String(c.prompt[0]?.content).startsWith('You are a sub-agent'))
    expect(childCalls).toHaveLength(2)
    for (const c of childCalls) expect(c.tools?.map((t) => t.name).sort()).toEqual(['Glob', 'Grep', 'Read'])
    expect(store.list().filter((m) => m.parentId)).toHaveLength(1)
    expect(BUILTIN_ROLES.find((r) => r.name === name)?.maxSteps).toBe(12)
  })

  it('respects the parent tool subset and keeps the project override separate', () => {
    const reader = BUILTIN_ROLES.find((r) => r.name === 'analyst')!
    const subset = builtinTools().filter((t) => t.name === 'Read' || t.name === 'Write')
    expect(toolsForRole(reader, subset).map((t) => t.name)).toEqual(['Read'])
    const override = { ...reader, source: 'project' as const, tools: ['Write'] }
    expect(toolsForRole(override, subset).map((t) => t.name)).toEqual(['Write'])
  })

  it('fails an empty final report and skips verification even after an earlier progress message', async () => {
    const first = task('analyst', 'Inspect')
    const second = task('verifier', 'Recheck')
    const { s, store } = session({
      turns: [[{ toolCalls: [
        { ...first, input: { ...first.input, id: 'evidence' } },
        { ...second, input: { ...second.input, id: 'verify', depends_on: ['evidence'] } },
      ] }, { text: 'ok' }]],
      subagents: [{ match: 'Inspect', steps: [{ text: 'Reading', toolCalls: [{ name: 'Read', input: { file_path: 'app.ts' } }] }, { text: '' }] }],
    })
    const events = await collect(s, 'go')
    expect(events.find((e) => e.type === 'subagent.done')).toMatchObject({ status: 'failed', summary: 'The sub-agent finished without a report.' })
    expect(events.some((e) => e.type === 'tool.result' && e.isError && e.output.includes('Skipped: "evidence" failed'))).toBe(true)
    expect(store.list().filter((m) => m.parentId)).toEqual([expect.objectContaining({ agentRole: 'analyst', agentRun: expect.objectContaining({ status: 'failed' }) })])
  })

  it('marks an empty follow-up from a reader as failed', async () => {
    const { s, store } = session({
      turns: [[{ toolCalls: [task('challenger', 'Counterexample')] }, { text: 'ok' }]],
      subagents: [{ match: 'Counterexample', steps: [{ text: 'Not enough evidence' }, { text: '   ' }] }],
    })
    await collect(s, 'go')
    const child = store.list().find((m) => m.parentId === s.id)!
    const end = new Promise<string>((resolve) => {
      const off = s.helpers.onChange((c) => {
        if (c.kind === 'end') { off(); resolve(c.helper.status) }
      })
    })
    s.childAgents.message(child.id, 'Check once more')
    expect(await end).toBe('failed')
    expect(store.get(child.id)?.meta.agentRun?.status).toBe('failed')
  })
})

describe('Task tool', () => {
  it('runs a child session with the role brief and tools and returns its report', async () => {
    const { s, model, store } = session({
      turns: [[{ toolCalls: [task('explore', 'Find where answer is defined')] }, { text: 'It is in app.ts.' }]],
      subagents: [
        {
          match: 'where answer is defined',
          steps: [{ toolCalls: [{ name: 'Grep', input: { pattern: 'answer' } }] }, { text: 'answer is defined in app.ts:1' }],
        },
      ],
    })
    const events = await collect(s, 'where is answer?')
    const start = events.find((e) => e.type === 'subagent.start') as Extract<AgentEvent, { type: 'subagent.start' }>
    expect(start).toMatchObject({ role: 'explore', description: 'explore task', model: 'mock/scripted' })
    const grep = events.find((e) => e.type === 'tool.call' && e.name === 'Grep') as Extract<AgentEvent, { type: 'tool.call' }>
    expect(grep.agent).toEqual({ id: start.agentId, toolCallId: start.toolCallId, role: 'explore' })
    const done = events.find((e) => e.type === 'subagent.done') as Extract<AgentEvent, { type: 'subagent.done' }>
    expect(done).toMatchObject({ status: 'done', toolCalls: 1, steps: 2, summary: 'answer is defined in app.ts:1' })
    expect(events.filter((e) => e.type === 'usage' && e.agent).length).toBe(2)
    const result = events.find((e) => e.type === 'tool.result' && e.name === 'Task') as Extract<AgentEvent, { type: 'tool.result' }>
    expect(result.isError).toBe(false)
    expect(result.output).toMatch(/^answer is defined in app\.ts:1\n\n\[explore agent · done · 1 tool call · /)
    // the child is stored, linked to its parent, and saw only the role's tools and brief
    const child = store.get(start.agentId)!
    expect(child.meta).toMatchObject({ parentId: s.id, agentRole: 'explore', title: 'explore task', parentToolCallId: start.toolCallId })
    const childCall = model.calls.find((c) => c.prompt.find((m) => m.role === 'system' && String(m.content).startsWith('You are a sub-agent')))!
    expect(String(childCall.prompt[0].content)).toMatch(/role: explore/)
    expect((childCall.tools ?? []).map((t: any) => t.name).sort()).toEqual(['CodeCalls', 'CodeImpact', 'CodeOutline', 'CodeSymbol', 'Diagnostics', 'FindReferences', 'Glob', 'GoToDefinition', 'Grep', 'Read', 'RepoMap', 'Symbols', 'TypeInfo'])
    expect(s.messages().at(-1)).toMatchObject({ role: 'assistant' })
  })

  it('runs several Task calls in one step in parallel', async () => {
    const { s } = session(
      {
        turns: [[{ toolCalls: [task('explore', 'one'), task('map', 'two'), task('review', 'three')] }, { text: 'all done' }]],
      },
      {},
      5,
    )
    const order: string[] = []
    const events = await collect(s, 'go', (e) => {
      if (e.type === 'subagent.start' || e.type === 'subagent.done') order.push(`${e.type}:${e.role}`)
    })
    expect(order.slice(0, 3).every((x) => x.startsWith('subagent.start'))).toBe(true)
    const results = s.messages().find((m) => m.role === 'tool') as any
    expect(results.content.map((p: any) => p.output.value.split('\n')[0])).toEqual([
      '(mock) explore agent report: one',
      '(mock) map agent report: two',
      '(mock) review agent report: three',
    ])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
  })

  it('limits writer roles to the writer slots and caps Task calls per turn', async () => {
    const { s } = session(
      { turns: [[{ toolCalls: [task('build', 'b1'), task('build', 'b2'), task('explore', 'e1')] }, { text: 'ok' }]] },
      { taskLimits: { maxWriters: 1, maxPerTurn: 2 } },
      3,
    )
    const order: string[] = []
    const events = await collect(s, 'go', (e) => {
      if (e.type === 'subagent.start' || e.type === 'subagent.done') order.push(`${e.type === 'subagent.start' ? '+' : '-'}${e.role}`)
    })
    // the second builder waits for the first; the explorer is over the per-turn cap
    expect(order.indexOf('-build')).toBeLessThan(order.lastIndexOf('+build'))
    const capped = events.find((e) => e.type === 'tool.result' && e.isError) as any
    expect(capped.output).toMatch(/at most 2 Task calls per turn/)
  })

  it('rejects unknown roles', async () => {
    const { s } = session({ turns: [[{ toolCalls: [task('wizard', 'x')] }, { text: 'ok' }]] })
    const events = await collect(s, 'go')
    const r = events.find((e) => e.type === 'tool.result') as any
    expect(r.isError).toBe(true)
    expect(r.output).toMatch(/Unknown sub-agent role "wizard".*explore, review/)
  })
})

describe('sub-agent permissions never exceed the parent', () => {
  const writeScript: MockScript = {
    turns: [[{ toolCalls: [task('build', 'make notes')] }, { text: 'parent done' }]],
    subagents: [
      {
        match: 'make notes',
        steps: [
          { toolCalls: [{ name: 'Bash', input: { command: 'rm -f app.ts' } }] },
          { toolCalls: [{ name: 'Write', input: { file_path: 'notes.md', content: 'hi\n' } }] },
          { text: 'tried' },
        ],
      },
    ],
  }

  it('applies the parent deny rules and asks the parent user (routed through parent.respond)', async () => {
    const { s } = session(writeScript, { mode: 'default', rules: { deny: ['Bash(rm *)'] } })
    const events = await collect(s, 'go', (e) => {
      if (e.type === 'permission.request') {
        expect(e.agent?.role).toBe('build')
        expect(s.pendingRequests()).toContain(e.requestId)
        s.respond(e.requestId, 'deny', 'not now')
      }
    })
    expect(fs.existsSync(path.join(dir, 'app.ts'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'notes.md'))).toBe(false)
    const denied = events.filter((e) => e.type === 'permission.result' && e.agent).map((e: any) => e.decision)
    expect(denied).toEqual(['deny_rule', 'deny'])
  })

  it('a child in plan mode cannot write, even in a role that has Write', async () => {
    const { s } = session(writeScript, { mode: 'plan' })
    await collect(s, 'go', (e) => {
      if (e.type === 'permission.request') s.respond(e.requestId, 'approve')
    })
    expect(fs.existsSync(path.join(dir, 'notes.md'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'app.ts'))).toBe(true)
  })

  it('PreToolUse hooks guard sub-agents too', async () => {
    const { s } = session(writeScript, {
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo "no shell in tests" >&2; exit 2' }] }] },
      hookEnv: { PATH: process.env.PATH },
    })
    const events = await collect(s, 'go')
    expect(events.some((e) => e.type === 'hook.result' && e.agent?.role === 'build' && e.outcome === 'blocked')).toBe(true)
    expect(fs.existsSync(path.join(dir, 'app.ts'))).toBe(true)
    // auto mode: the Write went through and is part of the parent's checkpoint
    expect(fs.readFileSync(path.join(dir, 'notes.md'), 'utf8')).toBe('hi\n')
    const plan = s.rewindPreview(0)
    expect(plan.files.map((f) => [path.basename(f.path), f.action])).toEqual([['notes.md', 'delete']])
    s.rewind(0, { code: true, conversation: false })
    expect(fs.existsSync(path.join(dir, 'notes.md'))).toBe(false)
  })
})

describe('models and helpers', () => {
  it('uses resolveModel for a role model, and refuses a model switch without one', async () => {
    fs.mkdirSync(path.join(dir, '.ode', 'agents'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.ode', 'agents', 'cheap.md'), '---\ndescription: Cheap reader\nmodel: mock/cheap\n---\nRead things.\n')
    const cheap = new ScriptedMockModel(undefined, { modelId: 'cheap' })
    const { s } = session(
      { turns: [[{ toolCalls: [task('cheap', 'look')] }, { text: 'ok' }]] },
      { resolveModel: (id) => ({ model: cheap, id }) },
    )
    const events = await collect(s, 'go')
    expect(events.find((e) => e.type === 'subagent.start')).toMatchObject({ model: 'mock/cheap' })
    expect(events.find((e) => e.type === 'usage' && e.agent)).toMatchObject({ model: 'mock/cheap' })
    expect(cheap.calls).toHaveLength(1)

    const { s: s2 } = session({ turns: [[{ toolCalls: [task('cheap', 'look')] }, { text: 'ok' }]] })
    const r = (await collect(s2, 'go')).find((e) => e.type === 'tool.result') as any
    expect(r.output).toMatch(/can't switch models/)
  })

  it('agents: false turns the Task tool off', () => {
    const { s } = session([], { agents: false })
    expect(s.tools.get('Task')).toBeUndefined()
    expect(s.agents).toEqual([])
  })

  it('Slots and mergeGenerators', async () => {
    const slots = new Slots(1)
    expect(await slots.acquire()).toBe(true)
    const ac = new AbortController()
    const waiting = slots.acquire(ac.signal)
    ac.abort()
    expect(await waiting).toBe(false)
    const next = slots.acquire()
    slots.release()
    expect(await next).toBe(true)

    async function* g(name: string, n: number, ms: number) {
      for (let i = 0; i < n; i++) {
        await new Promise((r) => setTimeout(r, ms))
        yield `${name}${i}`
      }
      return name.toUpperCase()
    }
    const out: string[] = []
    for await (const x of mergeGenerators([g('a', 2, 5), g('b', 2, 1)])) out.push(x.done ? `=${x.value}` : x.event)
    expect(out.indexOf('b1')).toBeLessThan(out.indexOf('a1'))
    expect(out.filter((x) => x.startsWith('='))).toEqual(['=B', '=A'])
  })
})
