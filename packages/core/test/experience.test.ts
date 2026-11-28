import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  activeRulesFor,
  createSession,
  deleteExperience,
  editExperience,
  EXPERIENCE_MIN_RUNS,
  experienceFile,
  experienceFor,
  experiencePrompt,
  experienceReady,
  experienceRuns,
  experienceSignature,
  forgetTombstone,
  loadExperience,
  loadSkills,
  promoteExperience,
  PROPOSE_EXPERIENCE_TOOL,
  recordSuccessfulRun,
  restoreExperience,
  retireExperience,
  rollbackExperience,
  saveExperienceEnabled,
  loadSettings,
  ScriptedMockModel,
  type AgentEvent,
  type ExperienceProposal,
} from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-exp-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-exp-proj-'))
})

async function drain(it: AsyncIterable<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of it) out.push(e)
  return out
}

const rule: ExperienceProposal = { kind: 'rule', title: 'Unit tests need --run', text: 'Run unit tests with pnpm test -- --run; plain pnpm test starts watch mode.' }
const rec = (sessionId: string, proposals: ExperienceProposal[] = [rule]) => recordSuccessfulRun(home, { sessionId, cwd: proj, proposals })

describe('experience store: evidence and promotion threshold', () => {
  it('a first successful run makes a candidate that is not ready', () => {
    const [r] = rec('s1')
    expect(r).toMatchObject({ created: true, repeat: false })
    expect(r!.item).toMatchObject({ status: 'candidate', scope: 'project', project: path.resolve(proj), kind: 'rule' })
    expect(experienceRuns(r!.item)).toBe(1)
    expect(experienceReady(r!.item)).toBe(false)
    expect(() => promoteExperience(home, r!.item.id)).toThrow(/Not ready/)
    expect(fs.statSync(experienceFile(home)).mode & 0o777).toBe(0o600)
  })

  it('the same session never counts twice; a second session makes it ready', () => {
    const id = rec('s1')[0]!.item.id
    const again = rec('s1')[0]!
    expect(again).toMatchObject({ created: false, repeat: true })
    expect(experienceRuns(again.item)).toBe(1)
    // a reworded version from another session merges into the same lesson
    const other = rec('s2', [{ ...rule, text: 'Run the unit tests with pnpm test -- --run because plain pnpm test starts watch mode.' }])[0]!
    expect(other.item.id).toBe(id)
    expect(experienceRuns(other.item)).toBe(EXPERIENCE_MIN_RUNS)
    expect(experienceReady(other.item)).toBe(true)
    const p = promoteExperience(home, id)
    expect(p.status).toBe('active')
    expect(p.history.at(-1)).toMatchObject({ action: 'promoted', by: 'user' })
    expect(activeRulesFor(home, path.join(proj, 'sub')).map((i) => i.id)).toEqual([id])
    // another project does not see a project lesson
    expect(activeRulesFor(home, os.tmpdir())).toEqual([])
  })

  it('different lessons stay separate; scope user applies everywhere', () => {
    rec('s1', [rule, { kind: 'rule', title: 'Prefer ripgrep', text: 'Search with rg instead of grep -r.', scope: 'user' }])
    const all = loadExperience(home).items
    expect(all).toHaveLength(2)
    expect(experienceFor(home, os.tmpdir()).map((i) => i.title)).toEqual(['Prefer ripgrep'])
  })

  it('refuses secrets and bad input silently in records, loudly via validate', () => {
    const r = rec('s1', [{ kind: 'rule', title: 'Deploy', text: 'Use token: a8F3kd92Lq0 to deploy' }, { kind: 'rule', title: '', text: 'x' }])
    expect(r).toEqual([])
    expect(fs.existsSync(experienceFile(home))).toBe(false)
  })

  it('force promotes a candidate early (user override)', () => {
    const id = rec('s1')[0]!.item.id
    expect(promoteExperience(home, id, { force: true }).status).toBe('active')
  })
})

