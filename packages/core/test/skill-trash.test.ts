// BL-395j: removed / replaced skills go to ~/.ode/skills-trash and can be restored
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createSkill,
  createSkillFromChat,
  importSkill,
  listTrashedSkills,
  purgeTrashedSkill,
  pruneSkillTrash,
  restoreTrashedSkill,
  skillTrashDir,
  trashSkill,
} from '../src'

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
const mine = (home: string, n: string) => path.join(home, '.ode', 'skills', n, 'SKILL.md')

describe('BL-395j skills trash', () => {
  it('trash → list → restore puts the same files back; a name clash is refused', () => {
    const home = tmp('st-home-')
    const cwd = tmp('st-cwd-')
    createSkill({ scope: 'user', name: 'weekly-report', description: 'Friday report', body: 'Read commits', cwd, home })
    fs.writeFileSync(path.join(home, '.ode/skills/weekly-report/notes.md'), 'extra file')
    const t = trashSkill({ scope: 'user', name: 'weekly-report', cwd, home, now: new Date('2026-11-09T07:00:00Z') })!
    expect(t).toMatchObject({ id: 'weekly-report-20261109-070000', name: 'weekly-report', scope: 'user', reason: 'removed', files: 2, description: 'Friday report' })
    expect(fs.existsSync(mine(home, 'weekly-report'))).toBe(false)
    expect(listTrashedSkills({ home, cwd }).map((x) => x.id)).toEqual([t.id])
    // a second removal of the same name in the same second gets its own folder
    createSkill({ scope: 'user', name: 'weekly-report', description: 'v2', body: 'two', cwd, home })
    const t2 = trashSkill({ scope: 'user', name: 'weekly-report', cwd, home, now: new Date('2026-11-09T07:00:00Z') })!
    expect(t2.id).toBe('weekly-report-20261109-070000-2')
    createSkill({ scope: 'user', name: 'weekly-report', description: 'v3', body: 'three', cwd, home })
    expect(() => restoreTrashedSkill({ id: t.id, home })).toThrow(/skill named "weekly-report" there now/)
    trashSkill({ scope: 'user', name: 'weekly-report', cwd, home })
    const r = restoreTrashedSkill({ id: t.id, home })
    expect(r).toMatchObject({ name: 'weekly-report', scope: 'user' })
    expect(fs.readFileSync(mine(home, 'weekly-report'), 'utf8')).toMatch(/Read commits/)
    expect(fs.readFileSync(path.join(home, '.ode/skills/weekly-report/notes.md'), 'utf8')).toBe('extra file')
    expect(listTrashedSkills({ home }).some((x) => x.id === t.id)).toBe(false)
    expect(() => restoreTrashedSkill({ id: t.id, home })).toThrow(/no longer in the trash/)
    expect(() => restoreTrashedSkill({ id: '../etc', home })).toThrow(/Not a trash entry/)
    purgeTrashedSkill({ id: t2.id, home })
    expect(fs.existsSync(path.join(skillTrashDir(home), t2.id))).toBe(false)
  })

  it('project skills go back into their project and are listed only there', () => {
    const home = tmp('st-home-')
    const a = tmp('st-a-')
    const b = tmp('st-b-')
    createSkill({ scope: 'project', name: 'team-deploy', description: 'Ship', body: 'go', cwd: a, home })
    const t = trashSkill({ scope: 'project', name: 'team-deploy', cwd: a, home })!
    expect(t).toMatchObject({ scope: 'project', project: a })
    expect(listTrashedSkills({ home, cwd: a }).map((x) => x.name)).toEqual(['team-deploy'])
    expect(listTrashedSkills({ home, cwd: b })).toEqual([])
    restoreTrashedSkill({ id: t.id, home })
    expect(fs.existsSync(path.join(a, '.ode/skills/team-deploy/SKILL.md'))).toBe(true)
    // project folder gone → refused, entry kept
    createSkill({ scope: 'project', name: 'team-deploy', description: 'Ship', body: 'go', cwd: b, home })
    const t2 = trashSkill({ scope: 'project', name: 'team-deploy', cwd: b, home })!
    fs.rmSync(b, { recursive: true, force: true })
    expect(() => restoreTrashedSkill({ id: t2.id, home })).toThrow(/project folder this skill came from is gone/)
    expect(listTrashedSkills({ home }).some((x) => x.id === t2.id)).toBe(true)
  })

  it('a symlinked skill is only unlinked; no SKILL.md / unknown → refused, nothing moved', () => {
    const home = tmp('st-home-')
    const cwd = tmp('st-cwd-')
    const target = tmp('st-target-')
    fs.writeFileSync(path.join(target, 'SKILL.md'), '---\nname: linked\ndescription: x\n---\nx')
    fs.mkdirSync(path.join(home, '.ode/skills'), { recursive: true })
    fs.symlinkSync(target, path.join(home, '.ode/skills/linked'))
    expect(trashSkill({ scope: 'user', name: 'linked', cwd, home })).toBeUndefined()
    expect(fs.existsSync(path.join(target, 'SKILL.md'))).toBe(true)
    expect(listTrashedSkills({ home })).toEqual([])
    fs.mkdirSync(path.join(home, '.ode/skills/not-a-skill'))
    expect(() => trashSkill({ scope: 'user', name: 'not-a-skill', cwd, home })).toThrow(/no SKILL.md/)
    expect(() => trashSkill({ scope: 'user', name: 'missing', cwd, home })).toThrow(/No skill folder/)
    expect(() => trashSkill({ scope: 'user', name: '../x', cwd, home })).toThrow(/lowercase/)
  })

  it('import --force and Save as skill over an existing one keep the old one as "replaced"', () => {
    const home = tmp('st-home-')
    const cwd = tmp('st-cwd-')
    createSkill({ scope: 'user', name: 'weekly-report', description: 'Mine', body: 'my text', cwd, home })
    const src = tmp('st-src-')
    fs.mkdirSync(path.join(src, 'weekly-report'))
    fs.writeFileSync(path.join(src, 'weekly-report', 'SKILL.md'), '---\nname: weekly-report\ndescription: Theirs\n---\ntheir text\n')
    importSkill({ src: path.join(src, 'weekly-report'), scope: 'user', cwd, home, force: true })
    let tr = listTrashedSkills({ home })
    expect(tr).toHaveLength(1)
    expect(tr[0]).toMatchObject({ name: 'weekly-report', reason: 'replaced', description: 'Mine' })
    createSkillFromChat({ scope: 'user', text: '# weekly report\nnew steps', cwd, home, name: 'weekly-report', force: true })
    tr = listTrashedSkills({ home })
    expect(tr.map((x) => x.description).sort()).toEqual(['Mine', 'Theirs'])
  })

  it('prune keeps the newest 50 for 30 days; legacy CLI copies are listed as your skills', () => {
    const home = tmp('st-home-')
    const cwd = tmp('st-cwd-')
    const root = skillTrashDir(home)
    // BL-395i copy without an index entry
    fs.mkdirSync(path.join(root, 'old-one-20261101-120000'), { recursive: true })
    fs.writeFileSync(path.join(root, 'old-one-20261101-120000', 'SKILL.md'), '---\nname: old-one\ndescription: legacy\n---\nx')
    expect(listTrashedSkills({ home, cwd })).toEqual([expect.objectContaining({ name: 'old-one', scope: 'user', removedAt: '2026-11-01T12:00:00.000Z', reason: 'removed' })])
    const base = new Date('2026-11-09T00:00:00Z').getTime()
    for (let i = 0; i < 52; i++) {
      createSkill({ scope: 'user', name: `s${i}`, description: 'x', body: 'x', cwd, home })
      trashSkill({ scope: 'user', name: `s${i}`, cwd, home, now: new Date(base + i * 1000) })
    }
    const names = listTrashedSkills({ home }).map((x) => x.name)
    expect(names).toHaveLength(50)
    expect(names[0]).toBe('s51')
    expect(names).not.toContain('old-one')
    expect(names).not.toContain('s0')
    expect(pruneSkillTrash({ home, now: new Date(base + 31 * 86_400_000) })).toBe(50)
    expect(listTrashedSkills({ home })).toEqual([])
    expect(fs.readdirSync(root)).toEqual(['index.json'])
  })
})
