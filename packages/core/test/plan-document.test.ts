import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createSession,
  executePlanMessage,
  looksLikePlan,
  MemorySessionStore,
  PLAN_TOOL,
  planPath,
  planSteps,
  planTitleFrom,
  readPlan,
  renderPlanDocument,
  savePlan,
  ScriptedMockModel,
  type AgentEvent,
  type MockStep,
} from '../src'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-plan-'))
})

const PLAN = `## Context
The CLI crashes on empty config files.

## Steps
1. Add a guard in \`loadSettings\` for empty files
2. **Write** a regression test in [settings.test.ts](test/settings.test.ts)
3. Update the README troubleshooting section

\`\`\`ts
1. not a step
\`\`\`

## Verification
- run pnpm test`

async function drain(gen: AsyncGenerator<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of gen) out.push(e)
  return out
}
const toolNames = (call: any) => (call.tools ?? []).map((t: any) => t.name)

describe('plan documents (parsing)', () => {
  it('extracts ordered steps, ignoring code fences and markup', () => {
    expect(planSteps(PLAN)).toEqual([
      'Add a guard in loadSettings for empty files',
      'Write a regression test in settings.test.ts',
      'Update the README troubleshooting section',
    ])
  })

  it('falls back to checkboxes, step headings and bullets', () => {
    expect(planSteps('- [ ] one\n- [x] two')).toEqual(['one', 'two'])
    expect(planSteps('## Step 1: Parse\ntext\n## Step 2: Render\n')).toEqual(['Parse', 'Render'])
    expect(planSteps('- alpha\n  - nested\n- beta')).toEqual(['alpha', 'beta'])
    expect(planSteps('just prose')).toEqual([])
  })

  it('recognises plan-shaped answers and titles', () => {
    expect(looksLikePlan(PLAN)).toBe(true)
    expect(looksLikePlan('1. a\n2. b')).toBe(false) // too short
    expect(looksLikePlan('x'.repeat(400))).toBe(false) // no steps
    expect(planTitleFrom('# Fix empty config crash\n\n1. a', 'Plan')).toBe('Fix empty config crash')
    expect(planTitleFrom('**Plan:** fix it', 'Plan')).toBe('Plan: fix it')
    expect(planTitleFrom('  ', 'Plan')).toBe('Plan')
  })

  it('renders without duplicating the title heading', () => {
    expect(renderPlanDocument('Fix it', '# Fix it\n\n1. a')).toBe('# Fix it\n\n1. a\n')
    expect(renderPlanDocument('Fix it', '1. a')).toBe('# Fix it\n\n1. a\n')
  })

  it('saves atomically, bumps versions and notices user edits', () => {
    const { record: a, document: docA } = savePlan({ cwd: dir, sessionId: 's/1', title: 'Fix', markdown: PLAN, source: 'tool' })
    expect(a.path).toBe(planPath(dir, 's/1'))
    expect(a.relPath).toBe(path.join('.ode', 'plans', path.basename(a.path)))
    expect(path.basename(a.path)).not.toContain('/')
    expect(a.version).toBe(1)
    expect(a.steps).toHaveLength(3)
    expect(docA).toBe(renderPlanDocument('Fix', PLAN))
    expect(readPlan(a)).toEqual({ document: docA, edited: false })
    const { record: b } = savePlan({ cwd: dir, sessionId: 's/1', title: 'Fix v2', markdown: PLAN, source: 'tool', previous: a })
    expect(b.version).toBe(2)
    expect(fs.readdirSync(path.dirname(a.path))).toEqual([path.basename(a.path)]) // no tmp files left
    fs.appendFileSync(b.path, '\n4. Also bump the version\n')
    expect(readPlan(b)?.edited).toBe(true)
    const msg = executePlanMessage(b, readPlan(b))
    expect(msg.text).toBe('Execute the plan: Fix v2')
    expect(msg.context).toContain('Also bump the version')
    expect(msg.context).toMatch(/edited/i)
    fs.rmSync(b.path)
    expect(readPlan(b)).toBeUndefined()
  })
})

