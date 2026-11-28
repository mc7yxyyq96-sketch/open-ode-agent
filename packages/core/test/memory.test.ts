import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  addMemory,
  buildSystemPrompt,
  clearMemories,
  createSession,
  deleteMemory,
  loadMemories,
  loadSettings,
  memoriesFor,
  memoryFile,
  memorySecretReason,
  MEMORY_MAX_CHARS,
  readCustomInstructions,
  REMEMBER_TOOL,
  refreshSecretEnv,
  saveCustomInstructions,
  saveMemoryEnabled,
  ScriptedMockModel,
  updateMemory,
  validateMemoryText,
  type AgentEvent,
} from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-proj-'))
})

async function drain(it: AsyncIterable<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of it) out.push(e)
  return out
}

describe('memory secret filter', () => {
  const secrets = [
    'My OpenAI key is sk-proj-abcdefghijklmnopqrstuvwx1234',
    'the db password is hunter22',
    'Password: correct-horse',
    'GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'use token: a8F3kd92Lq0',
    'Deploy with key Zk82LmQp93XvA71bNc04TyUe55Rw',
    'card 4111 1111 1111 1111 for test payments',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nabc',
    'my seed phrase: apple banana cherry',
  ]
  for (const s of secrets) it(`refuses: ${s.slice(0, 40)}`, () => expect(memorySecretReason(s)).toBeTruthy())

  const fine = [
    'Use pnpm, not npm, in this repo',
    'Answer in Chinese (简体中文)',
    'The API key is stored in the MY_API_KEY environment variable',
    'The password is kept in 1Password; never ask for it',
    'Main branch head was 5ee8abf0c2d14e3b9a7f6e5d4c3b2a1908f7e6d5 at release',
    'Prefer packages/core/src/instructions/systemPrompt2024.ts style',
    'Tokens: keep commit messages short',
  ]
  for (const s of fine) it(`allows: ${s.slice(0, 40)}`, () => expect(memorySecretReason(s)).toBeUndefined())

  it('refuses the exact value of a secret env var', () => {
    const prev = process.env.MEMTEST_API_KEY
    process.env.MEMTEST_API_KEY = 'plainlowercasevaluethatisnotapattern'
    try {
      refreshSecretEnv()
      expect(memorySecretReason('remember plainlowercasevaluethatisnotapattern please')).toBeTruthy()
    } finally {
      if (prev === undefined) delete process.env.MEMTEST_API_KEY
      else process.env.MEMTEST_API_KEY = prev
    }
  })

  it('validates length and emptiness', () => {
    expect(() => validateMemoryText('   ')).toThrow(/needs some text/)
    expect(() => validateMemoryText('x'.repeat(MEMORY_MAX_CHARS + 1))).toThrow(/at most/)
    expect(validateMemoryText('  Use   tabs  ')).toBe('Use tabs')
  })
})

