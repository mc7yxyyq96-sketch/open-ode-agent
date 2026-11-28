import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILTIN_SKILLS, SKILL_NAME_RE, SkillLibraryError, builtinSkillsDir, createSkill, createSkillFromChat, defaultSkillDirs, draftSkillFromChat, editSkill, exportSkill, importSkill, listSkillLibrary, loadSkills, previewSkillImport, readSkill, removeSkill, scanImportableSkills, setBuiltinSkillEnabled, syncBuiltinSkills } from '../src'

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p))
function put(root: string, dir: string, fm: string, body = 'steps') {
  fs.mkdirSync(path.join(root, dir), { recursive: true })
  fs.writeFileSync(path.join(root, dir, 'SKILL.md'), `---\n${fm}\n---\n${body}\n`)
}

describe('built-in skills layer (BL-382a)', () => {
  it('writes the shipped skills, keeps them last in precedence, and a same-named user skill wins', () => {
    const home = tmp('lib-home-')
    const cwd = tmp('lib-cwd-')
    const dirs = defaultSkillDirs(cwd, home)
    expect(dirs.at(-1)).toBe(builtinSkillsDir(home))
    const names = loadSkills(dirs).map((s) => s.name)
    for (const b of BUILTIN_SKILLS) expect(names).toContain(b.name)
    put(path.join(home, '.ode', 'skills'), 'cr', 'name: code-review\ndescription: Mine')
    const mine = loadSkills(defaultSkillDirs(cwd, home)).find((s) => s.name === 'code-review')!
    expect(mine.description).toBe('Mine')
    const lib = listSkillLibrary({ cwd, home })
    const cr = lib.filter((s) => s.name === 'code-review')
    expect(cr.map((s) => [s.layer, s.shadowedBy ?? null])).toEqual([['user', null], ['builtin', 'user']])
  })

  it('every shipped skill is short enough to be cheap in the prompt and names are valid', () => {
    for (const b of BUILTIN_SKILLS) {
      expect(SKILL_NAME_RE.test(b.name)).toBe(true)
      expect(b.description.length).toBeLessThanOrEqual(130)
      expect(b.body.length).toBeLessThan(2500)
    }
  })

  it('switching one off removes its folder, switching on restores it, user files next to it are never touched', () => {
    const home = tmp('lib-home-')
    syncBuiltinSkills(home)
    const dir = builtinSkillsDir(home)
    fs.mkdirSync(path.join(dir, 'my-own'))
    fs.writeFileSync(path.join(dir, 'my-own', 'SKILL.md'), '---\nname: my-own\ndescription: x\n---\nx')
    setBuiltinSkillEnabled('brainstorm', false, home)
    expect(fs.existsSync(path.join(dir, 'brainstorm'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'my-own', 'SKILL.md'))).toBe(true)
    const lib = listSkillLibrary({ cwd: tmp('lib-cwd-'), home })
    expect(lib.find((s) => s.name === 'brainstorm')).toMatchObject({ enabled: false, layer: 'builtin', path: '' })
    setBuiltinSkillEnabled('brainstorm', true, home)
    expect(fs.existsSync(path.join(dir, 'brainstorm', 'SKILL.md'))).toBe(true)
    expect(() => setBuiltinSkillEnabled('nope', false, home)).toThrow(SkillLibraryError)
  })

  it('rewrites a stale built-in copy after an update and removes ones we no longer ship', () => {
    const home = tmp('lib-home-')
    syncBuiltinSkills(home)
    const f = path.join(builtinSkillsDir(home), 'code-review', 'SKILL.md')
    fs.writeFileSync(f, 'old')
    fs.mkdirSync(path.join(builtinSkillsDir(home), 'retired'))
    fs.writeFileSync(path.join(builtinSkillsDir(home), 'retired', '.hi-builtin'), '1')
    fs.writeFileSync(path.join(builtinSkillsDir(home), 'retired', 'SKILL.md'), '---\nname: retired\ndescription: x\n---\n')
    syncBuiltinSkills(home, { force: true })
    expect(fs.readFileSync(f, 'utf8')).toContain('Code review')
    expect(fs.existsSync(path.join(builtinSkillsDir(home), 'retired'))).toBe(false)
  })

  it('ODE_BUILTIN_SKILLS=0 leaves the layer out', () => {
    const home = tmp('lib-home-')
    const old = process.env.ODE_BUILTIN_SKILLS
    process.env.ODE_BUILTIN_SKILLS = '0'
    try {
      expect(defaultSkillDirs('/x', home)).toHaveLength(4)
      expect(fs.existsSync(builtinSkillsDir(home))).toBe(false)
    } finally {
      if (old === undefined) delete process.env.ODE_BUILTIN_SKILLS
      else process.env.ODE_BUILTIN_SKILLS = old
    }
  })
})

