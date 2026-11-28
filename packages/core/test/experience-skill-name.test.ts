// BL-240: a skill titled in Chinese (or any script kebab-case drops) gets a usable name instead of failing.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createProposeExperienceTool,
  experienceSkillName,
  loadSkills,
  promoteExperience,
  recordSuccessfulRun,
  validateProposal,
  type ExperienceProposal,
  type ExperienceStage,
} from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skillname-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skillname-proj-'))
})

describe('experienceSkillName', () => {
  it('keeps kebab-case names from Latin titles and skill_name exactly as before', () => {
    expect(experienceSkillName('Release checklist for this repo')).toBe('release-checklist-for-this-repo')
    expect(experienceSkillName('Anything', 'Release Checklist')).toBe('release-checklist')
    expect(experienceSkillName('Café déploiement')).toBe('cafe-deploiement')
    expect(experienceSkillName('x'.repeat(80))).toBe('x'.repeat(48))
  })

  it('an all-Chinese title gets skill-<8 hex>, the same for the same title and different for another', () => {
    const a = experienceSkillName('发布前检查')
    expect(a).toMatch(/^skill-[0-9a-f]{8}$/)
    expect(experienceSkillName('发布前检查')).toBe(a)
    expect(experienceSkillName('  发布前检查 ')).toBe(a)
    expect(experienceSkillName('数据库迁移')).not.toBe(a)
    expect(experienceSkillName('Проверка релиза')).toMatch(/^skill-[0-9a-f]{8}$/)
  })

  it('a mixed title keeps its Latin words plus a tag, so two Chinese skills about pnpm never share a name', () => {
    const a = experienceSkillName('用 pnpm 跑测试')
    const b = experienceSkillName('用 pnpm 发布')
    expect(a).toMatch(/^pnpm-[0-9a-f]{6}$/)
    expect(b).toMatch(/^pnpm-[0-9a-f]{6}$/)
    expect(a).not.toBe(b)
  })

  it('a skill_name with no Latin letters falls back to the title', () => {
    expect(experienceSkillName('Release check', '发布检查')).toBe('release-check')
    expect(experienceSkillName('发布前检查', '发布检查')).toBe(experienceSkillName('发布前检查'))
    expect(experienceSkillName('发布前检查', '--')).toBe(experienceSkillName('发布前检查'))
  })

  it('validateProposal no longer refuses an all-Chinese skill', () => {
    const p = validateProposal({ kind: 'skill', title: '发布前检查', text: '1. 运行测试\n2. 打标签' })
    expect(p.skillName).toMatch(/^skill-[0-9a-f]{8}$/)
    // a rule never gets a skill name
    expect(validateProposal({ kind: 'rule', title: '发布前检查', text: '先跑测试' }).skillName).toBeUndefined()
  })
})

describe('an all-Chinese skill end to end', () => {
  const skill: ExperienceProposal = { kind: 'skill', title: '发布前检查', text: '1. 运行 `pnpm test -- --run`\n2. 运行 `pnpm typecheck`\n3. 更新 CHANGELOG.md 后再打标签' }

  it('the tool stages it, two chats make it ready, and approving writes a SKILL.md that discovery finds', async () => {
    const stage: ExperienceStage = { proposals: [] }
    const tool = createProposeExperienceTool({ stage, home, cwd: proj })
    const r = await tool.execute({ kind: 'skill', title: skill.title, text: skill.text }, {} as any)
    expect(r.isError).toBeFalsy()
    expect(r.output).toMatch(/^Staged: skill "发布前检查" \(this project\)\. It becomes a candidate/)
    expect(stage.proposals[0]!.skillName).toMatch(/^skill-[0-9a-f]{8}$/)
    const name = stage.proposals[0]!.skillName!
    const id = recordSuccessfulRun(home, { sessionId: 's1', cwd: proj, proposals: stage.proposals })[0]!.item.id
    const again = recordSuccessfulRun(home, { sessionId: 's2', cwd: proj, proposals: [skill] })
    expect(again[0]).toMatchObject({ created: false })
    expect(again[0]!.item.id).toBe(id)
    const p = promoteExperience(home, id)
    expect(p.skillName).toBe(name)
    const file = path.join(proj, '.ode', 'skills', name, 'SKILL.md')
    expect(p.skillFile).toBe(file)
    const found = loadSkills([path.join(proj, '.ode', 'skills')])
    expect(found.map((s) => s.name)).toContain(name)
    expect(found.find((s) => s.name === name)!.description).toContain('发布前检查')
  })

  it('two different Chinese skills stay two lessons', () => {
    const other: ExperienceProposal = { kind: 'skill', title: '数据库迁移', text: '1. 备份\n2. 运行迁移\n3. 检查表结构' }
    const out = recordSuccessfulRun(home, { sessionId: 's1', cwd: proj, proposals: [skill, other] })
    expect(out.map((o) => o.created)).toEqual([true, true])
    expect(new Set(out.map((o) => o.item.skillName)).size).toBe(2)
  })
})