describe('experience store: attribution, rollback, tombstones', () => {
  const ready = () => {
    const id = rec('s1')[0]!.item.id
    rec('s2')
    return id
  }

  it('rollback undoes promotion, then an edit; nothing left → error', () => {
    const id = ready()
    promoteExperience(home, id)
    editExperience(home, id, { text: 'Use pnpm vitest run for unit tests.' })
    let r = rollbackExperience(home, id)
    expect(r.undid).toBe('edited')
    expect(r.item.text).toBe(rule.text)
    expect(r.item.status).toBe('active')
    r = rollbackExperience(home, id)
    expect(r.undid).toBe('promoted')
    expect(r.item.status).toBe('candidate')
    expect(r.item.promotedAt).toBeUndefined()
    expect(() => rollbackExperience(home, id)).toThrow(/Nothing to undo/)
  })

  it('retire stops injection and rollback brings it back', () => {
    const id = ready()
    promoteExperience(home, id)
    retireExperience(home, id)
    expect(activeRulesFor(home, proj)).toEqual([])
    expect(rollbackExperience(home, id).undid).toBe('retired')
    expect(activeRulesFor(home, proj)).toHaveLength(1)
  })

  it('delete leaves a tombstone that blocks the same (or a similar) lesson; restore brings it back', () => {
    const id = ready()
    const { tombstone } = deleteExperience(home, id)
    expect(tombstone.signature).toBe(experienceSignature('rule', rule.title, rule.text))
    expect(loadExperience(home).items).toEqual([])
    expect(rec('s3')).toEqual([])
    expect(rec('s4', [{ ...rule, title: 'Unit tests need the --run flag' }])).toEqual([])
    // a different lesson is fine
    expect(rec('s5', [{ kind: 'rule', title: 'Lint', text: 'Run pnpm lint before committing.' }])).toHaveLength(1)
    const back = restoreExperience(home, id)
    expect(back).toMatchObject({ id, status: 'candidate' })
    expect(experienceRuns(back)).toBe(2)
    expect(loadExperience(home).tombstones).toEqual([])
    // forget a tombstone: proposals allowed again, nothing restored
    deleteExperience(home, id)
    expect(forgetTombstone(home, id)).toBe(true)
    expect(rec('s6')[0]!.created).toBe(true)
  })

  it('a skill is written as SKILL.md on promotion, found by discovery, and removed only while unchanged', () => {
    const skill: ExperienceProposal = { kind: 'skill', title: 'Release checklist for this repo', text: '1. pnpm test\n2. pnpm build\n3. tag', skillName: 'Release Checklist' }
    const id = rec('s1', [skill])[0]!.item.id
    rec('s2', [skill])
    const p = promoteExperience(home, id)
    expect(p.skillName).toBe('release-checklist')
    const file = path.join(proj, '.ode', 'skills', 'release-checklist', 'SKILL.md')
    expect(p.skillFile).toBe(file)
    expect(fs.readFileSync(file, 'utf8')).toContain(`agent-experience: ${id}`)
    expect(loadSkills([path.join(proj, '.ode', 'skills')]).map((s) => s.name)).toContain('release-checklist')
    // rollback removes our unchanged file
    rollbackExperience(home, id)
    expect(fs.existsSync(file)).toBe(false)
    // promote again, user edits the file by hand → delete keeps it
    promoteExperience(home, id)
    fs.appendFileSync(file, '\n4. my own step\n')
    const d = deleteExperience(home, id)
    expect(d.skillKept).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toContain('my own step')
  })

  it('a skill name that collides with a user skill is refused', () => {
    const skill: ExperienceProposal = { kind: 'skill', title: 'Deploy', text: '1. build\n2. ship', skillName: 'deploy' }
    const id = rec('s1', [skill])[0]!.item.id
    rec('s2', [skill])
    const dir = path.join(proj, '.ode', 'skills', 'deploy')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: deploy\ndescription: mine\n---\nmine')
    expect(() => promoteExperience(home, id)).toThrow(/already exists/)
    expect(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')).toContain('mine')
  })

  it('prompt block lists ids and run counts', () => {
    const id = ready()
    promoteExperience(home, id)
    const block = experiencePrompt(activeRulesFor(home, proj), { tool: true })
    expect(block).toContain(`[${id}] Unit tests need --run`)
    expect(block).toContain('(2 runs, this project)')
    expect(block).toContain(PROPOSE_EXPERIENCE_TOOL)
    expect(experiencePrompt([], { tool: false })).toBe('')
  })

  it('settings switch is stored in ~/.ode/settings.json', () => {
    saveExperienceEnabled(home, false)
    expect(loadSettings(proj, home).experience).toEqual({ enabled: false })
  })
})

describe('experience in a session', () => {
  const propose = { name: PROPOSE_EXPERIENCE_TOOL, input: { kind: 'rule', title: 'Unit tests need --run', text: rule.text, note: 'fixed a failing test' } }

  it('stages a proposal and records it only when the turn ends well', async () => {
    const model = new ScriptedMockModel({ turns: [[{ toolCalls: [propose] }, { text: 'Done.' }]] })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], mode: 'default', memory: true })
    expect(s.experience).toBe(true)
    expect(s.system.text).toContain('<experience>')
    const ev = await drain(s.send('fix the test'))
    expect(ev.some((e) => e.type === 'permission.request')).toBe(false)
    expect((ev.find((e) => e.type === 'tool.result') as any).output).toMatch(/^Staged: rule/)
    const recd = ev.find((e) => e.type === 'experience.recorded') as Extract<AgentEvent, { type: 'experience.recorded' }>
    expect(recd.items).toEqual([expect.objectContaining({ title: 'Unit tests need --run', runs: 1, ready: false, created: true, status: 'candidate' })])
    expect(ev.findIndex((e) => e.type === 'experience.recorded')).toBeLessThan(ev.findIndex((e) => e.type === 'done'))
    expect(loadExperience(home).items[0]!.evidence[0]).toMatchObject({ sessionId: s.id, note: 'fixed a failing test' })
  })

  it('a failed or stopped turn records nothing', async () => {
    const model = new ScriptedMockModel({ turns: [[{ toolCalls: [propose] }, { toolCalls: [propose] }, { text: 'late' }]] })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], mode: 'default', memory: true, maxSteps: 1 })
    const ev = await drain(s.send('x'))
    expect(ev.at(-1)).toMatchObject({ type: 'done', reason: 'max_steps' })
    expect(ev.some((e) => e.type === 'experience.recorded')).toBe(false)
    expect(loadExperience(home).items).toEqual([])
    const ac = new AbortController()
    const s2 = createSession({ model: new ScriptedMockModel({ turns: [[{ toolCalls: [propose] }, { text: 'never' }]] }), cwd: proj, home, skillDirs: [], mode: 'default', memory: true })
    const ev2: AgentEvent[] = []
    for await (const e of s2.send('y', { signal: ac.signal })) {
      ev2.push(e)
      if (e.type === 'tool.result') ac.abort()
    }
    expect(ev2.at(-1)).toMatchObject({ type: 'done', reason: 'aborted' })
    expect(loadExperience(home).items).toEqual([])
  })

  it('approved rules go into the prompt with attribution; off with memory or experience false; never in sub-agents', async () => {
    const id = rec('a')[0]!.item.id
    rec('b')
    promoteExperience(home, id)
    const s = createSession({ model: new ScriptedMockModel({ turns: [[{ text: 'ok' }], [{ text: 'ok' }]] }), cwd: proj, home, skillDirs: [], memory: true })
    expect(s.system.text).toContain(`[${id}]`)
    await drain(s.send('hi'))
    await drain(s.send('again'))
    const it1 = loadExperience(home).items[0]!
    expect(it1.uses).toMatchObject({ count: 1, sessions: [s.id] })
    for (const o of [{ memory: false }, { memory: true, experience: false }, { memory: true, agentPreamble: 'sub' }]) {
      const x = createSession({ model: new ScriptedMockModel({ turns: [] }), cwd: proj, home, skillDirs: [], ...o })
      expect(x.experience).toBe(false)
      expect(x.tools.get(PROPOSE_EXPERIENCE_TOOL)).toBeUndefined()
      expect(x.system.text).not.toContain(`[${id}]`)
    }
  })

  it('the tool tells the agent about tombstoned and matching lessons', async () => {
    const id = rec('a')[0]!.item.id
    deleteExperience(home, id)
    const model = new ScriptedMockModel({ turns: [[{ toolCalls: [propose] }, { text: 'ok' }]] })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true })
    const ev = await drain(s.send('x'))
    expect((ev.find((e) => e.type === 'tool.result') as any).output).toMatch(/deleted a similar lesson/)
    expect(ev.some((e) => e.type === 'experience.recorded')).toBe(false)
  })
})
