import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendMcpHealth, readMcpHealth } from '../src/mcp/health-history'
import { customInstructionsFile, saveCustomInstructions } from '../src/memory/index'
import { createSkill, editSkill, readSkill } from '../src/skills/library'
import { writeTextAtomic } from '../src/settings-text'

const realWrite = fs.writeFileSync.bind(fs)

/** a full disk: the first half of the text lands, then ENOSPC */
function diskFullOnce() {
  let failed = false
  return vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: any, data: any, opt?: any) => {
    if (failed || typeof file !== 'string' || typeof data !== 'string') return realWrite(file, data, opt)
    failed = true
    realWrite(file, data.slice(0, Math.floor(data.length / 2)), opt)
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  }) as typeof fs.writeFileSync)
}

const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'user-files-atomic-'))

afterEach(() => vi.restoreAllMocks())

describe('a save that fails half-way leaves the user file as it was', () => {
  it('custom instructions (~/.ode/AGENTS.md)', () => {
    const h = tmpHome()
    const before = '# 我的习惯\n\n- 回答用中文\n- 先跑测试再提交\n'.repeat(20)
    saveCustomInstructions(h, before)
    const file = customInstructionsFile(h)
    diskFullOnce()
    expect(() => saveCustomInstructions(h, before + '- 新的一条\n')).toThrow(/ENOSPC/)
    vi.restoreAllMocks()
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
    expect(fs.readdirSync(path.dirname(file))).toEqual(['AGENTS.md'])
    saveCustomInstructions(h, before + '- 新的一条\n')
    expect(fs.readFileSync(file, 'utf8')).toBe(before + '- 新的一条\n')
  })

  it('a skill the user edits', () => {
    const h = tmpHome()
    const cwd = tmpHome()
    const body = 'Step 1: read the changelog.\nStep 2: bump nothing.\n'.repeat(10)
    const made = createSkill({ scope: 'user', name: 'release-notes', description: 'Write release notes', body, cwd, home: h })
    const before = fs.readFileSync(made.path, 'utf8')
    diskFullOnce()
    expect(() => editSkill({ scope: 'user', name: 'release-notes', body: body + 'Step 3: ship.\n', cwd, home: h })).toThrow(/ENOSPC/)
    vi.restoreAllMocks()
    expect(fs.readFileSync(made.path, 'utf8')).toBe(before)
    expect(fs.readdirSync(made.dir)).toEqual(['SKILL.md'])
    expect(readSkill({ scope: 'user', name: 'release-notes', cwd, home: h }).body.trim()).toBe(body.trim())
  })
})

describe('MCP health history', () => {
  it('a check recorded while the disk is full keeps the earlier history', () => {
    const h = tmpHome()
    for (let i = 0; i < 6; i++) appendMcpHealth(h, 'github', { ok: i % 2 === 0, ms: 100 + i, at: new Date(1_700_000_000_000 + i * 1000) })
    const before = readMcpHealth(h, 'github')
    diskFullOnce()
    expect(() => appendMcpHealth(h, 'github', { ok: true, ms: 1 })).toThrow(/ENOSPC/)
    vi.restoreAllMocks()
    expect(readMcpHealth(h, 'github')).toEqual(before)
  })
})

describe('writeTextAtomic', () => {
  it('keeps a locked-down file at 600 and uses the given mode for a new file', () => {
    if (process.platform === 'win32') return
    const d = tmpHome()
    const old = path.join(d, 'old.json')
    realWrite(old, '{}\n', { mode: 0o600 })
    fs.chmodSync(old, 0o600)
    writeTextAtomic(old, '{"a":1}\n', { mode: 0o644 })
    expect(fs.statSync(old).mode & 0o777).toBe(0o600)
    const fresh = path.join(d, 'sub', 'new.json')
    writeTextAtomic(fresh, '{}\n', { mode: 0o600 })
    expect(fs.statSync(fresh).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(d).sort()).toEqual(['old.json', 'sub'])
  })

  it('writes through a symlink and leaves the link a link', () => {
    if (process.platform === 'win32') return
    const d = tmpHome()
    const real = path.join(d, 'dotfiles', 'AGENTS.md')
    fs.mkdirSync(path.dirname(real))
    realWrite(real, 'old\n')
    const link = path.join(d, 'AGENTS.md')
    fs.symlinkSync(real, link)
    writeTextAtomic(link, 'new\n')
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(real, 'utf8')).toBe('new\n')
  })
})
