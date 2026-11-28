import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSaveSkillTool, cleanSkillOffList, skillsWithoutOff, createSkill, loadSkills } from '../src'

const homes: string[] = []
afterEach(() => {
  for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true })
})
const tmp = () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'save-skill-'))
  homes.push(h)
  return h
}

describe('BL-358 SaveSkill + per-bot off filter', () => {
  it('skillsWithoutOff drops named skills and leaves the rest', () => {
    const all = [{ name: 'a' }, { name: 'b' }, { name: 'c' }]
    expect(skillsWithoutOff(all, undefined).map((s) => s.name)).toEqual(['a', 'b', 'c'])
    expect(skillsWithoutOff(all, []).map((s) => s.name)).toEqual(['a', 'b', 'c'])
    expect(skillsWithoutOff(all, ['b']).map((s) => s.name)).toEqual(['a', 'c'])
  })

  it('cleanSkillOffList validates and sorts', () => {
    expect(cleanSkillOffList(['z', 'a', 'a'])).toEqual(['a', 'z'])
    expect(cleanSkillOffList(['plugin:x'])).toEqual(['plugin:x'])
    expect(() => cleanSkillOffList('nope')).toThrow(/list/)
    expect(() => cleanSkillOffList([1])).toThrow(/name/)
  })

  it('SaveSkill writes a user skill by default and mine:true writes into the folder', async () => {
    const home = tmp()
    const cwd = path.join(home, 'proj')
    fs.mkdirSync(cwd)
    const saved: string[] = []
    const tool = createSaveSkillTool({ cwd, home, onSaved: (i) => void saved.push(`${i.scope}:${i.name}`) })
    const r = await tool.execute!({ name: 'weekly-report', description: 'Write the weekly report', body: '1. Gather numbers\n2. Draft\n3. Send' }, {} as any)
    expect(r.isError).toBeFalsy()
    expect(r.output).toMatch(/Skill "weekly-report" saved/)
    expect(fs.existsSync(path.join(home, '.ode', 'skills', 'weekly-report', 'SKILL.md'))).toBe(true)
    expect(saved).toEqual(['user:weekly-report'])
    const mine = await tool.execute!({ name: 'local-check', description: 'Check this repo', body: 'Run the tests.', mine: true }, {} as any)
    expect(mine.isError).toBeFalsy()
    expect(fs.existsSync(path.join(cwd, '.ode', 'skills', 'local-check', 'SKILL.md'))).toBe(true)
    expect(saved).toContain('project:local-check')
  })

  it('SaveSkill refuses a bad name and a duplicate', async () => {
    const home = tmp()
    const cwd = path.join(home, 'p')
    fs.mkdirSync(cwd)
    const tool = createSaveSkillTool({ cwd, home })
    expect((await tool.execute!({ name: 'BAD Name', description: 'x', body: 'y' }, {} as any)).isError).toBe(true)
    createSkill({ scope: 'user', name: 'dup', description: 'already there', body: 'body', cwd, home })
    const r = await tool.execute!({ name: 'dup', description: 'again', body: 'body' }, {} as any)
    expect(r.isError).toBe(true)
    expect(r.output).toMatch(/already exists/)
  })

  it('createSession-style filter: off list hides a skill from loadSkills result', () => {
    const home = tmp()
    const cwd = path.join(home, 'p')
    fs.mkdirSync(cwd)
    createSkill({ scope: 'user', name: 'keep-me', description: 'keep', body: 'body', cwd, home })
    createSkill({ scope: 'user', name: 'hide-me', description: 'hide', body: 'body', cwd, home })
    const all = loadSkills([path.join(home, '.ode', 'skills')])
    expect(skillsWithoutOff(all, ['hide-me']).map((s) => s.name).sort()).toEqual(['keep-me'])
  })
})
