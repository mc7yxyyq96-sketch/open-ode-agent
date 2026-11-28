import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, applyEvent, emptyState, planPending, PLAN_MODE_LABEL, type ChatState } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planx-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'planx-home-'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const PLAN = '## Steps\n1. Change one to two in a.txt\n2. Explain the change\n'
const script = {
  turns: [
    [{ text: 'Looked around.', toolCalls: [{ name: 'PresentPlan', input: { title: 'Make it two', plan: PLAN } }] }, { text: 'Plan is ready.' }],
    [{ toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] }, { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'one', new_string: 'two' } }] }, { text: 'done editing' }],
  ],
}

async function boot() {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, type: string) {
  return new Promise<WireEvent[]>((resolve) => {
    const events: WireEvent[] = []
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      if (e.type === type) {
        sub.close()
        resolve(events)
      }
    })
  })
}

describe('plan mode → Execute plan over the API', () => {
  it('saves the plan, then runs it in the chosen mode', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'plan' })).meta.id
    await expect(c.executePlan(id, 'auto')).rejects.toThrow(/no plan/)

    const d1 = until(c, id, 'done')
    await c.send(id, 'make it two')
    const ev1 = await d1
    const saved = ev1.find((e) => e.type === 'plan.saved') as any
    expect(saved.plan).toMatchObject({ title: 'Make it two', steps: ['Change one to two in a.txt', 'Explain the change'] })
    expect(fs.readFileSync(path.join(dir, '.ode', 'plans', `${id}.md`), 'utf8')).toContain('# Make it two')
    let st: ChatState = emptyState()
    for (const e of ev1) st = applyEvent(st, e)
    expect(planPending(st.plan, 'plan')).toBe(true)

    const detail = await c.getSession(id)
    expect(detail.meta.plan?.title).toBe('Make it two')
    await expect(c.executePlan(id, 'plan' as any)).rejects.toThrow(/mode must be/)

    // the user edits the document before executing
    fs.appendFileSync(saved.plan.path, '3. USER STEP\n')
    const d2 = until(c, id, 'done')
    const r = await c.executePlan(id, 'acceptEdits')
    expect(r).toEqual({ ok: true, mode: 'acceptEdits', edited: true, missing: false })
    const ev2 = await d2
    const types = ev2.map((e) => e.type)
    expect(types).toContain('plan.executed')
    expect(types).not.toContain('permission.request') // acceptEdits: the edit applies
    const upd = ev2.find((e) => e.type === 'session.updated') as any
    expect(upd.mode).toBe('acceptEdits')
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('two\n')
    for (const e of ev2) st = applyEvent(st, e)
    expect(planPending(st.plan, 'acceptEdits')).toBe(false)
    expect(st.items.some((i) => i.kind === 'notice' && i.text.includes(PLAN_MODE_LABEL.acceptEdits))).toBe(true)

    const after = await c.getSession(id)
    expect(after.mode).toBe('acceptEdits')
    expect(after.meta.plan?.executedMode).toBe('acceptEdits')
    expect(JSON.stringify(after.messages)).toContain('USER STEP') // hidden brief carries the edited doc
  })
})
