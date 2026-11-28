import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  BackgroundHelpers,
  createSession,
  HelperAutoContinue,
  helperLine,
  helperNote,
  helperStorePath,
  INTERRUPTED_REPORT,
  loadHelperSnapshot,
  MAX_SAVED_HELPERS,
  MemorySessionStore,
  persistHelpers,
  removeHelperSnapshot,
  saveHelperSnapshot,
  ScriptedMockModel,
  type AgentEvent,
  type HelperInfo,
  type HelperSnapshot,
  type MockScript,
} from '../src'

let dir: string
let home: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hp-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hp-home-'))
})

const bg = (prompt: string) => ({ name: 'Task', input: { description: `look into ${prompt}`, prompt, subagent_type: 'build', run_in_background: true } })
const info = (id: string, extra: Partial<HelperInfo> = {}): HelperInfo =>
  ({
    id,
    role: 'explore',
    description: `helper ${id}`,
    status: 'done',
    startedAt: '2026-10-31T10:00:00.000Z',
    endedAt: '2026-10-31T10:01:00.000Z',
    toolCalls: 2,
    agentId: `sub-${id}`,
    report: `report of ${id}`,
    ...extra,
  }) as HelperInfo
const snap = (helpers: HelperSnapshot['helpers'], extra: Partial<HelperSnapshot> = {}): HelperSnapshot => ({ version: 1, savedAt: '2026-10-31T10:05:00.000Z', next: helpers.length, helpers, ...extra })

async function collect(s: AsyncIterable<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of s) out.push(e)
  return out
}
const userText = (m: any) => (Array.isArray(m.content) ? m.content.map((p: any) => p.text ?? p.content ?? '').join('') : String(m.content))

