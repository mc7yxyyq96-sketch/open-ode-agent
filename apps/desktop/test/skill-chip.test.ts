import { describe, expect, it } from 'vitest'
import { applySkillPick, skillChipOf, skillMenuItems } from '../src/renderer/src/lib/skill-chip'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('BL-382b skill chip', () => {
  it('hides when there are no skills', () => {
    expect(skillChipOf(undefined)).toBeUndefined()
    expect(skillChipOf([])).toBeUndefined()
  })
  it('labels one vs many and lists menu items', () => {
    expect(skillChipOf([{ name: 'a', description: 'A' }])).toMatchObject({ count: 1, label: 'Skill' })
    expect(skillChipOf([{ name: 'a', description: 'A' }, { name: 'b', description: 'B' }])).toMatchObject({ count: 2, label: 'Skills' })
    expect(skillMenuItems([{ name: 'meeting-notes', description: 'Minutes' }])).toEqual([{ id: 'meeting-notes', label: 'meeting-notes', description: 'Minutes' }])
  })
  it('empty draft inserts /name; filled draft sends Use-the-skill prompt', () => {
    expect(applySkillPick('', 'git-commit')).toEqual({ kind: 'draft', text: '/git-commit ' })
    expect(applySkillPick('/other ', 'git-commit')).toEqual({ kind: 'draft', text: '/git-commit ' })
    expect(applySkillPick('fix the login bug', 'debug-methodically')).toEqual({
      kind: 'send',
      text: 'Use the debug-methodically skill: fix the login bug',
    })
  })
  it('composer wires skills into the + menu from slash skill commands', () => {
    const src = readFileSync(resolve(import.meta.dirname, '../src/renderer/src/ui/Composer.tsx'), 'utf8')
    // ui-simple: no skill chip on the bar; the + menu lists a few skills and 「Use a skill…」 opens the rest
    expect(src).not.toMatch(/data-testid="composer-skill"/)
    expect(src).toMatch(/slice\(0, PLUS_SKILLS\)/)
    expect(src).toMatch(/applySkillPick/)
    expect(src).toMatch(/c\.kind === 'skill'/)
    expect(src).toMatch(/skillMenuItems/)
  })
})
