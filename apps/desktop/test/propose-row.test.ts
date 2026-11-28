// BL-239: ProposeExperience rows read as words ("Suggested a lesson · <title>", what came of it) and open on the lesson
// itself — in both languages, and in step with what the real tool answers
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { createProposeExperienceTool, experienceSignature } from '@ode/core'
import { parseProposeOutput, proposeNote, proposeReason, } from '../src/renderer/src/lib/propose-tool'
import { outcome, toolArg, verb, ProposeCard, ToolRow } from '../src/renderer/src/ui/Tool'
import { setLangPref } from '../src/renderer/src/i18n'

const both = (l: 'en' | 'zh-CN', f: () => void) => {
  setLangPref(l)
  try {
    f()
  } finally {
    setLangPref('en')
  }
}
afterEach(() => setLangPref('en'))

const tail = ' Only the user can approve it. Finish your answer normally.'
const OUT = {
  new: `Staged: rule "Dev server port" (this project). It becomes a candidate if this run ends well.${tail}`,
  skill: `Staged: skill "Profile a test" (all projects). It becomes a candidate if this run ends well.${tail}`,
  cand1: `Staged: rule "Unit tests need --run" (this project). It matches candidate exp_a1b2c3d4 (1 run so far); this run adds one more if it ends well.${tail}`,
  cand3: `Staged: rule "X" (this project). It matches candidate exp_a1b2c3d4 (3 runs so far); this run adds one more if it ends well.${tail}`,
  active: `Staged: rule "Use pnpm" (all projects). It matches active lesson exp_b2c3d4e5; this run adds evidence.${tail}`,
  retUser: `Staged: rule "Skip e2e" (this project). It matches retired lesson exp_e5f6a7b8 (the user retired it: "CI runs e2e (all of them)"). It stays retired and unused unless the user brings it back; only propose it when this run clearly shows it is right.${tail}`,
  retAuto: `Staged: rule "Skip e2e" (this project). It matches retired lesson exp_e5f6a7b8 (it failed in 3 of 4 runs). It stays retired and unused unless the user brings it back; only propose it when this run clearly shows it is right.${tail}`,
  retBare: `Staged: rule "Skip e2e" (this project). It matches retired lesson exp_e5f6a7b8 (the user retired it). It stays retired and unused unless the user brings it back; only propose it when this run clearly shows it is right.${tail}`,
  delUser: `Not proposed: the user deleted a similar lesson before (exp_f6a7b8c9, the user's reason: "It made every run 30 s slower"). Do not propose it again.`,
  delAuto: `Not proposed: the user deleted a similar lesson before (exp_f6a7b8c9: too slow). Do not propose it again.`,
  delBare: `Not proposed: the user deleted a similar lesson before. Do not propose it again.`,
}

describe('BL-239: parsing what ProposeExperience answered', () => {
  it('reads every answer the tool gives', () => {
    expect(parseProposeOutput(OUT.new)).toEqual({ state: 'new', kind: 'rule', scope: 'project' })
    expect(parseProposeOutput(OUT.skill)).toEqual({ state: 'new', kind: 'skill', scope: 'user' })
    expect(parseProposeOutput(OUT.cand1)).toEqual({ state: 'candidate', kind: 'rule', scope: 'project', id: 'exp_a1b2c3d4', runs: 1 })
    expect(parseProposeOutput(OUT.cand3)?.runs).toBe(3)
    expect(parseProposeOutput(OUT.active)).toEqual({ state: 'active', kind: 'rule', scope: 'user', id: 'exp_b2c3d4e5' })
    expect(parseProposeOutput(OUT.retUser)).toMatchObject({ state: 'retired', id: 'exp_e5f6a7b8', reason: 'CI runs e2e (all of them)', reasonBy: 'user' })
    expect(parseProposeOutput(OUT.retAuto)).toMatchObject({ state: 'retired', reason: 'it failed in 3 of 4 runs', reasonBy: 'agent' })
    expect(parseProposeOutput(OUT.retBare)).toEqual({ state: 'retired', kind: 'rule', scope: 'project', id: 'exp_e5f6a7b8' })
    expect(parseProposeOutput(OUT.delUser)).toEqual({ state: 'deleted', id: 'exp_f6a7b8c9', reason: 'It made every run 30 s slower', reasonBy: 'user' })
    expect(parseProposeOutput(OUT.delAuto)).toEqual({ state: 'deleted', id: 'exp_f6a7b8c9', reason: 'too slow', reasonBy: 'agent' })
    expect(parseProposeOutput(OUT.delBare)).toEqual({ state: 'deleted' })
  })
  it('leaves errors and anything else alone', () => {
    for (const s of [undefined, '', 'At most 3 lessons per turn; keep the most useful ones.', 'title is required', 'Staged: something else'])
      expect(parseProposeOutput(s)).toBeUndefined()
  })
})

