// BL-115c slice 3: auto-continue after background helpers finish
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { HelperAutoContinue, helperContinueText, loadSettings, parseHelperContinue, saveHelperSettings, type HelperInfo } from '../src'

type Fake = { list: Array<Pick<HelperInfo, 'id' | 'status'> & { noticed?: boolean }>; fire(): void }
function fakeHelpers() {
  const subs: Array<(c: any) => void> = []
  const f: Fake & Record<string, any> = {
    list: [],
    fire: () => subs.forEach((s) => s({ kind: 'end' })),
    onChange: (fn: (c: any) => void) => (subs.push(fn), () => subs.splice(subs.indexOf(fn), 1)),
    get runningCount() {
      return f.list.filter((h) => h.status === 'running').length
    },
    pendingEnded: () => f.list.filter((h) => h.status !== 'running' && !h.noticed),
  }
  return f
}

function setup(o: { enabled?: boolean; idle?: boolean; blocked?: boolean; max?: number } = {}) {
  const helpers = fakeHelpers()
  const started: string[][] = []
  const skipped: Array<[string, string[]]> = []
  const st = { enabled: o.enabled ?? true, idle: o.idle ?? true, blocked: o.blocked ?? false }
  const ac = new HelperAutoContinue({
    helpers: helpers as any,
    enabled: () => st.enabled,
    idle: () => st.idle,
    blocked: () => st.blocked,
    start: (text, ids) => {
      expect(parseHelperContinue(text)).toEqual(ids)
      started.push(ids)
      // the turn takes the reports
      for (const h of helpers.list) h.noticed = true
    },
    skipped: (why, ids) => skipped.push([why, ids]),
    delayMs: 0,
    maxInARow: o.max,
  })
  return { helpers, started, skipped, st, ac }
}

describe('BL-115c auto-continue', () => {
  it('text round-trips; plain messages are not auto turns', () => {
    expect(helperContinueText(['h-1'])).toMatch(/^\[auto-continue\] Background helper h-1 finished\. Use its report/)
    expect(helperContinueText(['h-1', 'h-12'])).toMatch(/helpers h-1, h-12 finished\. Use their reports/)
    expect(parseHelperContinue(helperContinueText(['h-1', 'h-12']))).toEqual(['h-1', 'h-12'])
    expect(parseHelperContinue('please continue')).toBeUndefined()
    expect(parseHelperContinue('[auto-continue] something else')).toBeUndefined()
  })

  it('waits for the whole batch, then starts one turn for every finished helper', () => {
    const { helpers, started, ac } = setup()
    helpers.list = [{ id: 'h-1', status: 'done' }, { id: 'h-2', status: 'running' }]
    expect(ac.check()).toBe(false)
    helpers.list[1]!.status = 'failed'
    expect(ac.check()).toBe(true)
    expect(started).toEqual([['h-1', 'h-2']])
    expect(ac.check()).toBe(false) // nothing new
    expect(ac.count).toBe(1)
  })

  it('off, busy or only user-stopped helpers: no turn', () => {
    const off = setup({ enabled: false })
    off.helpers.list = [{ id: 'h-1', status: 'done' }]
    expect(off.ac.check()).toBe(false)
    const busy = setup({ idle: false })
    busy.helpers.list = [{ id: 'h-1', status: 'done' }]
    expect(busy.ac.check()).toBe(false)
    busy.st.idle = true
    expect(busy.ac.check()).toBe(true)
    const stopped = setup()
    stopped.helpers.list = [{ id: 'h-1', status: 'stopped' }]
    expect(stopped.ac.check()).toBe(false)
  })

  it('at most N in a row; a user message resets; the limit notice is said once per batch', () => {
    const { helpers, started, skipped, ac } = setup({ max: 2 })
    for (const id of ['h-1', 'h-2']) {
      helpers.list.push({ id, status: 'done' })
      expect(ac.check()).toBe(true)
    }
    helpers.list.push({ id: 'h-3', status: 'done' })
    expect(ac.check()).toBe(false)
    expect(ac.check()).toBe(false)
    expect(skipped).toEqual([['limit', ['h-3']]])
    ac.userTurn()
    expect(ac.check()).toBe(true)
    expect(started.map((s) => s.join())).toEqual(['h-1', 'h-2', 'h-3'])
  })

  it('spend hard stop: skipped with a notice, not started', () => {
    const { helpers, started, skipped, ac } = setup({ blocked: true })
    helpers.list = [{ id: 'h-1', status: 'done' }]
    expect(ac.check()).toBe(false)
    expect(started).toEqual([])
    expect(skipped).toEqual([['spend', ['h-1']]])
  })

  it('a helper ending pokes it (timer), dispose stops it', async () => {
    const { helpers, started, ac } = setup()
    helpers.list = [{ id: 'h-1', status: 'done' }]
    helpers.fire()
    await new Promise((r) => setTimeout(r, 20))
    expect(started).toEqual([['h-1']])
    ac.dispose()
    helpers.list.push({ id: 'h-2', status: 'done' })
    helpers.fire()
    ac.poke()
    await new Promise((r) => setTimeout(r, 20))
    expect(started).toEqual([['h-1']])
  })

  it('setting: saved in ~/.ode/settings.json next to other settings, read from the user file only', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ac-home-'))
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ac-proj-'))
    expect(loadSettings(home, home).helpers?.autoContinue).toBeUndefined()
    fs.mkdirSync(path.join(home, '.ode'))
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ model: 'x' }))
    saveHelperSettings(home, { autoContinue: true })
    const raw = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))
    expect(raw).toEqual({ model: 'x', helpers: { autoContinue: true } })
    expect(loadSettings(home, home).helpers?.autoContinue).toBe(true)
    // a project can't switch it on
    fs.mkdirSync(path.join(proj, '.ode'))
    fs.writeFileSync(path.join(proj, '.ode', 'settings.json'), JSON.stringify({ helpers: { autoContinue: false } }))
    expect(loadSettings(proj, home).helpers?.autoContinue).toBe(true)
    expect(() => saveHelperSettings(home, { autoContinue: 'yes' as any })).toThrow(/true or false/)
  })
})
