import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addMemory, exportMemories, importMemories, loadMemories, memoriesMarkdown, memoryFile, parseMemoryImport, MemoryImportError, MEMORY_MAX_COUNT } from '../src/memory'

// BL-166: import memories from Ode Agent exports, JSON lists and Markdown/plain notes; Markdown export round-trips
let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-import-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-import-proj-'))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
})
const now = new Date('2026-10-31T21:00:00Z')

describe('BL-166 parseMemoryImport', () => {
  it('reads Markdown bullets, numbered lists, plain lines, tags and pins; skips headings, fences, tables and comments', () => {
    const md = [
      '# My notes',
      '<!-- a comment',
      'still comment -->',
      '- I prefer pnpm over npm #tooling',
      '* Answer in Chinese 📌',
      '1. Use 2-space indents #style #ts',
      '- [x] Run tests before committing (pinned)',
      'Fix issue #12 in the middle stays text',
      '```',
      '- not a memory',
      '```',
      '| a | b |',
      '',
      '---',
    ].join('\n')
    const r = parseMemoryImport(md)
    expect(r.format).toBe('text')
    expect(r.entries.map((e) => [e.text, e.tags ?? [], !!e.pinned, e.at])).toEqual([
      ['I prefer pnpm over npm', ['tooling'], false, 4],
      ['Answer in Chinese', [], true, 5],
      ['Use 2-space indents', ['style', 'ts'], false, 6],
      ['Run tests before committing', [], true, 7],
      ['Fix issue #12 in the middle stays text', [], false, 8],
    ])
  })

  it('reads our export, a JSON list of strings/objects and reports bad entries', () => {
    const ours = parseMemoryImport(JSON.stringify({ exportedAt: 'x', memories: [{ id: 'mem_1', text: 'A', scope: 'user', source: 'user', createdAt: '2026-01-01T00:00:00Z', pinned: true, tags: ['x'] }], candidates: [{ id: 'c' }, { id: 'd' }] }))
    expect(ours.format).toBe('ode-agent')
    expect(ours.candidatesIgnored).toBe(2)
    expect(ours.entries[0]).toMatchObject({ text: 'A', scope: 'user', pinned: true, tags: ['x'], createdAt: '2026-01-01T00:00:00.000Z' })
    const list = parseMemoryImport('\uFEFF["one", {"memory": "two"}, 3, {"nope": 1}]')
    expect(list.format).toBe('json-list')
    expect(list.entries.map((e) => e.text)).toEqual(['one', 'two'])
    expect(list.bad.map((b) => [b.at, b.code])).toEqual([
      [3, 'bad-entry'],
      [4, 'bad-entry'],
    ])
  })

  it('refuses empty, broken and huge input with a clear error', () => {
    expect(() => parseMemoryImport('   ')).toThrow(MemoryImportError)
    expect(() => parseMemoryImport('{"memories": [')).toThrow(/can't be read/)
    expect(() => parseMemoryImport('{"other": 1}')).toThrow(/No "memories" list/)
    expect(() => parseMemoryImport('x'.repeat(1_000_001))).toThrow(/too big/)
  })
})

describe('BL-166 importMemories', () => {
  it('adds new memories once, skips duplicates (saved or twice in the file), secrets and too-long ones; dry run writes nothing', () => {
    addMemory(home, { text: 'I prefer pnpm over npm', now })
    const md = '- i prefer PNPM over npm\n- Answer in Chinese\n- Answer in Chinese\n- my password is hunter2!x\n- ' + 'x'.repeat(600) + '\n- Keep commits small #git'
    const dry = importMemories(home, md, { dryRun: true, now })
    expect(dry.dryRun).toBe(true)
    expect(dry.added.map((m) => m.text)).toEqual(['Answer in Chinese', 'Keep commits small'])
    expect(dry.duplicates.map((d) => d.at)).toEqual([1, 3])
    expect(dry.skipped.map((s) => s.code)).toEqual(['secret', 'too-long'])
    // the secret is never echoed back in full
    expect(dry.skipped[0]!.text).not.toContain('hunter2')
    expect(dry.total).toBe(3)
    expect(loadMemories(home)).toHaveLength(1)

    const real = importMemories(home, md, { now })
    expect(real.added).toHaveLength(2)
    const saved = loadMemories(home)
    expect(saved.map((m) => m.text)).toEqual(['I prefer pnpm over npm', 'Answer in Chinese', 'Keep commits small'])
    expect(saved[2]).toMatchObject({ source: 'user', scope: 'user', tags: ['git'], createdAt: now.toISOString() })
    expect(fs.statSync(memoryFile(home)).mode & 0o777).toBe(0o600)
    // importing again adds nothing
    const again = importMemories(home, md, { now })
    expect(again.added).toHaveLength(0)
    expect(again.duplicates).toHaveLength(4)
  })

  it('keeps scope/project/pin/tags from our export (round trip into a fresh home); suggestions stay out', () => {
    addMemory(home, { text: 'Everywhere fact', now, pinned: true, tags: ['me'] })
    addMemory(home, { text: 'Project fact', scope: 'project', cwd: proj, now })
    const exported = JSON.stringify(exportMemories(home, now))
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-import-b-'))
    try {
      const r = importMemories(other, exported, { now: new Date('2026-11-01T00:00:00Z') })
      expect(r.format).toBe('ode-agent')
      const got = loadMemories(other)
      expect(got.map((m) => [m.text, m.scope, m.project ?? null, !!m.pinned, m.tags ?? []])).toEqual([
        ['Everywhere fact', 'user', null, true, ['me']],
        ['Project fact', 'project', path.resolve(proj), false, []],
      ])
      // original date kept, import time as updatedAt; fresh ids
      expect(got[0]!.createdAt).toBe(now.toISOString())
      expect(got[0]!.updatedAt).toBe('2026-11-01T00:00:00.000Z')
    } finally {
      fs.rmSync(other, { recursive: true, force: true })
    }
  })

  it('scope override: everything as this project or everywhere; project memories without a folder need one', () => {
    const json = JSON.stringify([{ text: 'No folder', scope: 'project' }, 'Plain'])
    const noCwd = importMemories(home, json, { dryRun: true })
    expect(noCwd.skipped.map((s) => s.code)).toEqual(['no-folder'])
    const withCwd = importMemories(home, json, { cwd: proj, dryRun: true })
    expect(withCwd.added.map((m) => [m.scope, m.project ?? null])).toEqual([
      ['project', path.resolve(proj)],
      ['user', null],
    ])
    const allHere = importMemories(home, json, { scope: 'project', cwd: proj })
    expect(allHere.added.every((m) => m.scope === 'project' && m.project === path.resolve(proj))).toBe(true)
    const allUser = importMemories(home, json, { scope: 'user' })
    expect(allUser.added.every((m) => m.scope === 'user')).toBe(true)
    expect(() => importMemories(home, json, { scope: 'project' })).toThrow(/needs the project folder/)
  })

  it('stops at the memory cap and says so for the rest', () => {
    const lines = Array.from({ length: MEMORY_MAX_COUNT + 3 }, (_, i) => `- Fact number ${i + 1}`).join('\n')
    const r = importMemories(home, lines, { now })
    expect(r.added).toHaveLength(MEMORY_MAX_COUNT)
    expect(r.skipped.filter((s) => s.code === 'full')).toHaveLength(3)
    expect(r.total).toBe(MEMORY_MAX_COUNT)
  })

  it('Markdown export lists everywhere first, then projects, and imports back to the same memories', () => {
    addMemory(home, { text: 'Answer briefly', now, pinned: true, tags: ['style'] })
    addMemory(home, { text: 'Uses vitest', scope: 'project', cwd: proj, now })
    const md = memoriesMarkdown(loadMemories(home), { now })
    expect(md).toContain('## Everywhere\n\n- Answer briefly 📌 #style')
    expect(md).toContain(`## Project: ${path.resolve(proj)}\n\n- Uses vitest`)
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-import-c-'))
    try {
      importMemories(other, md, { now })
      expect(loadMemories(other).map((m) => [m.text, m.scope, m.project ?? null, !!m.pinned, m.tags ?? []])).toEqual([
        ['Answer briefly', 'user', null, true, ['style']],
        ['Uses vitest', 'project', path.resolve(proj), false, []],
      ])
    } finally {
      fs.rmSync(other, { recursive: true, force: true })
    }
  })
})
