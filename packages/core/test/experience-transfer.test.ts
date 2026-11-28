import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  activeRulesFor,
  approveImportedExperience,
  deleteExperience,
  EXPERIENCE_EXPORT_FORMAT,
  experienceExportCounts,
  experienceFile,
  experienceFor,
  experienceReady,
  ExperienceImportError,
  exportExperience,
  importExperience,
  loadExperience,
  parseExperienceImport,
  promoteExperience,
  recordSuccessfulRun,
  rollbackExperience,
} from '../src'

// BL-180: share lessons — export (private bits stay home) and import (as candidates, never straight into the prompt)

let home: string
let other: string
let proj: string
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
beforeEach(() => {
  home = tmp('exp-x-home-')
  other = tmp('exp-x-other-')
  proj = tmp('exp-x-proj-')
})
const rule = { kind: 'rule' as const, title: 'Typecheck first', text: 'Run pnpm typecheck before pnpm test; type errors fail tests late.', scope: 'project' as const }
const everywhere = { kind: 'rule' as const, title: 'Short commits', text: 'Write commit subjects under 72 characters in the imperative mood.', scope: 'user' as const }
function vouch(h: string, p: object, n = 2, cwd = proj) {
  for (let k = 0; k < n; k++) recordSuccessfulRun(h, { sessionId: `s${k}-${Math.random()}`, cwd, proposals: [p as any] })
}

describe('exportExperience', () => {
  it('exports active lessons only by default, without evidence, sessions or uses', () => {
    vouch(home, rule)
    vouch(home, everywhere, 3)
    vouch(home, { kind: 'rule', title: 'Only once', text: 'A candidate lesson that only one run vouched for so far.', scope: 'project' }, 1)
    const d = loadExperience(home)
    for (const i of d.items.filter((i) => i.title !== 'Only once')) promoteExperience(home, i.id)
    const x = exportExperience(home, { now: new Date('2026-10-31T12:00:00Z') })
    expect(x.format).toBe(EXPERIENCE_EXPORT_FORMAT)
    expect(x.version).toBe(1)
    expect(x.exportedAt).toBe('2026-10-31T12:00:00.000Z')
    expect(x.lessons.map((l) => l.title).sort()).toEqual(['Short commits', 'Typecheck first'])
    const json = JSON.stringify(x)
    expect(json).not.toMatch(/sessionId|evidence|"uses"|history|"id"/)
    const tc = x.lessons.find((l) => l.title === 'Typecheck first')!
    expect(tc).toMatchObject({ scope: 'project', project: proj, status: 'active', runs: 2 })
    expect(x.lessons.find((l) => l.title === 'Short commits')!.runs).toBe(3)
    expect(exportExperience(home, { statuses: ['active', 'candidate', 'retired'] }).lessons).toHaveLength(3)
    expect(experienceExportCounts(home)).toEqual({ active: 2, candidate: 1, retired: 0 })
    // --here: only what applies in that folder
    const elsewhere = tmp('exp-x-elsewhere-')
    expect(exportExperience(home, { cwd: elsewhere }).lessons.map((l) => l.title)).toEqual(['Short commits'])
    expect(experienceExportCounts(home, elsewhere)).toEqual({ active: 1, candidate: 0, retired: 0 })
  })
})

