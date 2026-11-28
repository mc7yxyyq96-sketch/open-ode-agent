// BL-375 fix: Quick Ask kept using the chat it made first. Once that chat was removed in the main window every later
// question failed ("not found") until Ode Agent was restarted; when the chat was still busy with the last question
// (window hidden mid-answer, or waiting for an approval) the next one got "a turn is already running" in English and
// the old turn's words and end were streamed in as if they answered it. Real server, mock model only.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '@ode/client'
import { runQuickAskTurn, type QuickAskState } from '../src/main/quick-ask-run'
import { quickAskChrome } from '../src/shared/quick-ask'

let base: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'quick-ask-stale-')))
  home = path.join(base, 'home')
  fs.mkdirSync(home, { recursive: true })
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(base, { recursive: true, force: true })
})

async function boot() {
  const byPrompt = [
    { match: 'note this', steps: [{ text: 'Old words from the last question.', toolCalls: [{ name: 'Write', input: { file_path: path.join(base, 'note.txt'), content: 'x' } }] }, { text: 'written' }] },
    { match: 'slow one', steps: [{ hangMs: 30_000, text: 'late' }] },
    { match: 'weather', steps: [{ text: 'Sunny all day.' }] },
  ]
  const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [], byPrompt } as any }, heartbeatMs: 50 })
  servers.push(s)
  return { s, client: new AgentClient(s.url, s.token) }
}

function ask(s: RunningServer, text: string, sessionId?: string, o: { until?: (st: QuickAskState) => boolean; hideOnSent?: boolean; locale?: 'en' | 'zh-CN' } = {}) {
  const states: QuickAskState[] = []
  const ac = new AbortController()
  let id = sessionId
  let sentCalls = 0
  const words = quickAskChrome(o.locale ?? 'en', true, 'linux')
  const run = runQuickAskTurn({
    server: { url: s.url, token: s.token },
    text,
    sessionId,
    cwd: base,
    signal: ac.signal,
    words,
    push: (st) => {
      states.push(st)
      if (o.until?.(st)) ac.abort()
    },
    onSession: (x) => (id = x),
    onSent: () => void (sentCalls++, o.hideOnSent && ac.abort()),
  })
  return run.then((r) => ({ ...r, sentCalls, states, id: () => id, answer: [...states].reverse().find((x) => x.phase === 'delta')?.text, end: states.at(-1) }))
}

describe('Quick Ask after its chat is gone or busy', () => {
  it('answers in a new chat after the old one was removed in the main window', async () => {
    const { s, client } = await boot()
    const first = await ask(s, 'what is the weather')
    expect(first.answer).toBe('Sunny all day.')
    const old = first.id()!
    expect(old).toBeTruthy()
    await client.deleteSession(old)

    const again = await ask(s, 'and the weather tomorrow', old)
    expect(again.states.filter((x) => x.phase === 'error')).toEqual([])
    expect(again.answer).toBe('Sunny all day.')
    expect(again.sent).toBe(true)
    const now = again.id()!
    expect(now).toBeTruthy()
    expect(now).not.toBe(old)
    expect(again.end).toMatchObject({ phase: 'done', sessionId: now, text: 'The earlier quick-ask chat was removed, so this one opened a new chat.' })
    // and the one after that stays in the new chat
    const third = await ask(s, 'weather again', now)
    expect(third.id()).toBe(now)
    expect(third.end).toMatchObject({ phase: 'done', text: '' })
  })

  it('does not send into a chat still busy with the last question, and never shows that turn as the answer', async () => {
    const { s, client } = await boot()
    // the last question stopped at an approval; the window was hidden
    const first = await ask(s, 'please note this down', undefined, { until: (st) => st.phase === 'approval' })
    const old = first.id()!
    expect(first.states.some((x) => x.phase === 'approval')).toBe(true)

    const next = await ask(s, 'what is the weather', old, { locale: 'zh-CN' })
    expect(next.states.filter((x) => x.phase === 'error')).toEqual([])
    expect(next.states.some((x) => x.phase === 'approval')).toBe(false)
    expect(next.states.some((x) => typeof x.text === 'string' && x.text.includes('Old words'))).toBe(false)
    expect(next.answer).toBe('Sunny all day.')
    expect(next.id()).not.toBe(old)
    expect(next.end).toMatchObject({ phase: 'done', text: '上一个问题还没结束（可能在等你批准），这个问题开了新对话。' })
    // the old chat still waits for its approval (nothing answered or stopped behind the user's back)
    const d = await client.getSession(old)
    expect(JSON.stringify(d.messages)).not.toContain('what is the weather')
    const moved = await client.getSession(next.id()!)
    expect(JSON.stringify(moved.messages)).toContain('what is the weather')
    expect(next.sentCalls).toBe(1)
    await client.abort(old).catch(() => {})
  })

  it('a window hidden mid-answer ends quietly, and the next question does not wait for that turn', async () => {
    const { s, client } = await boot()
    const hidden = await ask(s, 'a slow one please', undefined, { hideOnSent: true })
    expect(hidden.sent).toBe(true)
    expect(hidden.states.filter((x) => x.phase === 'error' || x.phase === 'done')).toEqual([])
    const next = await ask(s, 'what is the weather', hidden.id())
    expect(next.answer).toBe('Sunny all day.')
    expect(next.id()).not.toBe(hidden.id())
    await client.abort(hidden.id()!).catch(() => {})
  })

  it('still reports a server that refuses the question', async () => {
    const { s } = await boot()
    const r = await ask(s, ' ')
    expect(r.sent).toBe(false)
    expect(r.end).toMatchObject({ phase: 'error', text: 'text is required' })
  })
})