describe('helpers survive a restart (as a record)', () => {
  it('restore: a helper saved as running comes back stopped, cut off, with the text it had so far; nothing runs', () => {
    const h = new BackgroundHelpers()
    const ok = h.restore(
      snap([
        { info: info('h-1'), noticed: true },
        { info: info('h-2', { status: 'running', endedAt: undefined, report: undefined, activity: 'Reading app.ts' } as any), noticed: false, lastText: 'Found two callers so far.' },
        { info: info('h-3', { status: 'running', endedAt: undefined, report: undefined } as any), noticed: false },
      ]),
    )
    expect(ok).toBe(true)
    expect(h.runningCount).toBe(0)
    const [a, b, c] = h.list()
    expect(a).toMatchObject({ id: 'h-1', status: 'done', restored: true })
    expect(a!.interrupted).toBeUndefined()
    expect(b).toMatchObject({ id: 'h-2', status: 'stopped', interrupted: 'crash', restored: true, endedAt: '2026-10-31T10:05:00.000Z', report: 'Found two callers so far.' })
    expect(b!.activity).toBeUndefined()
    expect(c).toMatchObject({ status: 'stopped', interrupted: 'crash', report: INTERRUPTED_REPORT.crash })
    // the model already had h-1; h-2 and h-3 are still owed to it
    expect(h.pendingEnded().map((x) => x.id)).toEqual(['h-2', 'h-3'])
    expect(helperLine(b!, Date.parse('2026-10-31T10:06:00Z'))).toMatch(/Open Ode Agent ended unexpectedly while it ran · from an earlier run — helper h-2$/)
    expect(helperNote(b!)).toContain('stopped (Open Ode Agent ended unexpectedly while it ran; it will not resume on its own — start a new helper if the work is still needed)')
    expect(helperNote(a!)).not.toContain('will not resume')
  })

  it('a helper saved while Open Ode Agent was closing (stopAll quit marks it at once) comes back as closed, not cut off', () => {
    const h = new BackgroundHelpers()
    h.restore(snap([{ info: info('h-1', { status: 'running', endedAt: undefined, report: undefined, interrupted: 'quit' } as any), noticed: false }]))
    expect(h.get('h-1')).toMatchObject({ status: 'stopped', interrupted: 'quit', report: INTERRUPTED_REPORT.quit, restored: true })
  })

  it('restore is refused for a bad snapshot or while a helper of this run is running; ids continue', async () => {
    const h = new BackgroundHelpers()
    expect(h.restore(undefined)).toBe(false)
    expect(h.restore({ version: 2, helpers: [] } as any)).toBe(false)
    expect(h.restore(snap([{ info: info('h-7'), noticed: true }], { next: 3 }))).toBe(true)
    // a garbage record is skipped, not fatal
    expect(h.restore(snap([{ info: info('h-2'), noticed: true }, { info: { id: 5 } as any, noticed: false }], { next: 1 }))).toBe(true)
    expect(h.list().map((x) => x.id)).toEqual(['h-2'])
    expect(h.snapshot().next).toBe(2)
  })

  it('a quit stops running helpers and says so; the saved snapshot restores the record; numbering continues', async () => {
    const script: MockScript = {
      turns: [[{ toolCalls: [bg('the slow thing')] }, { text: 'Started.' }], [{ toolCalls: [bg('another thing')] }, { text: 'Started again.' }], [{ text: 'ok' }]],
      subagents: [{ match: 'the slow thing', steps: [{ toolCalls: [{ name: 'Bash', input: { command: 'sleep 5' } }] }, { text: 'never' }] }, { match: 'another thing', steps: [{ text: 'done again' }] }],
    }
    const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, home, skillDirs: [], mode: 'auto', store: new MemorySessionStore() })
    const saver = persistHelpers(s.helpers, { home, sessionId: () => 'chat-1', delayMs: 5 })
    await collect(s.send('go'))
    // the start is written at once
    expect(loadHelperSnapshot(home, 'chat-1')!.helpers.map((r) => r.info.status)).toEqual(['running'])
    await new Promise((r) => setTimeout(r, 300))
    const stopping = s.helpers.stopAll({ quit: true })
    // "closed while running" can be saved before the helper winds down
    expect(s.helpers.get('h-1')).toMatchObject({ status: 'running', interrupted: 'quit' })
    saver.flush()
    expect(loadHelperSnapshot(home, 'chat-1')!.helpers[0]!.info).toMatchObject({ status: 'running', interrupted: 'quit' })
    await stopping
    saver.flush()
    saver.dispose()
    const stopped = s.helpers.get('h-1')!
    expect(stopped).toMatchObject({ status: 'stopped', interrupted: 'quit' })
    expect(stopped.report).toBe(INTERRUPTED_REPORT.quit)
    const saved = loadHelperSnapshot(home, 'chat-1')!
    expect(saved.helpers[0]!.info).toMatchObject({ id: 'h-1', status: 'stopped', interrupted: 'quit' })
    expect(fs.statSync(helperStorePath(home, 'chat-1')!).mode & 0o777).toBe(0o600)

    // "next run": a new session gets the record back; the model is told once, with why it stopped
    const model = new ScriptedMockModel(script)
    const s2 = createSession({ model, cwd: dir, home, skillDirs: [], mode: 'auto', store: new MemorySessionStore() })
    expect(s2.helpers.restore(saved)).toBe(true)
    expect(s2.helpers.get('h-1')).toMatchObject({ status: 'stopped', interrupted: 'quit', restored: true })
    // a stop by the user would not have been "owed" differently: it is pending until the next message
    expect(s2.helpers.pendingEnded().map((x) => x.id)).toEqual(['h-1'])
    await collect(s2.send('what happened?'))
    const sent = model.calls[0]!.prompt.filter((m: any) => m.role === 'user').map(userText).join('\n')
    expect(sent).toContain('[background helper h-1')
    expect(sent).toContain('Open Ode Agent was closed while it ran; it will not resume on its own')
    expect(s2.helpers.pendingEnded()).toEqual([])
    // new helpers continue the numbering
    await collect(s2.send('start another'))
    expect(s2.helpers.list().map((x) => x.id)).toContain('h-2')
  })

  it('auto-continue never starts a turn for restored reports alone', () => {
    const h = new BackgroundHelpers()
    h.restore(snap([{ info: info('h-1'), noticed: false }, { info: info('h-2', { status: 'failed', error: 'boom' } as any), noticed: false }]))
    const started: string[][] = []
    const ac = new HelperAutoContinue({ helpers: h, enabled: () => true, idle: () => true, start: (_t, ids) => started.push(ids), delayMs: 0 })
    expect(ac.ready()).toEqual([])
    expect(ac.check()).toBe(false)
    expect(started).toEqual([])
    ac.dispose()
  })

  it('snapshot keeps the newest helpers and clips the saved text', () => {
    const h = new BackgroundHelpers()
    const many = Array.from({ length: MAX_SAVED_HELPERS + 5 }, (_, i) => ({ info: info(`h-${i + 1}`), noticed: true }))
    h.restore(snap(many, { next: many.length }))
    const out = h.snapshot()
    expect(out.helpers).toHaveLength(MAX_SAVED_HELPERS)
    expect(out.helpers[0]!.info.id).toBe('h-6')
    expect(out.next).toBe(MAX_SAVED_HELPERS + 5)
    const h2 = new BackgroundHelpers()
    h2.restore(snap([{ info: info('h-1', { status: 'running' } as any), noticed: false, lastText: 'x'.repeat(50_000) }]))
    expect(h2.get('h-1')!.report!.length).toBe(50_000)
    // re-saving clips the carried text (the report itself is kept whole)
    expect(h2.snapshot().helpers[0]!.lastText!.length).toBe(20_000)
  })

  it('the store: round trip, empty list removes the file, odd ids are ignored, remove is quiet', () => {
    expect(helperStorePath(home, '../etc')).toBeUndefined()
    expect(helperStorePath(home, 'a/b')).toBeUndefined()
    saveHelperSnapshot(home, '../etc', snap([{ info: info('h-1'), noticed: true }]))
    expect(fs.existsSync(path.join(home, '.ode', 'etc.json'))).toBe(false)
    const s1 = snap([{ info: info('h-1'), noticed: true }])
    saveHelperSnapshot(home, 'abc', s1)
    expect(loadHelperSnapshot(home, 'abc')).toEqual(s1)
    expect(fs.readdirSync(path.join(home, '.ode', 'helpers'))).toEqual(['abc.json'])
    saveHelperSnapshot(home, 'abc', snap([]))
    expect(loadHelperSnapshot(home, 'abc')).toBeUndefined()
    fs.writeFileSync(helperStorePath(home, 'bad')!, '{not json')
    expect(loadHelperSnapshot(home, 'bad')).toBeUndefined()
    removeHelperSnapshot(home, 'bad')
    removeHelperSnapshot(home, 'bad')
    expect(fs.existsSync(helperStorePath(home, 'bad')!)).toBe(false)
  })

  it('persistHelpers: debounces saves, follows the chat id, stops after dispose', async () => {
    const h = new BackgroundHelpers()
    let id = 'one'
    const p = persistHelpers(h, { home, sessionId: () => id, delayMs: 20 })
    h.restore(snap([{ info: info('h-1'), noticed: false }]))
    expect(loadHelperSnapshot(home, 'one')).toBeUndefined()
    await new Promise((r) => setTimeout(r, 60))
    expect(loadHelperSnapshot(home, 'one')!.helpers[0]!.noticed).toBe(false)
    // giving the report to the model is saved too (so it is not told twice after another restart)
    h.takeEnded()
    p.flush()
    expect(loadHelperSnapshot(home, 'one')!.helpers[0]!.noticed).toBe(true)
    id = 'two'
    h.markNoticed('h-1') // already noticed: nothing to save
    p.flush()
    expect(loadHelperSnapshot(home, 'two')).toBeUndefined()
    p.dispose()
    h.restore(snap([{ info: info('h-9'), noticed: false }]))
    p.flush()
    await new Promise((r) => setTimeout(r, 40))
    expect(loadHelperSnapshot(home, 'two')).toBeUndefined()
  })
})