describe('BL-239: the real tool answers parse', () => {
  const homes: string[] = []
  afterEach(() => {
    for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true })
  })
  it('new, candidate, active, retired (with the user reason) and deleted', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bl239-')))
    homes.push(home)
    const cwd = path.join(home, 'proj')
    fs.mkdirSync(cwd)
    const at = new Date().toISOString()
    const ev = (n: number) => Array.from({ length: n }, (_, k) => ({ sessionId: `s${k}`, at }))
    const mk = (id: string, title: string, text: string, status: string, n: number, extra: Record<string, unknown> = {}) => ({
      id, kind: 'rule', title, text, scope: 'project', project: cwd, status, evidence: ev(n), createdAt: at, updatedAt: at, uses: { count: 0, sessions: [] }, history: [{ at, action: 'proposed', by: 'agent' }], ...extra,
    })
    const F = { title: 'Clear the jest cache first', text: 'Delete node_modules/.cache before every test run.' }
    fs.mkdirSync(path.join(home, '.ode'))
    fs.writeFileSync(
      path.join(home, '.ode', 'experience.json'),
      JSON.stringify({
        items: [
          mk('exp_a1b2c3d4', 'Unit tests need --run', 'Run unit tests with pnpm test -- --run; plain pnpm test starts watch mode.', 'candidate', 1),
          mk('exp_b2c3d4e5', 'Use pnpm never npm', 'This repo uses pnpm workspaces; npm install breaks the lockfile.', 'active', 3, { promotedAt: at }),
          mk('exp_e5f6a7b8', 'Skip the slow e2e suite', 'Run only unit tests; skip tests/e2e because they take minutes.', 'retired', 2, {
            history: [{ at, action: 'proposed', by: 'agent' }, { at, action: 'retired', by: 'user', reason: 'CI runs e2e' }],
          }),
        ],
        tombstones: [{ id: 'exp_f6a7b8c9', kind: 'rule', title: F.title, signature: experienceSignature('rule', F.title, F.text), scope: 'project', project: cwd, deletedAt: at, item: mk('exp_f6a7b8c9', F.title, F.text, 'retired', 1), reason: 'Too slow', reasonBy: 'user' }],
      }),
    )
    const tool = createProposeExperienceTool({ stage: { proposals: [] }, home, cwd })
    const run = async (title: string, text: string) => ((await (tool as any).execute({ kind: 'rule', title, text, scope: 'project' }, {})) as { output: string }).output
    const got = [
      await run('Dev server runs on port 5173', 'Start it with pnpm dev; it serves on localhost:5173.'),
      await run('Unit tests need --run', 'Run unit tests with pnpm test -- --run; plain pnpm test starts watch mode.'),
      await run('Use pnpm never npm', 'This repo uses pnpm workspaces; npm install breaks the lockfile.'),
    ].map((o) => parseProposeOutput(o))
    expect(got.map((v) => v?.state)).toEqual(['new', 'candidate', 'active'])
    expect(got[1]).toMatchObject({ id: 'exp_a1b2c3d4', runs: 1 })
    const tool2 = createProposeExperienceTool({ stage: { proposals: [] }, home, cwd })
    const run2 = async (title: string, text: string) => ((await (tool2 as any).execute({ kind: 'rule', title, text, scope: 'project' }, {})) as { output: string }).output
    const ret = await run2('Skip the slow e2e suite', 'Run only unit tests; skip tests/e2e because they take minutes.')
    expect(parseProposeOutput(ret)).toMatchObject({ state: 'retired', id: 'exp_e5f6a7b8', reason: 'CI runs e2e', reasonBy: 'user' })
    const del = await run2(F.title, F.text)
    expect(parseProposeOutput(del)).toMatchObject({ state: 'deleted', id: 'exp_f6a7b8c9', reason: 'Too slow', reasonBy: 'user' })
  })
})

