import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILTIN_SKILLS, createSkill, setBuiltinSkillEnabled, viewSkill } from '../src'

let home: string
let cwd: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'skl-view-home-'))
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'skl-view-cwd-'))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(cwd, { recursive: true, force: true })
})

describe('BL-388 viewSkill', () => {
  it('reads a built-in body even when switched off', () => {
    const name = BUILTIN_SKILLS[0]!.name
    setBuiltinSkillEnabled(name, false, home)
    const v = viewSkill({ name, cwd, home })
    expect(v).toMatchObject({ name, layer: 'builtin', enabled: false, editable: false })
    expect(v.body.length).toBeGreaterThan(20)
    expect(v.description).toBeTruthy()
  })

  it('reads a user skill created in the library', () => {
    createSkill({ scope: 'user', name: 'phone-tip', description: 'A tip from the phone', body: '# Steps\n\n1. Do it.\n', cwd, home })
    const v = viewSkill({ name: 'phone-tip', cwd, home })
    expect(v).toMatchObject({ name: 'phone-tip', layer: 'user', editable: true, scope: 'user' })
    expect(v.body).toContain('Do it')
  })
})