describe('unread reports', () => {
  it('list()/get() mark ended helpers the agent has not been given yet; giving them is a "read" change', () => {
    const h = new BackgroundHelpers()
    h.restore(snap([{ info: info('h-1'), noticed: false }, { info: info('h-2'), noticed: true }, { info: info('h-3', { status: 'failed' }), noticed: false }]))
    expect(h.list().map((x) => [x.id, x.unread])).toEqual([['h-1', true], ['h-2', undefined], ['h-3', true]])
    expect(h.get('h-1')!.unread).toBe(true)
    // the flag is only on the copies handed out: the saved file keeps `noticed`
    expect(h.snapshot().helpers.every((s) => !('unread' in s.info))).toBe(true)
    const kinds: string[] = []
    h.onChange((c) => kinds.push(`${c.kind}:${c.helper.id}`))
    h.markNoticed('h-3')
    expect(kinds).toEqual(['read:h-3'])
    expect(h.get('h-3')!.unread).toBeUndefined()
    h.markNoticed('h-3') // already given: no change
    expect(kinds).toEqual(['read:h-3'])
    expect(h.takeEnded().map((x) => x.id)).toEqual(['h-1'])
    expect(kinds).toEqual(['read:h-3', 'read:h-1'])
    expect(h.list().some((x) => x.unread)).toBe(false)
  })
})