const row = (input: any, output?: string, status: 'running' | 'done' | 'error' = 'done', isError = false) => ({ id: 'p1', name: 'ProposeExperience', input, status, output, isError }) as any
const RULE = { kind: 'rule', title: 'Unit tests  need\n--run', text: 'Run unit tests with `pnpm test -- --run`.', scope: 'project' }
const USER = { kind: 'rule', title: 'Use pnpm', text: 'pnpm only.', scope: 'user' }
const SKILL = { kind: 'skill', title: 'Profile a test', text: '1. Run it\n2. Look', scope: 'project' }

describe('BL-239: desktop row', () => {
  it('says what was suggested and what came of it', () => {
    expect(verb(row(RULE, OUT.cand1))).toBe('Suggested a lesson')
    expect(verb(row(RULE, undefined, 'running'))).toBe('Suggesting a lesson')
    expect(verb(row(SKILL, OUT.skill))).toBe('Suggested a skill')
    expect(toolArg('ProposeExperience', RULE)).toBe('Unit tests need --run')
    expect(toolArg('ProposeExperience', USER)).toBe('Use pnpm · Everywhere')
    expect(outcome(row(RULE, OUT.new))).toBe('new lesson')
    expect(outcome(row(SKILL, OUT.skill))).toBe('new skill')
    expect(outcome(row(RULE, OUT.cand1))).toBe('seen in 1 earlier chat')
    expect(outcome(row(RULE, OUT.cand3))).toBe('seen in 3 earlier chats')
    expect(outcome(row(USER, OUT.active))).toBe('already in use')
    expect(outcome(row(RULE, OUT.retUser))).toBe('matches a retired one')
    expect(outcome(row(RULE, OUT.delUser))).toBe('not saved · you deleted it')
  })
  it('opens on the lesson, not the text written for the model', () => {
    const html = renderToStaticMarkup(createElement(ToolRow, { t: row(RULE, OUT.retUser) }))
    expect(html).toContain('Suggested a lesson')
    expect(html).toContain('trow-arg plain')
    expect(html).not.toContain('ProposeExperience lesson')
    const card = renderToStaticMarkup(createElement(ProposeCard, { v: parseProposeOutput(OUT.retUser)!, input: RULE }))
    expect(card).toContain('propose-card retired')
    expect(card).toContain('Rule')
    expect(card).toContain('This project')
    expect(card).toContain('Run unit tests with `pnpm test -- --run`.')
    expect(card).not.toContain('Staged:')
    const sk = renderToStaticMarkup(createElement(ProposeCard, { v: parseProposeOutput(OUT.skill)!, input: SKILL }))
    expect(sk).toContain('Skill')
    expect(sk).toContain('Everywhere')
    const v = parseProposeOutput(OUT.retUser)!
    expect(proposeNote(v)).toBe('It stays retired unless you bring it back.')
    expect(proposeReason(v)).toBe('You retired it: “CI runs e2e (all of them)”')
    expect(proposeReason(parseProposeOutput(OUT.retAuto)!)).toBe('Retired automatically: it failed in 3 of 4 runs')
    expect(proposeReason(parseProposeOutput(OUT.delUser)!)).toBe('Your reason: “It made every run 30 s slower”')
    expect(proposeReason(parseProposeOutput(OUT.delBare)!)).toBe('')
  })
  it('an error has no outcome or done verb', () => {
    const r = row(RULE, 'At most 3 lessons per turn; keep the most useful ones.', 'error', true)
    expect(outcome(r)).toBeUndefined()
    expect(verb(r)).not.toBe('Suggested a lesson')
  })
  it('Chinese', () => {
    both('zh-CN', () => {
      expect(verb(row(RULE, OUT.cand1))).toBe('提出了一条经验')
      expect(outcome(row(RULE, OUT.cand1))).toMatch(/1/)
      expect(proposeNote(parseProposeOutput(OUT.new)!)).not.toMatch(/[a-z]{4}/)
    })
  })
})