describe('memory store', () => {
  it('adds, dedupes, scopes, updates and deletes', () => {
    const a = addMemory(home, { text: 'Use pnpm', source: 'agent', sessionId: 's1' })
    expect(a.duplicate).toBe(false)
    expect(a.memory).toMatchObject({ scope: 'user', source: 'agent', sessionId: 's1' })
    expect(addMemory(home, { text: 'use PNPM' }).duplicate).toBe(true)
    const p = addMemory(home, { text: 'Run tests with vitest', scope: 'project', cwd: proj })
    expect(p.memory.project).toBe(path.resolve(proj))
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-other-'))
    expect(memoriesFor(home, proj).map((m) => m.text)).toEqual(['Use pnpm', 'Run tests with vitest'])
    expect(memoriesFor(home, path.join(proj, 'sub')).length).toBe(2)
    expect(memoriesFor(home, other).map((m) => m.text)).toEqual(['Use pnpm'])
    expect(() => addMemory(home, { text: 'x', scope: 'project' })).toThrow(/project folder/)
    expect(() => addMemory(home, { text: 'password is hunter22' })).toThrow(/never store secrets/)

    const u = updateMemory(home, a.memory.id, { text: 'Use pnpm 9' })
    expect(u.text).toBe('Use pnpm 9')
    expect(u.updatedAt).toBeTruthy()
    const moved = updateMemory(home, p.memory.id, { scope: 'user' })
    expect(moved.project).toBeUndefined()
    expect(() => updateMemory(home, 'nope', { text: 'x' })).toThrow(/No such memory/)
    expect(() => updateMemory(home, a.memory.id, { text: 'token = Ab12Cd34Ef56' })).toThrow(/secrets/)

    expect(deleteMemory(home, a.memory.id)).toBe(true)
    expect(deleteMemory(home, a.memory.id)).toBe(false)
    expect(loadMemories(home).map((m) => m.text)).toEqual(['Run tests with vitest'])
    addMemory(home, { text: 'project one', scope: 'project', cwd: proj })
    expect(clearMemories(home, { project: proj })).toBe(1)
    expect(clearMemories(home)).toBe(1)
    expect(loadMemories(home)).toEqual([])
    // owner-only file
    if (process.platform !== 'win32') expect(fs.statSync(memoryFile(home)).mode & 0o077).toBe(0)
  })

  it('treats a broken file as empty and skips bad rows', () => {
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(memoryFile(home), '{not json')
    expect(loadMemories(home)).toEqual([])
    fs.writeFileSync(memoryFile(home), JSON.stringify({ memories: [{ id: 'a', text: 'ok', scope: 'user', createdAt: 'x' }, { id: 1 }, null] }))
    expect(loadMemories(home)).toEqual([{ id: 'a', text: 'ok', scope: 'user', createdAt: 'x', source: 'user' }])
  })

  it('custom instructions are ~/.ode/AGENTS.md and reach the system prompt', () => {
    expect(readCustomInstructions(home)).toBe('')
    saveCustomInstructions(home, 'Always reply in Chinese.')
    expect(readCustomInstructions(home)).toBe('Always reply in Chinese.\n')
    const p = buildSystemPrompt({ cwd: proj, mode: 'default', tools: [], home, skills: [] })
    expect(p.text).toContain('Always reply in Chinese.')
    expect(() => saveCustomInstructions(home, 'key: sk-proj-abcdefghijklmnopqrstuvwx1234')).toThrow(/API key/)
    saveCustomInstructions(home, '  ')
    expect(fs.existsSync(path.join(home, '.ode', 'AGENTS.md'))).toBe(false)
  })

  it('memory.enabled is read from the user settings only and saved without losing other settings', () => {
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ model: 'x' }))
    expect(loadSettings(proj, home).memory).toBeUndefined()
    saveMemoryEnabled(home, false)
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toEqual({ model: 'x', memory: { enabled: false } })
    expect(loadSettings(proj, home).memory).toEqual({ enabled: false })
    fs.mkdirSync(path.join(proj, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.ode', 'settings.json'), JSON.stringify({ memory: { enabled: true } }))
    expect(loadSettings(proj, home).memory).toEqual({ enabled: false })
  })
})

describe('memory in a session', () => {
  it('offers Remember, saves through it, and shows memories in the next prompt', async () => {
    addMemory(home, { text: 'Answer tersely' })
    const model = new ScriptedMockModel({
      turns: [
        [{ toolCalls: [{ name: REMEMBER_TOOL, input: { memory: 'Use pnpm in this repo', scope: 'project' } }] }, { text: 'Noted.' }],
        [{ toolCalls: [{ name: REMEMBER_TOOL, input: { memory: 'my password is hunter22' } }] }, { text: 'I will not store that.' }],
        [{ text: 'ok' }],
      ],
    })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], mode: 'default', memory: true })
    expect(s.memory).toBe(true)
    expect(s.tools.get(REMEMBER_TOOL)).toBeTruthy()
    expect(s.system.text).toContain('<memory>')
    expect(s.system.text).toContain('- Answer tersely')
    expect(s.system.text).not.toContain('Use pnpm in this repo')
    // Remember needs no approval in default mode
    const ev = await drain(s.send('remember: use pnpm here'))
    expect(ev.some((e) => e.type === 'permission.request')).toBe(false)
    const r = ev.find((e) => e.type === 'tool.result') as any
    expect(r.output).toMatch(/^Remembered \(mem_/)
    expect(memoriesFor(home, proj).find((m) => m.text === 'Use pnpm in this repo')).toMatchObject({ scope: 'project', source: 'agent', sessionId: s.id })
    const ev2 = await drain(s.send('and my password'))
    const r2 = ev2.find((e) => e.type === 'tool.result') as any
    expect(r2.isError).toBe(true)
    expect(r2.output).toMatch(/never store secrets/)
    expect(loadMemories(home).length).toBe(2)
    await drain(s.send('next'))
    expect(s.system.text).toContain('- Use pnpm in this repo (this project)')
  })

  it('memory off: no tool, no block; sub-agent preamble never gets it', () => {
    addMemory(home, { text: 'Answer tersely' })
    const off = createSession({ model: new ScriptedMockModel({ turns: [] }), cwd: proj, home, skillDirs: [] })
    expect(off.memory).toBe(false)
    expect(off.tools.get(REMEMBER_TOOL)).toBeUndefined()
    expect(off.system.text).not.toContain('<memory>')
    const sub = createSession({ model: new ScriptedMockModel({ turns: [] }), cwd: proj, home, skillDirs: [], memory: true, agentPreamble: 'You are a sub-agent.' })
    expect(sub.memory).toBe(false)
    expect(sub.system.text).not.toContain('Answer tersely')
  })
})