describe('create / remove (BL-382a)', () => {
  it('creates a user and a project skill, loads them, refuses overwrite, junk names and secrets', () => {
    const home = tmp('lib-home-')
    const cwd = tmp('lib-cwd-')
    const a = createSkill({ scope: 'user', name: 'weekly-report', description: 'Build the weekly   report.', body: '1. do it', cwd, home })
    const b = createSkill({ scope: 'project', name: 'deploy-notes', description: 'Deploy steps', body: 'x', cwd, home })
    expect(a.path).toBe(path.join(home, '.ode', 'skills', 'weekly-report', 'SKILL.md'))
    expect(b.path).toBe(path.join(cwd, '.ode', 'skills', 'deploy-notes', 'SKILL.md'))
    const lib = listSkillLibrary({ cwd, home }).filter((s) => ['weekly-report', 'deploy-notes'].includes(s.name))
    expect(lib.map((s) => [s.name, s.layer, s.description])).toEqual([
      ['deploy-notes', 'project', 'Deploy steps'],
      ['weekly-report', 'user', 'Build the weekly report.'],
    ])
    expect(() => createSkill({ scope: 'user', name: 'weekly-report', description: 'd', body: 'b', cwd, home })).toThrow(/already exists/)
    for (const name of ['../x', 'A b', '', 'x'.repeat(65), '.hidden']) expect(() => createSkill({ scope: 'user', name, description: 'd', body: 'b', cwd, home })).toThrow(SkillLibraryError)
    expect(() => createSkill({ scope: 'user', name: 'k', description: 'd', body: 'use sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789', cwd, home })).toThrow(/key or password/)
    expect(() => createSkill({ scope: 'user', name: 'k', description: '', body: 'b', cwd, home })).toThrow(/description/)
    expect(() => createSkill({ scope: 'user', name: 'k', description: 'd', body: 'x'.repeat(20_001), cwd, home })).toThrow(/20000/)
  })

  it('remove deletes only a real skill folder of the chosen scope', () => {
    const home = tmp('lib-home-')
    const cwd = tmp('lib-cwd-')
    createSkill({ scope: 'user', name: 'gone', description: 'd', body: 'b', cwd, home })
    fs.mkdirSync(path.join(home, '.ode', 'skills', 'notskill'))
    fs.writeFileSync(path.join(home, '.ode', 'skills', 'notskill', 'keep.txt'), 'x')
    removeSkill({ scope: 'user', name: 'gone', cwd, home })
    expect(fs.existsSync(path.join(home, '.ode', 'skills', 'gone'))).toBe(false)
    expect(() => removeSkill({ scope: 'user', name: 'notskill', cwd, home })).toThrow(/no SKILL.md/)
    expect(fs.existsSync(path.join(home, '.ode', 'skills', 'notskill', 'keep.txt'))).toBe(true)
    expect(() => removeSkill({ scope: 'project', name: 'gone', cwd, home })).toThrow(/No skill folder/)
    expect(() => removeSkill({ scope: 'user', name: '../..', cwd, home })).toThrow(SkillLibraryError)
    // a symlinked skill is unlinked, its target stays
    const target = tmp('lib-target-')
    put(target, 'linked', 'name: linked\ndescription: d')
    fs.symlinkSync(path.join(target, 'linked'), path.join(home, '.ode', 'skills', 'linked'))
    removeSkill({ scope: 'user', name: 'linked', cwd, home })
    expect(fs.existsSync(path.join(target, 'linked', 'SKILL.md'))).toBe(true)
  })
})

