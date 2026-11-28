import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createSession,
  EXPERIENCE_HARM_MIN_FAILS,
  experienceHarm,
  experienceOutcomeOf,
  experienceRetiredWhy,
  experienceUndoable,
  loadExperience,
  loadSettings,
  promoteExperience,
  PROPOSE_EXPERIENCE_TOOL,
  recordExperienceOutcome,
  recordSuccessfulRun,
  retiredRulesFor,
  retireExperience,
  rollbackExperience,
  saveExperienceSetting,
  ScriptedMockModel,
  type AgentEvent,
  type ExperienceProposal,
} from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-harm-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-harm-proj-'))
})

const rule: ExperienceProposal = { kind: 'rule', title: 'Always rerun the full build', text: 'After any edit, run the full build twice before answering.' }
const t0 = Date.now() - 600_000
const at = (k: number) => new Date(t0 + k * 1000)
const active = () => {
  const id = recordSuccessfulRun(home, { sessionId: 's0', cwd: proj, proposals: [rule], now: at(-10) })[0]!.item.id
  promoteExperience(home, id, { force: true, now: at(-9) })
  return id
}
const item = (id: string) => loadExperience(home).items.find((i) => i.id === id)!
async function drain(it: AsyncIterable<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of it) out.push(e)
  return out
}