describe('plan mode → PresentPlan → Execute plan', () => {
  it('offers PresentPlan only in plan mode and saves the document', async () => {
    const store = new MemorySessionStore()
    const script: MockStep[] = [
      { text: 'Here is the plan.', toolCalls: [{ name: PLAN_TOOL, input: { title: 'Fix empty config crash', plan: PLAN } }] },
      { text: 'Plan ready.' },
    ]
    const model = new ScriptedMockModel(script)
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'plan', store })
    const events = await drain(s.send('fix the crash'))
    expect(toolNames(model.calls[0])).toContain(PLAN_TOOL)
    expect(JSON.stringify(model.calls[0].prompt)).toContain(PLAN_TOOL)
    const saved = events.find((e) => e.type === 'plan.saved') as Extract<AgentEvent, { type: 'plan.saved' }>
    expect(saved.plan).toMatchObject({ title: 'Fix empty config crash', source: 'tool', version: 1, relPath: path.join('.ode', 'plans', `${s.id}.md`) })
    expect(saved.document).toBe(fs.readFileSync(saved.plan.path, 'utf8'))
    const res = events.find((e) => e.type === 'tool.result') as any
    expect(res.isError).toBe(false)
    expect(res.output).toContain('3 steps')
    expect(store.get(s.id)?.meta.plan?.hash).toBe(saved.plan.hash)
    expect(s.plan()?.title).toBe('Fix empty config crash')

    // other modes: not offered, and refused if called anyway
    s.setMode('default')
    const m2 = new ScriptedMockModel([{ text: '', toolCalls: [{ name: PLAN_TOOL, input: { title: 'x', plan: PLAN } }] }, { text: 'ok' }])
    const s2 = createSession({ model: m2, cwd: dir, skillDirs: [], mode: 'default' })
    const ev2 = await drain(s2.send('go'))
    expect(toolNames(m2.calls[0])).not.toContain(PLAN_TOOL)
    expect((ev2.find((e) => e.type === 'tool.result') as any).isError).toBe(true)
    expect(ev2.some((e) => e.type === 'plan.saved')).toBe(false)
  })

  it('saves a plan-shaped final answer when the model skips the tool', async () => {
    const model = new ScriptedMockModel([{ text: `# Fix empty config crash\n\n${PLAN}` }])
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'plan' })
    const events = await drain(s.send('plan it'))
    const saved = events.find((e) => e.type === 'plan.saved') as any
    expect(saved.plan).toMatchObject({ source: 'answer', title: 'Fix empty config crash' })
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    // a short conversational reply is not a plan
    const m2 = new ScriptedMockModel([{ text: 'Which file do you mean?' }])
    const s2 = createSession({ model: m2, cwd: dir, skillDirs: [], mode: 'plan' })
    expect((await drain(s2.send('plan it'))).some((e) => e.type === 'plan.saved')).toBe(false)
  })

  it('executes the on-disk (edited) document in the chosen mode', async () => {
    const store = new MemorySessionStore()
    const model = new ScriptedMockModel([
      { text: '', toolCalls: [{ name: PLAN_TOOL, input: { title: 'Fix', plan: PLAN } }] },
      { text: 'Plan saved.' },
      { text: 'Doing step 1.' },
    ])
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'plan', store })
    await drain(s.send('plan'))
    fs.appendFileSync(s.plan()!.path, '\n4. USER-ADDED STEP\n')
    await expect(drain(s.executePlan('plan' as any))).rejects.toThrow(/mode/)
    const events = await drain(s.executePlan('acceptEdits'))
    expect(events[0]).toMatchObject({ type: 'plan.executed', text: 'Execute the plan: Fix', plan: { executedMode: 'acceptEdits' } })
    expect(s.permissions.mode).toBe('acceptEdits')
    expect(store.get(s.id)?.meta.mode).toBe('acceptEdits')
    expect(store.get(s.id)?.meta.plan?.executedAt).toBeTruthy()
    const prompt = JSON.stringify(model.calls[2].prompt)
    expect(prompt).toContain('USER-ADDED STEP')
    expect(toolNames(model.calls[2])).not.toContain(PLAN_TOOL)
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    // the visible user message is the short one; the brief stays hidden
    const users = store.get(s.id)!.messages.filter((m: any) => m.role === 'user')
    expect(JSON.stringify(users.at(-1))).toContain('Execute the plan: Fix')
  })

  it('refuses to execute without a plan', async () => {
    const s = createSession({ model: new ScriptedMockModel([]), cwd: dir, skillDirs: [], mode: 'plan' })
    await expect(drain(s.executePlan('default'))).rejects.toThrow(/no plan/i)
  })
})