describe('import / export (BL-382a)', () => {
  it('previews size, scripts and clashes before copying; import copies files, skips .git and symlinks', () => {
    const home = tmp('lib-home-')
    const cwd = tmp('lib-cwd-')
    const src = tmp('lib-src-')
    put(src, 'My Skill', 'name: My Skill\ndescription: Does a thing', 'body')
    const d = path.join(src, 'My Skill')
    fs.writeFileSync(path.join(d, 'template.md'), 'T')
    fs.mkdirSync(path.join(d, 'scripts'))
    fs.writeFileSync(path.join(d, 'scripts', 'run.sh'), 'echo hi')
    fs.mkdirSync(path.join(d, '.git'))
    fs.writeFileSync(path.join(d, '.git', 'HEAD'), 'x')
    fs.symlinkSync('/etc/passwd', path.join(d, 'passwd'))
    const pv = previewSkillImport(d, { cwd, home })
    expect(pv).toMatchObject({ name: 'my-skill', description: 'Does a thing', files: 3, scripts: ['scripts/run.sh'], exists: [] })
    expect(pv.warnings[0]).toMatch(/saved as "my-skill"/)
    const r = importSkill({ src: d, scope: 'user', cwd, home })
    expect(r.name).toBe('my-skill')
    const dest = path.join(home, '.ode', 'skills', 'my-skill')
    expect(fs.readdirSync(dest).sort()).toEqual(['.imported-from', 'SKILL.md', 'scripts', 'template.md'])
    expect(fs.readFileSync(path.join(dest, 'SKILL.md'), 'utf8')).toContain('name: my-skill')
    expect(fs.statSync(path.join(dest, 'scripts', 'run.sh')).mode & 0o111).toBe(0) // not executable: it was not before
    expect(loadSkills(defaultSkillDirs(cwd, home)).some((s) => s.name === 'my-skill')).toBe(true)
    expect(() => importSkill({ src: d, scope: 'user', cwd, home })).toThrow(/already exists/)
    expect(previewSkillImport(d, { cwd, home }).exists).toEqual(['user'])
    importSkill({ src: path.join(d, 'SKILL.md'), scope: 'project', cwd, home, name: 'proj-copy' })
    expect(fs.existsSync(path.join(cwd, '.ode', 'skills', 'proj-copy', 'SKILL.md'))).toBe(true)
    importSkill({ src: d, scope: 'user', cwd, home, force: true })
  })

  it('refuses non-skills, relative paths, huge folders and warns about secrets', () => {
    const home = tmp('lib-home-')
    const cwd = tmp('lib-cwd-')
    const src = tmp('lib-src-')
    expect(() => previewSkillImport('rel/path', { cwd, home })).toThrow(/absolute/)
    expect(() => previewSkillImport(path.join(src, 'missing'), { cwd, home })).toThrow(/Nothing at/)
    expect(() => previewSkillImport(src, { cwd, home })).toThrow(/not a skill/)
    put(src, 'big', 'name: big\ndescription: d')
    fs.writeFileSync(path.join(src, 'big', 'blob.bin'), Buffer.alloc(5 * 1024 * 1024 + 1))
    expect(() => previewSkillImport(path.join(src, 'big'), { cwd, home })).toThrow(/limit is 5 MB/)
    put(src, 'leaky', 'name: leaky\ndescription: d', 'token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789')
    expect(previewSkillImport(path.join(src, 'leaky'), { cwd, home }).warnings.join(' ')).toMatch(/key or password/)
    put(src, 'many', 'name: many\ndescription: d')
    for (let i = 0; i < 201; i++) fs.writeFileSync(path.join(src, 'many', `f${i}.txt`), 'x')
    expect(() => previewSkillImport(path.join(src, 'many'), { cwd, home })).toThrow(/more than 200 files/)
  })

  it('exports one active skill as a folder (without our bookkeeping files) and refuses to overwrite', () => {
    const home = tmp('lib-home-')
    const cwd = tmp('lib-cwd-')
    const dest = tmp('lib-dest-')
    const out = exportSkill({ name: 'code-review', dest, cwd, home })
    expect(fs.readdirSync(out.dir)).toEqual(['SKILL.md'])
    expect(() => exportSkill({ name: 'code-review', dest, cwd, home })).toThrow(/already exists/)
    expect(exportSkill({ name: 'code-review', dest, cwd, home, force: true }).files).toBe(1)
    expect(() => exportSkill({ name: 'nope', dest, cwd, home })).toThrow(/No active skill/)
    expect(() => exportSkill({ name: 'code-review', dest: 'rel', cwd, home })).toThrow(/absolute/)
    // round trip: what we exported imports cleanly into a clean home
    const home2 = tmp('lib-home-')
    expect(importSkill({ src: out.dir, scope: 'user', cwd, home: home2 }).name).toBe('code-review')
  })

  it('finds skills of other agents that are not here yet', () => {
    const home = tmp('lib-home-')
    const cwd = tmp('lib-cwd-')
    put(path.join(home, '.codex', 'skills'), 'pdf-tools', 'name: pdf-tools\ndescription: PDFs')
    put(path.join(home, '.codex', 'skills'), 'code-review', 'name: code-review\ndescription: dup of a built-in')
    put(path.join(home, '.claude', 'skills'), 'claude-one', 'name: claude-one\ndescription: read in place')
    expect(scanImportableSkills({ cwd, home }).map((s) => [s.name, s.from])).toEqual([['pdf-tools', 'Codex']])
  })
})


