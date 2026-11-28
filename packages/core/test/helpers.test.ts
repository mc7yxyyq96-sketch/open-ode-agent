import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { BackgroundHelpers, createSession, helperLine, MemorySessionStore, ScriptedMockModel, type AgentEvent, type HelperInfo, type MockScript, type Session } from '../src'

let dir: string
let home: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-helpers-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-helpers-home-'))
  fs.writeFileSync(path.join(dir, 'app.ts'), 'export const answer = 42\n')
})

const bg = (subagent_type: string, prompt: string, extra: Record<string, unknown> = {}) => ({ name: 'Task', input: { description: `${subagent_type} helper`, prompt, subagent_type, run_in_background: true, ...extra } })
const sleep = (cmd: string) => ({ name: 'Bash', input: { command: cmd } })

function session(script: MockScript, extra: Partial<Parameters<typeof createSession>[0]> = {}) {
  const model = new ScriptedMockModel(script)
  const store = new MemorySessionStore()
  const s = createSession({ model, cwd: dir, home, skillDirs: [], mode: 'auto', store, ...extra })
  return { s, model, store }
}

async function collect(s: Session, text: string) {
  const events: AgentEvent[] = []
  for await (const e of s.send(text)) events.push(e)
  return events
}

const ended = (s: Session, id: string) =>
  new Promise<HelperInfo>((resolve) => {
    const h = s.helpers.get(id)
    if (h && h.status !== 'running') return resolve(h)
    const off = s.helpers.onChange((c) => {
      if (c.kind === 'end' && c.helper.id === id) {
        off()
        resolve(c.helper)
      }
    })
  })

const userText = (m: any) => (Array.isArray(m.content) ? m.content.map((p: any) => p.text ?? '').join('') : String(m.content))

