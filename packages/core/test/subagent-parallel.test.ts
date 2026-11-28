// BL-277a: the user picks how many sub-agents run at once (1–10, 0 = automatic), like Yan Agent's setting.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanSubagentParallel, createSession, createTaskTool, BUILTIN_ROLES, loadSettings, MemorySessionStore, saveSubagentParallel, ScriptedMockModel, sessionTaskLimits, subagentParallelView, subagentTaskLimits } from '../src'

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p))
const task = (t: string, p: string) => ({ name: 'Task', input: { description: `${t} ${p}`, prompt: p, subagent_type: t } })

async function peak(n: number, setting: number | undefined, roles: string[] = ['explore', 'review']) {
  const s = createSession({
    model: new ScriptedMockModel({ turns: [[{ toolCalls: Array.from({ length: n }, (_, i) => task(roles[i % roles.length]!, `t${i}`)) }, { text: 'ok' }]] }, { chunkDelayMs: 15 }),
    cwd: tmp('bl277a-'), home: tmp('bl277a-home-'), skillDirs: [], mode: 'auto', store: new MemorySessionStore(), ...sessionTaskLimits(setting),
  })
  let running = 0
  let top = 0
  let done = 0
  let refused = 0
  for await (const e of s.send('go')) {
    if (e.type === 'subagent.start') top = Math.max(top, ++running)
    if (e.type === 'subagent.done') (running--, e.status === 'done' && done++)
    if (e.type === 'tool.result' && e.isError && /at most \d+ Task calls per turn/.test(e.output)) refused++
  }
  return { top, done, refused }
}

describe('BL-277a sub-agents at once', () => {
  it('cleans the setting and maps it to task limits (writers stay ≤ 3, a turn may start at least that many)', () => {
    expect([0, 1, 10, '5', 11, -1, 2.5, 'x', null].map(cleanSubagentParallel)).toEqual([0, 1, 10, 5, undefined, undefined, undefined, undefined, undefined])
    expect(subagentTaskLimits(undefined)).toBeUndefined()
    expect(subagentTaskLimits(0)).toBeUndefined()
    expect(subagentTaskLimits(2)).toEqual({ maxRunning: 2, maxWriters: 2, maxPerTurn: 8 })
    expect(subagentTaskLimits(10)).toEqual({ maxRunning: 10, maxWriters: 3, maxPerTurn: 10 })
    expect(sessionTaskLimits(0)).toEqual({})
    expect(subagentParallelView(undefined)).toEqual({ subagentParallel: 0, subagentChoices: [0, 1, 2, 3, 5, 10] })
  })

  it('saves to the user settings file only, keeps other keys, and 0 goes back to automatic', () => {
    const home = tmp('bl277a-set-')
    fs.mkdirSync(path.join(home, '.ode'))
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ maxSteps: 300 }))
    saveSubagentParallel(home, 5)
    expect(loadSettings(home, home)).toMatchObject({ maxSteps: 300, subagentParallel: 5 })
    expect(() => saveSubagentParallel(home, 11)).toThrow(/0 \(automatic\) to 10/)
    saveSubagentParallel(home, 0)
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toEqual({ maxSteps: 300 })
    // a project file cannot raise it
    const proj = tmp('bl277a-proj-')
    fs.mkdirSync(path.join(proj, '.ode'))
    fs.writeFileSync(path.join(proj, '.ode', 'settings.json'), JSON.stringify({ subagentParallel: 10 }))
    expect(loadSettings(proj, home).subagentParallel).toBeUndefined()
  })

  it('the Task tool tells the model the limit only when one is set', () => {
    expect(createTaskTool(BUILTIN_ROLES).description).toContain('readers unlimited, writers share 3 slots; max 8 calls/turn')
    expect(createTaskTool(BUILTIN_ROLES, { maxWriters: 2, maxPerTurn: 8, maxRunning: 2 }).description).toContain('at most 2 run at once (the rest wait), writers share 2 slots')
  })

  it('2 at once: six read-only sub-agents run two at a time and all finish; automatic still runs them together', async () => {
    expect(await peak(6, 2)).toEqual({ top: 2, done: 6, refused: 0 })
    expect((await peak(6, undefined)).top).toBeGreaterThan(2)
  })

  it('10 at once: ten Task calls in one step all run (automatic refuses the last two)', async () => {
    expect(await peak(10, 10)).toMatchObject({ done: 10, refused: 0 })
    expect(await peak(10, undefined)).toMatchObject({ done: 8, refused: 2 })
  })

  it('1 at once: a writer and readers wait their turn', async () => {
    expect(await peak(4, 1, ['build', 'explore'])).toEqual({ top: 1, done: 4, refused: 0 })
  })
})
