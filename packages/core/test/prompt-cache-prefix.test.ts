import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildSystemPrompt, builtinTools, stableTools } from '../src'

const tmp: string[] = []
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function commonPrefix(a: string, b: string) {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++
  return i
}

function project() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bl305-'))
  tmp.push(home)
  const cwd = path.join(home, 'p')
  fs.mkdirSync(path.join(cwd, '.ode', 'skills', 'demo'), { recursive: true })
  fs.writeFileSync(path.join(cwd, 'AGENTS.md'), '# Project\nUse pnpm. Prefer small diffs.\n')
  fs.writeFileSync(
    path.join(cwd, '.ode/skills/demo/SKILL.md'),
    '---\nname: demo\ndescription: Demo skill for cache prefix measurement\n---\nDo the demo.\n',
  )
  return { home, cwd, tools: builtinTools() }
}

describe('BL-305 stable cacheable prompt prefix', () => {
  it('stableTools sorts by name without mutating the input', () => {
    const tools = [{ name: 'Write' }, { name: 'Bash' }, { name: 'Read' }]
    const sorted = stableTools(tools)
    expect(sorted.map((t) => t.name)).toEqual(['Bash', 'Read', 'Write'])
    expect(tools.map((t) => t.name)).toEqual(['Write', 'Bash', 'Read'])
  })

  it('keeps instructions and skills before the volatile date/memory tail', () => {
    const { home, cwd, tools } = project()
    const text = buildSystemPrompt({
      cwd,
      home,
      mode: 'default',
      tools,
      now: new Date('2026-11-07T12:00:00Z'),
      memory: {
        items: [{ id: '1', text: 'prefers pnpm', scope: 'user', createdAt: 't', updatedAt: 't' } as any],
        tool: true,
      },
    }).text
    const instr = text.indexOf('<instructions')
    const skills = text.indexOf('<skills>')
    const env = text.indexOf('<env>')
    const date = text.indexOf('date:')
    const mem = Math.max(text.indexOf('<memories'), text.indexOf('Remember'))
    expect(instr).toBeGreaterThan(0)
    expect(skills).toBeGreaterThan(instr)
    expect(env).toBeGreaterThan(skills)
    expect(date).toBeGreaterThan(env)
    expect(text.indexOf('date:', env)).toBe(date) // date is outside <env>
    expect(text.slice(env, text.indexOf('</env>') + 6)).not.toContain('date:')
    if (mem > 0) expect(mem).toBeGreaterThan(date)
  })

  it('survives a day change with ≥ 90 % of the prompt still a shared prefix', () => {
    const { home, cwd, tools } = project()
    const base = { cwd, home, mode: 'default' as const, tools }
    const a = buildSystemPrompt({ ...base, now: new Date('2026-11-07T12:00:00Z') }).text
    const b = buildSystemPrompt({ ...base, now: new Date('2026-11-08T12:00:00Z') }).text
    const ratio = commonPrefix(a, b) / a.length
    expect(ratio).toBeGreaterThanOrEqual(0.9)
  })

  it('survives a memory rewrite with ≥ 90 % of the earlier prompt still a shared prefix', () => {
    const { home, cwd, tools } = project()
    const base = { cwd, home, mode: 'default' as const, tools, now: new Date('2026-11-07T12:00:00Z') }
    const c = buildSystemPrompt({
      ...base,
      memory: { items: [{ id: '1', text: 'prefers pnpm', scope: 'user', createdAt: 't', updatedAt: 't' } as any], tool: true },
    }).text
    const d = buildSystemPrompt({
      ...base,
      memory: { items: [{ id: '1', text: 'prefers bun', scope: 'user', createdAt: 't', updatedAt: 't' } as any], tool: true },
    }).text
    const ratio = commonPrefix(c, d) / Math.min(c.length, d.length)
    expect(ratio).toBeGreaterThanOrEqual(0.9)
  })

  it('lists tools in sorted order in the env block', () => {
    const { home, cwd } = project()
    const tools = [
      { name: 'Write', description: '', parameters: {} as any, execute: async () => ({ content: '' }) },
      { name: 'Bash', description: '', parameters: {} as any, execute: async () => ({ content: '' }) },
      { name: 'Read', description: '', parameters: {} as any, execute: async () => ({ content: '' }) },
    ] as any
    const text = buildSystemPrompt({ cwd, home, mode: 'default', tools, skills: [], now: new Date('2026-11-07T00:00:00Z') }).text
    const m = /tools: ([^\n<]+)/.exec(text)
    expect(m?.[1]?.trim()).toBe('Bash, Read, Write')
  })
})