describe('background helpers (BL-115c)', () => {
  it('Task with run_in_background returns at once; the report reaches the next turn once', async () => {
    const { s, model, store } = session({
      turns: [[{ toolCalls: [bg('explore', 'Find the answer constant')] }, { text: 'Started a helper.' }], [{ text: 'Got it.' }], [{ text: 'ok' }]],
      subagents: [{ match: 'Find the answer constant', steps: [{ toolCalls: [sleep('sleep 0.3')] }, { text: 'answer = 42 in app.ts:1' }] }],
    })
    const changes: string[] = []
    s.helpers.onChange((c) => changes.push(`${c.kind}:${c.helper.id}:${c.helper.status}`))
    const helperEvents: AgentEvent[] = []
    s.helpers.onEvent((e) => helperEvents.push(e))
    const events = await collect(s, 'look it up in the background')
    const result = events.find((e) => e.type === 'tool.result' && e.name === 'Task') as Extract<AgentEvent, { type: 'tool.result' }>
    expect(result.isError).toBe(false)
    expect(result.output).toMatch(/^Started background helper h-1 \(explore\): explore helper\./)
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    // the main turn ended while the helper still works
    expect(s.helpers.get('h-1')!.status).toBe('running')
    expect(s.busy).toBe(false)
    const h = await ended(s, 'h-1')
    expect(h).toMatchObject({ status: 'done', role: 'explore', toolCalls: 1, steps: 2, report: 'answer = 42 in app.ts:1' })
    expect(changes[0]).toBe('start:h-1:running')
    expect(changes.at(-1)).toBe('end:h-1:done')
    // its events carry the helper ref; subagent.start/done frame them
    const call = helperEvents.find((e) => e.type === 'tool.call') as Extract<AgentEvent, { type: 'tool.call' }>
    expect(call.agent).toMatchObject({ role: 'explore', helper: 'h-1', id: h.agentId })
    expect(helperEvents[0].type).toBe('subagent.start')
    expect(helperEvents.at(-1)).toMatchObject({ type: 'subagent.done', status: 'done', summary: 'answer = 42 in app.ts:1' })
    expect(helperEvents.filter((e) => e.type === 'usage').length).toBe(2)
    expect(store.get(h.agentId)!.meta).toMatchObject({ parentId: s.id, agentBackground: true, agentRun: { status: 'done', toolCalls: 1 } })
    // next user turn: the report goes in as hidden context, once
    await collect(s, 'what did it find?')
    const users = s.messages().filter((m) => m.role === 'user')
    expect(userText(users[1])).toMatch(/background helper h-1 \(explore: explore helper\) done after \d+s · 1 tool call · session .*Report:\nanswer = 42 in app\.ts:1/s)
    await collect(s, 'and now?')
    expect(userText(s.messages().filter((m) => m.role === 'user')[2])).not.toMatch(/background helper/)
    expect(model.calls.length).toBeGreaterThan(3)
  })

  it('reports a helper that ends mid-turn on the next tool result, and HelperStatus can wait for it', async () => {
    const { s } = session({
      turns: [
        [
          { toolCalls: [bg('build', 'quick look')] },
          { toolCalls: [{ name: 'HelperStatus', input: {} }] },
          { toolCalls: [sleep('sleep 0.4')] },
          { text: 'done' },
        ],
        [{ toolCalls: [bg('build', 'slow research')] }, { toolCalls: [{ name: 'HelperStatus', input: { id: 'h-2', wait_seconds: 10 } }] }, { text: 'done 2' }],
      ],
      subagents: [{ match: 'quick look', steps: [{ toolCalls: [sleep('sleep 0.15')] }, { text: '(mock) explore agent report: quick look' }] }, { match: 'slow research', steps: [{ toolCalls: [sleep('sleep 0.2')] }, { text: 'research report' }] }],
    })
    await collect(s, 'go')
    const tool = s.messages().filter((m) => m.role === 'tool') as any[]
    expect(tool[1].content[0].output.value).toMatch(/^h-1 · build · running · /)
    // the helper finished during the Bash sleep: its report rides on that result
    expect(tool[2].content[0].output.value).toMatch(/\[background helper h-1 \(build: build helper\) done .*Report:\n\(mock\) explore agent report: quick look/s)
    await collect(s, 'again')
    const t2 = (s.messages().filter((m) => m.role === 'tool') as any[]).at(-1)
    expect(t2.content[0].output.value).toMatch(/^h-2 · build · done · .*\n\nReport:\nresearch report$/s)
    // told once: HelperStatus delivered it, so the next turn has no note
    await collect(s, 'more')
    expect(userText(s.messages().filter((m) => m.role === 'user').at(-1))).not.toMatch(/background helper h-2/)
  })

  it('SteerHelper reaches the running helper; StopHelper stops one', async () => {
    const { s, model } = session({
      turns: [
        [
          { toolCalls: [bg('build', 'steer me'), bg('build', 'stop me')] },
          { toolCalls: [sleep('sleep 0.15')] },
          { toolCalls: [{ name: 'SteerHelper', input: { id: 'h-1', message: 'Also check README' } }, { name: 'StopHelper', input: { id: 'h-2' } }] },
          { text: 'ok' },
        ],
      ],
      subagents: [
        { match: 'steer me', steps: [{ toolCalls: [sleep('sleep 0.4')] }, { text: 'steered report' }] },
        { match: 'stop me', steps: [{ toolCalls: [sleep('sleep 5')] }, { text: 'never' }] },
      ],
    })
    const t0 = Date.now()
    await collect(s, 'go')
    const last = (s.messages().filter((m) => m.role === 'tool') as any[]).at(-1)
    expect(last.content[0].output.value).toMatch(/^Sent to h-1\. h-1 · build · running · .* · 1 steer/)
    expect(last.content[1].output.value).toMatch(/^Stopped h-2\. h-2 · build · stopped/)
    expect(Date.now() - t0).toBeLessThan(4000)
    const h1 = await ended(s, 'h-1')
    expect(h1.status).toBe('done')
    expect(h1.steers).toBe(1)
    const childCalls = model.calls.filter((c) => c.prompt.some((m: any) => m.role === 'user' && userText(m).includes('Also check README')))
    expect(childCalls.length).toBeGreaterThan(0)
    expect(s.helpers.get('h-2')!.status).toBe('stopped')
  })

  it('routes a helper approval through session.respond and follows mode changes', async () => {
    const { s } = session(
      {
        turns: [[{ toolCalls: [bg('build', 'write a file')] }, { text: 'started' }]],
        subagents: [{ match: 'write a file', steps: [{ toolCalls: [{ name: 'Write', input: { file_path: path.join(dir, 'new.txt'), content: 'hi\n' } }] }, { text: 'wrote new.txt' }] }],
      },
      { mode: 'default' },
    )
    const req = new Promise<Extract<AgentEvent, { type: 'permission.request' }>>((resolve) => s.helpers.onEvent((e) => e.type === 'permission.request' && resolve(e)))
    await collect(s, 'go')
    const r = await req
    expect(r.agent?.helper).toBe('h-1')
    expect(s.pendingRequests()).toContain(r.requestId)
    expect(s.helpers.get('h-1')!.activity).toBe('waiting for approval')
    s.respond(r.requestId, 'approve')
    const h = await ended(s, 'h-1')
    expect(h.status).toBe('done')
    expect(fs.readFileSync(path.join(dir, 'new.txt'), 'utf8')).toBe('hi\n')
  })

  it('rejects background + depends_on, caps running helpers, and children get no helper tools', async () => {
    const { s, model } = session(
      {
        turns: [[{ toolCalls: [bg('explore', 'one', { id: 'a' })] }, { toolCalls: [bg('explore', 'slow 1'), bg('explore', 'slow 2'), bg('explore', 'slow 3')] }, { text: 'x' }]],
        subagents: ['slow 1', 'slow 2', 'slow 3'].map((m) => ({ match: m, steps: [{ toolCalls: [sleep('sleep 0.3')] }, { text: `${m} done` }] })),
      },
      { helpers: new BackgroundHelpers({ maxRunning: 2 }) },
    )
    await collect(s, 'go')
    const tool = s.messages().filter((m) => m.role === 'tool') as any[]
    expect(tool[0].content[0].output.value).toMatch(/cannot be combined with id \/ depends_on/)
    const outs = tool[1].content.map((p: any) => p.output.value)
    expect(outs[0]).toMatch(/^Started background helper h-1/)
    expect(outs[1]).toMatch(/^Started background helper h-2/)
    expect(outs[2]).toMatch(/2 background helpers are already running/)
    expect(s.tools.get('HelperStatus')).toBeTruthy()
    const childCall = model.calls.find((c) => c.prompt.some((m: any) => m.role === 'system' && String(m.content).startsWith('You are a sub-agent')))!
    expect((childCall.tools ?? []).map((t: any) => t.name)).not.toContain('HelperStatus')
    await s.helpers.stopAll()
    expect(s.helpers.list().every((h) => h.status !== 'running')).toBe(true)
  })

  it('formats helper lines', () => {
    const h: HelperInfo = { id: 'h-3', agentId: 'x', toolCallId: 't', role: 'review', description: 'Review the diff', model: 'mock/scripted', status: 'running', startedAt: new Date(1000).toISOString(), steps: 2, toolCalls: 1, inputTokens: 0, outputTokens: 0, activity: 'Grep', steers: 2 }
    expect(helperLine(h, 13_000)).toBe('h-3 · review · running · 12s · 1 tool call · now: Grep · 2 steers — Review the diff')
  })
})