describe('importExperience', () => {
  function exported() {
    vouch(home, rule)
    vouch(home, everywhere)
    for (const i of loadExperience(home).items) promoteExperience(home, i.id)
    return JSON.stringify(exportExperience(home))
  }

  it('brings lessons in as candidates, ready when they held there; nothing reaches the prompt until approved', () => {
    const file = exported()
    const r = importExperience(other, file, { cwd: proj })
    expect(r.format).toBe('ode-agent')
    expect(r.found).toBe(2)
    expect(r.added).toHaveLength(2)
    expect(r.ready).toBe(2)
    expect(r.skipped).toEqual([])
    const d = loadExperience(other)
    expect(d.items.every((i) => i.status === 'candidate' && i.imported?.runs === 2 && i.imported.status === 'active' && i.evidence.length === 0)).toBe(true)
    expect(d.items.every((i) => experienceReady(i))).toBe(true)
    expect(d.items[0]!.history).toEqual([expect.objectContaining({ action: 'imported', by: 'user' })])
    expect(activeRulesFor(other, proj)).toEqual([])
    expect((fs.statSync(experienceFile(other)).mode & 0o777).toString(8)).toBe('600')
    // the normal approve works (no --force) and undo puts it back to a candidate
    const tc = d.items.find((i) => i.title === 'Typecheck first')!
    expect(tc.project).toBe(proj)
    expect(promoteExperience(other, tc.id).status).toBe('active')
    expect(activeRulesFor(other, proj).map((i) => i.title)).toContain('Typecheck first')
    expect(rollbackExperience(other, tc.id).item.status).toBe('candidate')
    // importing again: all already here
    const again = importExperience(other, file, { cwd: proj })
    expect(again.added).toEqual([])
    expect(again.skipped.map((s) => s.code)).toEqual(['have', 'have'])
  })

  it('dry run saves nothing', () => {
    const file = exported()
    const r = importExperience(other, file, { cwd: proj, dryRun: true })
    expect(r.dryRun).toBe(true)
    expect(r.added).toHaveLength(2)
    expect(fs.existsSync(experienceFile(other))).toBe(false)
  })

  it('a lesson that only had one run arrives as a candidate that is not ready', () => {
    const r = importExperience(other, JSON.stringify([{ title: 'One run', text: 'Something that held in only one run so far, still unproven.', scope: 'user', runs: 1 }]), { cwd: proj })
    expect(r.format).toBe('json-list')
    expect(r.ready).toBe(0)
    const i = loadExperience(other).items[0]!
    expect(experienceReady(i)).toBe(false)
    expect(() => promoteExperience(other, i.id)).toThrow()
    expect(approveImportedExperience(other, r.added)).toEqual({ approved: [], failed: [] })
  })

  it('approveImportedExperience approves the ready ones, and a skill gets its file', () => {
    const skill = { kind: 'skill', title: 'Release notes', text: 'Collect merged PR titles since the last tag and group them by area.', skillName: 'release-notes', scope: 'user', runs: 4, status: 'active' }
    const r = importExperience(other, JSON.stringify({ lessons: [skill, { title: 'New', text: 'A brand new lesson without any runs behind it yet at all.', scope: 'user' }] }), { cwd: proj })
    const a = approveImportedExperience(other, r.added)
    expect(a.approved.map((i) => i.title)).toEqual(['Release notes'])
    expect(a.failed).toEqual([])
    expect(fs.existsSync(path.join(other, '.ode', 'skills', 'release-notes', 'SKILL.md'))).toBe(true)
    expect(loadExperience(other).items.find((i) => i.title === 'New')!.status).toBe('candidate')
  })

  it('places project lessons: their folder if it exists, --into, else skipped', () => {
    const gone = path.join(os.tmpdir(), 'exp-x-not-here-' + Date.now())
    const lessons = [{ ...rule, project: gone, runs: 2 }]
    const r = importExperience(other, JSON.stringify({ lessons }), { cwd: proj })
    expect(r.added).toEqual([])
    expect(r.skipped[0]).toMatchObject({ code: 'no-folder', title: 'Typecheck first', at: 1 })
    const into = importExperience(other, JSON.stringify({ lessons }), { cwd: proj, into: proj })
    expect(into.added[0]!.project).toBe(proj)
    expect(experienceFor(other, proj).map((i) => i.title)).toEqual(['Typecheck first'])
    // a plain list without folders goes to cwd; without cwd it is skipped
    const plain = JSON.stringify([{ title: 'Use pnpm', text: 'This repo uses pnpm workspaces; never run npm install here.' }])
    expect(importExperience(other, plain, {}).skipped[0]!.code).toBe('no-folder')
    expect(importExperience(other, plain, { cwd: proj }).added[0]!.project).toBe(proj)
  })

  it('skips deleted lessons, secrets, bad entries; reads an experience.json store', () => {
    vouch(home, everywhere)
    const it0 = loadExperience(home).items[0]!
    const store = fs.readFileSync(experienceFile(home), 'utf8')
    deleteExperience(home, it0.id)
    const back = importExperience(home, store, { cwd: proj })
    expect(back.format).toBe('store')
    expect(back.skipped[0]).toMatchObject({ code: 'deleted', id: it0.id })
    // the store's evidence counts as runs there
    const fresh = importExperience(other, store, { cwd: proj })
    expect(fresh.added[0]!.imported).toMatchObject({ runs: 2, status: 'candidate' })
    const bad = importExperience(
      other,
      JSON.stringify([
        { title: 'Key', text: 'Use the key sk-abcdefghijklmnopqrstuvwxyz0123456789 for the API calls here.', scope: 'user' },
        { title: 'x', kind: 'tool', text: 'what' },
        42,
        { title: '', text: '', scope: 'user' },
      ]),
      { cwd: proj },
    )
    expect(bad.skipped.map((s) => s.code)).toEqual(['secret', 'bad-entry', 'bad-entry', 'empty'])
    expect(bad.added).toEqual([])
  })

  it('throws for files that are not lesson exports', () => {
    const code = (s: string) => {
      try {
        parseExperienceImport(s)
      } catch (e) {
        return e instanceof ExperienceImportError ? e.code : 'other'
      }
      return 'ok'
    }
    expect(code('')).toBe('empty-input')
    expect(code('{nope')).toBe('bad-json')
    expect(code('{"hello":1}')).toBe('nothing-found')
    expect(code('[]')).toBe('nothing-found')
    expect(code('x'.repeat(2_000_001))).toBe('too-big')
    expect(code('\uFEFF[{"title":"a","text":"b"}]')).toBe('ok')
  })
})
