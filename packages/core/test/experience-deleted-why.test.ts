import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  createSession,
  defineTool,
  deleteExperience,
  editExperience,
  experienceFile,
  forgetTombstone,
  loadExperience,
  promoteExperience,
  PROPOSE_EXPERIENCE_TOOL,
  recordSuccessfulRun,
  restoreExperience,
  retiredRulesFor,
  retireExperience,
  ScriptedMockModel,
  setTombstoneReason,
  tombstonesFor,
  type AgentEvent,
  type ExperienceProposal,
} from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-delwhy-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-delwhy-proj-'))
})

const rule: ExperienceProposal = { kind: 'rule', title: 'Always rerun the full build', text: 'After any edit, run the full build twice before answering.' }
const rule2: ExperienceProposal = { kind: 'rule', title: 'Prefer pnpm filters', text: 'Use pnpm --filter to run one package’s tests quickly.' }
const t0 = Date.now() - 600_000
const at = (k: number) => new Date(t0 + k * 1000)
const active = (p = rule, k = 0) => {
  const id = recordSuccessfulRun(home, { sessionId: `s${k}`, cwd: proj, proposals: [p], now: at(k - 10) })[0]!.item.id
  promoteExperience(home, id, { force: true, now: at(k - 9) })
  return id
}
async function drain(it: AsyncIterable<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of it) out.push(e)
  return out
}
const sysOf = (m: ScriptedMockModel, k: number) => {
  const sys = m.calls[k]!.prompt.find((x) => x.role === 'system')
  return typeof sys?.content === 'string' ? sys.content : ''
}

describe('BL-198 deleted lessons: the agent is told why', () => {
  it('delete keeps a checked reason on the tombstone; the prompt lists deleted rules as do-NOT-follow', () => {
    const id = active()
    expect(() => deleteExperience(home, id, new Date(), 'x'.repeat(201))).toThrow()
    expect(() => deleteExperience(home, id, new Date(), 'password: hunter2hunter2xyz')).toThrow()
    expect(loadExperience(home).items.some((i) => i.id === id)).toBe(true)
    const { tombstone } = deleteExperience(home, id, at(1), '  it   breaks CI  ')
    expect(tombstone).toMatchObject({ reason: 'it breaks CI', reasonBy: 'user' })
    expect(loadExperience(home).tombstones[0]).toMatchObject({ reason: 'it breaks CI', reasonBy: 'user' })
    const r = retiredRulesFor(home, proj)
    expect(r).toEqual([expect.objectContaining({ id, why: expect.objectContaining({ deleted: true, by: 'user', reason: 'it breaks CI' }) })])
    const s = createSession({ model: new ScriptedMockModel({ turns: [] }), cwd: proj, home, skillDirs: [], memory: true })
    expect(s.system.text).toContain('Retired or deleted lessons: do NOT follow these')
    expect(s.system.text).toContain(`[${id}] ${rule.title}`)
    expect(s.system.text).toContain('the user deleted it: "it breaks CI"')
  })

  it('without a reason, a retired lesson’s reason carries over; no reason at all = not in the prompt', () => {
    const a = active(rule, 0)
    retireExperience(home, a, at(1), 'too slow')
    expect(deleteExperience(home, a, at(2)).tombstone).toMatchObject({ reason: 'too slow', reasonBy: 'user' })
    const b = active(rule2, 5)
    expect(deleteExperience(home, b, at(6)).tombstone.reason).toBeUndefined()
    expect(retiredRulesFor(home, proj).map((x) => x.id)).toEqual([a])
  })

  it('a reason can be added or cleared later; restore and forget take it out of the prompt', () => {
    const id = active()
    deleteExperience(home, id, at(1))
    expect(retiredRulesFor(home, proj)).toEqual([])
    expect(setTombstoneReason(home, id, 'wrong for this repo')).toMatchObject({ reason: 'wrong for this repo', reasonBy: 'user' })
    expect(retiredRulesFor(home, proj).map((x) => x.why.reason)).toEqual(['wrong for this repo'])
    setTombstoneReason(home, id, null)
    expect(retiredRulesFor(home, proj)).toEqual([])
    expect(() => setTombstoneReason(home, 'exp_nope', 'x')).toThrow(/No deleted/)
    setTombstoneReason(home, id, 'again')
    restoreExperience(home, id)
    expect(retiredRulesFor(home, proj)).toEqual([])
    const id2 = active(rule2, 5)
    deleteExperience(home, id2, at(6), 'nah')
    forgetTombstone(home, id2)
    expect(retiredRulesFor(home, proj)).toEqual([])
  })

  it('only tombstones for this folder count; skills are never listed; a bad stored reason is dropped', () => {
    const id = active()
    deleteExperience(home, id, at(1), 'breaks CI')
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-delwhy-other-'))
    expect(tombstonesFor(home, other)).toEqual([])
    expect(retiredRulesFor(home, other)).toEqual([])
    expect(tombstonesFor(home, path.join(proj, 'sub')).map((t) => t.id)).toEqual([id])
    const sk = recordSuccessfulRun(home, { sessionId: 'k', cwd: proj, proposals: [{ kind: 'skill', title: 'Release steps', text: '1. bump\n2. tag' }] })[0]!.item.id
    deleteExperience(home, sk, at(2), 'not how we release')
    expect(retiredRulesFor(home, proj).map((x) => x.id)).toEqual([id])
    const raw = JSON.parse(fs.readFileSync(experienceFile(home), 'utf8'))
    raw.tombstones[0].reason = 42
    raw.tombstones[0].reasonBy = 'user'
    fs.writeFileSync(experienceFile(home), JSON.stringify(raw))
    expect(loadExperience(home).tombstones[0]!.reason).toBeUndefined()
    expect(loadExperience(home).tombstones[0]!.reasonBy).toBeUndefined()
  })

  it('proposing a deleted lesson again tells the agent the user’s reason', async () => {
    const id = active()
    deleteExperience(home, id, at(1), 'it breaks CI')
    const propose = { name: PROPOSE_EXPERIENCE_TOOL, input: { ...rule } }
    const s = createSession({ model: new ScriptedMockModel({ turns: [[{ toolCalls: [propose] }, { text: 'ok' }]] }), cwd: proj, home, skillDirs: [], memory: true })
    const ev = await drain(s.send('go'))
    const out = (ev.find((e) => e.type === 'tool.result') as any).output as string
    expect(out).toContain('the user deleted a similar lesson before')
    expect(out).toContain(`${id}, the user's reason: "it breaks CI"`)
  })
})

