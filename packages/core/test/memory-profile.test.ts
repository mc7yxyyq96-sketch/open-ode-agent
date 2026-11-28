// BL-352b: the user's profile document and the review of facts the agent saved on its own
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addMemory, buildSystemPrompt, learnedFacts, loadMemories, markMemoryReviewed, moveMemoryToProfile, PROFILE_MAX_CHARS, profileFile, profilePrompt, readProfile, restoreMemory, saveProfile, updateMemory } from '../src'

let home: string
beforeEach(() => void (home = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-profile-'))))
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

describe('BL-352b profile document', () => {
  it('saves, reads back, tidies, removes when empty', () => {
    expect(readProfile(home)).toEqual({ text: '' })
    const d = saveProfile(home, 'Name: Yu\r\nLives in: New York   \n\n\n\nLikes short answers')
    expect(d.text).toBe('Name: Yu\nLives in: New York\n\nLikes short answers\n')
    expect(d.updatedAt).toMatch(/^\d{4}-/)
    if (process.platform !== 'win32') expect(fs.statSync(profileFile(home)).mode & 0o777).toBe(0o600)
    expect(saveProfile(home, '   ')).toEqual({ text: '' })
    expect(fs.existsSync(profileFile(home))).toBe(false)
  })

  it('refuses secrets and over-long text', () => {
    expect(() => saveProfile(home, 'Name: Yu\nmy bank password is hunter2222')).toThrow(/secrets/)
    expect(() => saveProfile(home, 'x'.repeat(PROFILE_MAX_CHARS + 1))).toThrow(/at most/)
    expect(fs.existsSync(profileFile(home))).toBe(false)
  })

  it('goes into the system prompt as its own block before memories', () => {
    expect(profilePrompt('  ')).toBe('')
    const p = buildSystemPrompt({ cwd: home, home, mode: 'default', tools: [], skills: [], memory: { items: [{ id: 'mem_a', text: 'Use pnpm', scope: 'user', source: 'user', createdAt: '2026-11-08T00:00:00Z' }], tool: false, profile: 'Name: Yu' } } as any).text
    expect(p).toContain("<profile>\nThe user's own profile")
    expect(p).toContain('Name: Yu\n</profile>')
    expect(p.indexOf('<profile>')).toBeLessThan(p.indexOf('<memory>'))
    const none = buildSystemPrompt({ cwd: home, home, mode: 'default', tools: [], skills: [], memory: { items: [], tool: false } } as any).text
    expect(none).not.toContain('<profile>')
  })
})

describe('BL-352b review of learned facts', () => {
  it('lists agent-saved facts, pending until kept or edited', () => {
    const a = addMemory(home, { text: 'Uses pnpm workspaces', source: 'agent', sessionId: 's-a', now: new Date('2026-11-08T01:00:00Z') }).memory
    const b = addMemory(home, { text: 'Prefers small commits', source: 'agent', sessionId: 's-chat', now: new Date('2026-11-08T02:00:00Z') }).memory
    addMemory(home, { text: 'Typed by the user', source: 'user' })
    let list = learnedFacts(loadMemories(home))
    expect(list.map((f) => [f.memory.text, f.pending])).toEqual([
      ['Prefers small commits', true],
      ['Uses pnpm workspaces', true],
    ])
    expect(learnedFacts(loadMemories(home), { pendingOnly: true }).map((f) => f.memory.id)).toEqual([b.id, a.id])
    markMemoryReviewed(home, a.id, new Date('2026-11-08T03:00:00Z'))
    updateMemory(home, b.id, { text: 'Prefers small, focused commits' })
    list = learnedFacts(loadMemories(home))
    expect(list.every((f) => !f.pending)).toBe(true)
    expect(learnedFacts(loadMemories(home), { pendingOnly: true })).toEqual([])
    // pinning is not a review; a forgotten-and-restored fact keeps its review time
    const c = addMemory(home, { text: 'Runs tests with vitest', source: 'agent' }).memory
    updateMemory(home, c.id, { pinned: true })
    expect(loadMemories(home).find((m) => m.id === c.id)!.reviewedAt).toBeUndefined()
    const kept = loadMemories(home).find((m) => m.id === a.id)!
    expect(kept.reviewedAt).toBe('2026-11-08T03:00:00.000Z')
    expect(() => markMemoryReviewed(home, 'mem_nope')).toThrow(/No such memory/)
  })

  it('moves a fact into the profile (appended once) and forgets the memory', () => {
    saveProfile(home, 'Name: Yu')
    const m = addMemory(home, { text: 'Daughter Mia was born\non 2019-04-12', source: 'agent' }).memory
    const r = moveMemoryToProfile(home, m.id)
    expect(r.alreadyThere).toBe(false)
    expect(r.profile.text).toBe('Name: Yu\n- Daughter Mia was born on 2019-04-12\n')
    expect(loadMemories(home).some((x) => x.id === m.id)).toBe(false)
    // restored (Undo) and moved again: the profile already says it, so it is not added twice
    restoreMemory(home, r.forgotten)
    const again = moveMemoryToProfile(home, m.id)
    expect(again.alreadyThere).toBe(true)
    expect(readProfile(home).text.match(/Mia/g)).toHaveLength(1)
    // an empty profile starts with the line
    fs.rmSync(profileFile(home))
    const n = addMemory(home, { text: 'Lives in Brooklyn', source: 'agent' }).memory
    expect(moveMemoryToProfile(home, n.id).profile.text).toBe('- Lives in Brooklyn\n')
    expect(() => moveMemoryToProfile(home, 'mem_nope')).toThrow(/No such memory/)
  })
})