describe('BL-196 evidence of harm', () => {
  it('classifies turn ends: loop / max_steps bad, clean stop ok, errors and stops not counted', () => {
    expect(experienceOutcomeOf('loop', false)).toEqual({ ok: false, reason: 'loop' })
    expect(experienceOutcomeOf('max_steps', true)).toEqual({ ok: false, reason: 'max_steps' })
    expect(experienceOutcomeOf('stop', false)).toEqual({ ok: true })
    expect(experienceOutcomeOf('stop', true)).toBeUndefined()
    for (const r of ['error', 'aborted', 'blocked']) expect(experienceOutcomeOf(r, false)).toBeUndefined()
  })

  it('one outcome per chat; retires after enough bad chats, with a reason, and undo brings it back', () => {
    const id = active()
    // the same chat failing again still counts once
    for (let k = 0; k < 4; k++) expect(recordExperienceOutcome(home, { sessionId: 'a', ids: [id], ok: false, reason: 'loop', now: at(k) })).toEqual([])
    expect(experienceHarm(item(id))).toMatchObject({ failed: 1, ok: 0, loop: 1, harmful: false })
    expect(recordExperienceOutcome(home, { sessionId: 'b', ids: [id], ok: true, now: at(5) })).toEqual([])
    expect(recordExperienceOutcome(home, { sessionId: 'c', ids: [id], ok: false, reason: 'max_steps', now: at(6) })).toEqual([])
    // 3 bad vs 1 good: harmful (3 >= 2×1)
    const r = recordExperienceOutcome(home, { sessionId: 'd', ids: [id], ok: false, reason: 'loop', now: at(7) })
    expect(r).toEqual([expect.objectContaining({ id, failed: EXPERIENCE_HARM_MIN_FAILS, ok: 1 })])
    expect(r[0]!.reason).toMatch(/3 of 4 chats/)
    const i = item(id)
    expect(i.status).toBe('retired')
    expect(i.history.at(-1)).toMatchObject({ action: 'retired', by: 'agent', auto: { failed: 3, ok: 1 } })
    expect(experienceUndoable(i.history.at(-1)!)).toBe(true)
    expect(experienceRetiredWhy(i)).toMatchObject({ by: 'agent', auto: { failed: 3, ok: 1 } })
    // the agent is told about it
    expect(retiredRulesFor(home, proj).map((x) => x.id)).toEqual([id])
    // undo: active again, and judged fresh
    expect(rollbackExperience(home, id, at(20)).undid).toBe('retired')
    expect(item(id).status).toBe('active')
    expect(experienceHarm(item(id))).toMatchObject({ failed: 0, ok: 0, harmful: false })
  })

  it('good chats protect a lesson; autoRetire false only records', () => {
    const id = active()
    for (const s of ['g1', 'g2']) recordExperienceOutcome(home, { sessionId: s, ids: [id], ok: true, now: at(1) })
    for (const s of ['b1', 'b2', 'b3']) recordExperienceOutcome(home, { sessionId: s, ids: [id], ok: false, reason: 'loop', now: at(2) })
    expect(experienceHarm(item(id))).toMatchObject({ failed: 3, ok: 2, harmful: false })
    expect(item(id).status).toBe('active')
    const id2 = recordSuccessfulRun(home, { sessionId: 's9', cwd: proj, proposals: [{ kind: 'rule', title: 'Use tabs', text: 'Indent with tabs in every file you touch.' }], now: at(-5) })[0]!.item.id
    promoteExperience(home, id2, { force: true, now: at(-4) })
    for (const s of ['x1', 'x2', 'x3', 'x4']) expect(recordExperienceOutcome(home, { sessionId: s, ids: [id2], ok: false, reason: 'max_steps', autoRetire: false, now: at(3) })).toEqual([])
    expect(experienceHarm(item(id2))).toMatchObject({ failed: 4, harmful: true })
    expect(item(id2).status).toBe('active')
  })

  it('reactivating starts a fresh window', () => {
    const id = active()
    for (const s of ['a', 'b', 'c']) recordExperienceOutcome(home, { sessionId: s, ids: [id], ok: false, reason: 'loop', now: at(1), autoRetire: false })
    retireExperience(home, id, at(2))
    promoteExperience(home, id, { now: at(3) })
    expect(experienceHarm(item(id)).failed).toBe(0)
  })

  it('a user reason is kept, checked and shown to the agent', () => {
    const id = active()
    expect(() => retireExperience(home, id, new Date(), 'x'.repeat(201))).toThrow()
    expect(() => retireExperience(home, id, new Date(), 'password: hunter2hunter2xyz')).toThrow()
    retireExperience(home, id, new Date(), 'it slows everything down')
    expect(experienceRetiredWhy(item(id))).toMatchObject({ by: 'user', reason: 'it slows everything down' })
    const s = createSession({ model: new ScriptedMockModel({ turns: [] }), cwd: proj, home, skillDirs: [], memory: true })
    expect(s.system.text).toContain('Retired lessons: do NOT follow these')
    expect(s.system.text).toContain('the user retired it: "it slows everything down"')
  })

  it('proposing a retired lesson again tells the agent why it was retired', async () => {
    const id = active()
    retireExperience(home, id, new Date(), 'it slows everything down')
    const propose = { name: PROPOSE_EXPERIENCE_TOOL, input: { ...rule } }
    const s = createSession({ model: new ScriptedMockModel({ turns: [[{ toolCalls: [propose] }, { text: 'ok' }]] }), cwd: proj, home, skillDirs: [], memory: true })
    const ev = await drain(s.send('go'))
    const out = (ev.find((e) => e.type === 'tool.result') as any).output as string
    expect(out).toContain(`retired lesson ${id}`)
    expect(out).toContain('the user retired it: "it slows everything down"')
  })

  it('sessions that run out of steps retire the rule and emit experience.retired', async () => {
    const id = active()
    const propose = { name: PROPOSE_EXPERIENCE_TOOL, input: { kind: 'rule', title: 'Other', text: 'Some other lesson text here.' } }
    let last: AgentEvent[] = []
    for (let k = 0; k < EXPERIENCE_HARM_MIN_FAILS; k++) {
      const s = createSession({ model: new ScriptedMockModel({ turns: [[{ toolCalls: [propose] }, { toolCalls: [propose] }, { text: 'late' }]] }), cwd: proj, home, skillDirs: [], memory: true, maxSteps: 1 })
      expect(s.system.text).toContain(rule.title)
      last = await drain(s.send('go'))
      expect(last.at(-1)).toMatchObject({ type: 'done', reason: 'max_steps' })
    }
    const ret = last.find((e) => e.type === 'experience.retired') as Extract<AgentEvent, { type: 'experience.retired' }>
    expect(ret.items).toEqual([expect.objectContaining({ id, kind: 'rule', title: rule.title, failed: 3, ok: 0 })])
    expect(item(id).status).toBe('retired')
  })

  it('a live autoRetire switch off keeps the rule; the setting is saved in settings.json', async () => {
    const id = active()
    saveExperienceSetting(home, { autoRetire: false })
    expect(loadSettings(proj, home).experience).toMatchObject({ autoRetire: false })
    const propose = { name: PROPOSE_EXPERIENCE_TOOL, input: { kind: 'rule', title: 'Other', text: 'Some other lesson text here.' } }
    for (let k = 0; k < 4; k++) {
      const s = createSession({ model: new ScriptedMockModel({ turns: [[{ toolCalls: [propose] }, { toolCalls: [propose] }]] }), cwd: proj, home, skillDirs: [], memory: true, maxSteps: 1, experienceAutoRetire: () => loadSettings(proj, home).experience?.autoRetire ?? true })
      const ev = await drain(s.send('go'))
      expect(ev.some((e) => e.type === 'experience.retired')).toBe(false)
    }
    expect(item(id).status).toBe('active')
    expect(experienceHarm(item(id))).toMatchObject({ failed: 4, harmful: true })
  })
})
