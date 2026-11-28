import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addMemory, exportMemories, importMemories, loadMemories, memoriesMarkdown, parseMemoryImport, planProfileImport, profileFile, profileMarkdownSection, readProfile, saveProfile, splitProfileMarkdown, PROFILE_MAX_CHARS } from '../src/memory'

// BL-352e: memory export / import carry the profile document (~/.ode/profile.md)
let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-prof-xfer-'))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))
const PROFILE = '# About me\n\n- My name is Yuze; I live in New York\n- Answer in Chinese; code comments in English'
const now = new Date('2026-11-09T04:00:00Z')

describe('BL-352e planProfileImport', () => {
  it('sets an empty profile, merges missing lines, keeps yours, and says when nothing is new', () => {
    expect(planProfileImport('', PROFILE)).toMatchObject({ result: { action: 'set', lines: 3 }, text: PROFILE })
    const m = planProfileImport('- Works at a bank\n- answer in chinese; code comments in english', PROFILE)
    expect(m.result).toMatchObject({ action: 'merged', lines: 2 })
    expect(m.text).toBe('- Works at a bank\n- answer in chinese; code comments in english\n\n# About me\n\n- My name is Yuze; I live in New York')
    // same words with another bullet / spacing count as the same line
    expect(planProfileImport('* My name is Yuze;  I live in New York\n# About me\n1. Answer in Chinese; code comments in English', PROFILE).result.action).toBe('same')
    expect(planProfileImport(PROFILE, PROFILE).result.action).toBe('same')
  })
  it('replace swaps it, skip leaves it, and a result that fails the check is refused (never saved)', () => {
    expect(planProfileImport('- old', PROFILE, 'replace')).toMatchObject({ result: { action: 'replaced', lines: 3 }, text: PROFILE })
    expect(planProfileImport('- old', PROFILE, 'skip')).toEqual({ result: { action: 'skipped', lines: 0, chars: 5, max: PROFILE_MAX_CHARS } })
    const long = planProfileImport('x'.repeat(3990), '- one more line here')
    expect(long.result).toMatchObject({ action: 'refused', code: 'too-long' })
    expect(long.text).toBeUndefined()
    const secret = planProfileImport('', '- my key sk-live-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c')
    expect(secret.result).toMatchObject({ action: 'refused', code: 'secret' })
    expect(JSON.stringify(secret.result)).not.toContain('4f9a8b7c6d5e')
  })
})

describe('BL-352e export / import round trip', () => {
  it('JSON export carries the profile; importing it on a fresh computer brings memories and profile back', () => {
    addMemory(home, { text: 'I use pnpm', scope: 'user', source: 'user' })
    expect(exportMemories(home, now)).not.toHaveProperty('profile')
    saveProfile(home, PROFILE)
    const exp = exportMemories(home, now)
    expect(exp.profile).toBe(PROFILE)
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-prof-xfer-b-'))
    try {
      const text = JSON.stringify(exp)
      const dry = importMemories(fresh, text, { dryRun: true })
      expect(dry.profile).toMatchObject({ action: 'set', lines: 3 })
      expect(fs.existsSync(profileFile(fresh))).toBe(false)
      const r = importMemories(fresh, text)
      expect(r.format).toBe('ode-agent')
      expect(r.added).toHaveLength(1)
      expect(readProfile(fresh).text.trim()).toBe(PROFILE)
      expect((fs.statSync(profileFile(fresh)).mode & 0o777).toString(8)).toBe('600')
      // again: nothing new anywhere
      const again = importMemories(fresh, text)
      expect(again.added).toHaveLength(0)
      expect(again.profile?.action).toBe('same')
      // skip leaves a different profile alone
      saveProfile(fresh, '- something else')
      expect(importMemories(fresh, text, { profile: 'skip' }).profile?.action).toBe('skipped')
      expect(readProfile(fresh).text.trim()).toBe('- something else')
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true })
    }
  })

  it('Markdown export puts the profile first in its own block; its bullets never become memories', () => {
    addMemory(home, { text: 'I use pnpm', scope: 'user', source: 'user' })
    const md = memoriesMarkdown(loadMemories(home), { now, profile: PROFILE })
    expect(md).toContain('1 memories + your profile')
    expect(md.indexOf('## Your profile')).toBeLessThan(md.indexOf('## Everywhere'))
    expect(md).toContain(profileMarkdownSection(PROFILE))
    const p = parseMemoryImport(md)
    expect(p.profile).toBe(PROFILE)
    expect(p.entries.map((e) => e.text)).toEqual(['I use pnpm'])
    // line numbers of the memories stay those of the file
    expect(p.entries[0]!.at).toBe(md.split('\n').indexOf('- I use pnpm') + 1)
    expect(memoriesMarkdown([], { now })).not.toContain('Your profile')
  })

  it('a file with only a profile imports; a refused profile never stops the memories', () => {
    const only = importMemories(home, JSON.stringify({ exportedAt: now.toISOString(), memories: [], profile: PROFILE }))
    expect(only.found).toBe(0)
    expect(only.profile?.action).toBe('set')
    expect(splitProfileMarkdown('# x\n- a\n').profile).toBeUndefined()
    const bad = importMemories(home, JSON.stringify({ memories: [{ id: 'mem_x', text: 'Likes tea', scope: 'user' }], profile: 'x'.repeat(PROFILE_MAX_CHARS) }), { profile: 'merge' })
    expect(bad.added).toHaveLength(1)
    expect(bad.profile).toMatchObject({ action: 'refused', code: 'too-long' })
    expect(readProfile(home).text.trim()).toBe(PROFILE)
    expect(() => importMemories(home, JSON.stringify({ memories: ['a'] }), { profile: 'wipe' as any })).toThrow(/merge/)
  })
})