describe('built-in starters (BL-382b / BL-MODE-7b / BL-387)', () => {
  it('ships the coding starters', () => {
    const names = BUILTIN_SKILLS.map((b) => b.name)
    for (const n of ['code-review', 'ui-critique', 'write-agents-md', 'git-commit', 'write-tests', 'refactor-safely', 'fix-ci', 'brainstorm', 'checklist', 'git-conflict', 'pr-checklist', 'regex-cookbook']) expect(names).toContain(n)
  })
})

describe('edit / version / from-chat (BL-386)', () => {
  it('creates with v1 + updatedAt, edits bump version, rename moves the folder', () => {
    const home = tmp('lib386-home-')
    const cwd = tmp('lib386-cwd-')
    const a = createSkill({ scope: 'user', name: 'weekly-report', description: 'Weekly status', body: '1. collect', cwd, home })
    expect(a.version).toBe(1)
    expect(a.updatedAt).toMatch(/^\d{4}-/)
    const listed = listSkillLibrary({ cwd, home }).find((s) => s.name === 'weekly-report')!
    expect(listed.editable).toBe(true)
    expect(listed.version).toBe(1)
    expect(listed.updatedAt).toBeTruthy()
    const detail = readSkill({ scope: 'user', name: 'weekly-report', cwd, home })
    expect(detail.body).toContain('collect')
    const e = editSkill({ scope: 'user', name: 'weekly-report', description: 'Better weekly status', body: '1. collect\n2. write', cwd, home })
    expect(e.version).toBe(2)
    expect(readSkill({ scope: 'user', name: 'weekly-report', cwd, home }).description).toBe('Better weekly status')
    const ren = editSkill({ scope: 'user', name: 'weekly-report', newName: 'status-weekly', cwd, home })
    expect(ren.name).toBe('status-weekly')
    expect(ren.version).toBe(3)
    expect(fs.existsSync(path.join(home, '.ode', 'skills', 'weekly-report'))).toBe(false)
    expect(fs.existsSync(path.join(home, '.ode', 'skills', 'status-weekly', 'SKILL.md'))).toBe(true)
    expect(() => editSkill({ scope: 'user', name: 'nope', description: 'x', cwd, home })).toThrow(SkillLibraryError)
  })

  it('drafts and saves a skill from chat text', () => {
    const home = tmp('lib386b-home-')
    const cwd = tmp('lib386b-cwd-')
    const draft = draftSkillFromChat('# Deploy checklist\n\n1. Run tests\n2. Ship')
    expect(draft.name).toBe('deploy-checklist')
    expect(draft.description).toMatch(/Deploy checklist/)
    expect(draft.body).toContain('Run tests')
    expect(() => draftSkillFromChat('   ')).toThrow(/Nothing to save/)
    const saved = createSkillFromChat({ scope: 'project', text: '# Deploy checklist\n\n1. Run tests', cwd, home })
    expect(saved.name).toBe('deploy-checklist')
    expect(saved.version).toBe(1)
    expect(fs.existsSync(path.join(cwd, '.ode', 'skills', 'deploy-checklist', 'SKILL.md'))).toBe(true)
    expect(() => createSkillFromChat({ scope: 'project', text: '# Deploy checklist\n\nx', cwd, home })).toThrow(/already exists/)
    const again = createSkillFromChat({ scope: 'project', text: '# Deploy checklist\n\nforced', cwd, home, force: true })
    expect(again.version).toBe(1)
    expect(readSkill({ scope: 'project', name: 'deploy-checklist', cwd, home }).body).toContain('forced')
  })
})


describe('BL-395 from-chat names for non-ASCII headings', () => {
  it('a Chinese heading takes ASCII words from the text instead of the shared name "skill"', () => {
    const d = draftSkillFromChat('## 每周账单整理\n\n1. 打开 `bills/` 文件夹，列出本周新增的 PDF。\n2. 写进 `bills/本周.md` 的表格，再发 summary。')
    expect(d.name).toBe('bills-summary')
    expect(SKILL_NAME_RE.test(d.name)).toBe(true)
    expect(d.description).toBe('每周账单整理')
  })
  it('falls back to "from-chat" when the text has no ASCII words at all', () => {
    expect(draftSkillFromChat('## 整理房间\n\n1. 先收衣服\n2. 再扫地').name).toBe('from-chat')
  })
  it('ASCII headings keep the old naming', () => {
    expect(draftSkillFromChat('# Deploy checklist\n\n1. Run tests').name).toBe('deploy-checklist')
  })
})