describe('BL-198 lessons changed during a turn reach the next step', () => {
  /** a tool standing in for the user changing lessons in the app while the agent works */
  const userTool = (fn: () => void) =>
    defineTool({
      name: 'Probe',
      kind: 'read',
      description: 'look around',
      inputSchema: z.object({}),
      subject: () => ({ tool: 'Probe', kind: 'read', paths: [] }),
      execute: async () => (fn(), { output: 'done' }),
    })

  it('a rule retired mid-turn leaves the prompt before the next step, with an experience.refreshed event', async () => {
    const id = active()
    const model = new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'Probe', input: {} }] }, { text: 'finished' }]] })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, extraTools: [userTool(() => retireExperience(home, id, new Date(), 'it slows everything down'))] })
    const ev = await drain(s.send('go'))
    expect(sysOf(model, 0)).toContain(`- [${id}] ${rule.title}`)
    expect(sysOf(model, 1)).toContain('the user retired it: "it slows everything down"')
    expect(sysOf(model, 1).indexOf('Lessons learned from your earlier')).toBe(-1)
    const r = ev.find((e) => e.type === 'experience.refreshed') as Extract<AgentEvent, { type: 'experience.refreshed' }>
    expect(r.items).toEqual([{ id, title: rule.title, change: 'retired' }])
    // the retired rule is not blamed for how this chat ends
    const it = loadExperience(home).items.find((i) => i.id === id)!
    expect(it.outcomes ?? []).toEqual([])
  })

  it('deleted, edited and newly approved rules are reported; nothing changes → no event, same prompt', async () => {
    const a = active(rule, 0)
    const b = active(rule2, 5)
    const c = recordSuccessfulRun(home, { sessionId: 'c1', cwd: proj, proposals: [{ kind: 'rule', title: 'Read the changelog', text: 'Check CHANGELOG.md before bumping versions anywhere.' }] })[0]!.item.id
    const model = new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'Probe', input: {} }] }, { toolCalls: [{ name: 'Probe', input: {} }] }, { text: 'finished' }]] })
    let n = 0
    const s = createSession({
      model,
      cwd: proj,
      home,
      skillDirs: [],
      memory: true,
      extraTools: [
        userTool(() => {
          if (n++) return
          deleteExperience(home, a, new Date(), 'breaks CI')
          editExperience(home, b, { text: 'Use pnpm --filter <pkg> test for one package.' })
          promoteExperience(home, c, { force: true })
        }),
      ],
    })
    const ev = await drain(s.send('go'))
    const refreshed = ev.filter((e) => e.type === 'experience.refreshed') as Array<Extract<AgentEvent, { type: 'experience.refreshed' }>>
    expect(refreshed).toHaveLength(1)
    expect(refreshed[0]!.items).toEqual(
      expect.arrayContaining([
        { id: a, title: rule.title, change: 'deleted' },
        { id: b, title: rule2.title, change: 'edited' },
        { id: c, title: 'Read the changelog', change: 'approved' },
      ]),
    )
    expect(sysOf(model, 1)).toContain('the user deleted it: "breaks CI"')
    expect(sysOf(model, 1)).toContain('Use pnpm --filter <pkg> test for one package.')
    expect(sysOf(model, 1)).toContain(`[${c}] Read the changelog`)
    expect(sysOf(model, 2)).toBe(sysOf(model, 1))
    // the newly approved rule counts as used by this chat
    expect(loadExperience(home).items.find((i) => i.id === c)!.uses.sessions).toContain(s.id)
  })

  it('a turn with no lesson changes keeps one prompt and emits nothing', async () => {
    active()
    const model = new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'Probe', input: {} }] }, { text: 'finished' }]] })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, extraTools: [userTool(() => {})] })
    const ev = await drain(s.send('go'))
    expect(ev.some((e) => e.type === 'experience.refreshed')).toBe(false)
    expect(sysOf(model, 1)).toBe(sysOf(model, 0))
  })

  it('with experience off nothing is checked', async () => {
    const id = active()
    const model = new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'Probe', input: {} }] }, { text: 'finished' }]] })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, experience: false, extraTools: [userTool(() => retireExperience(home, id, new Date(), 'x y z'))] })
    const ev = await drain(s.send('go'))
    expect(ev.some((e) => e.type === 'experience.refreshed')).toBe(false)
    expect(sysOf(model, 1)).toBe(sysOf(model, 0))
  })
})
