
import { afterEach, describe, expect, it } from 'vitest'
import { helperEndNote, } from '../src/renderer/src/lib/helpers'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'

const _plain = (x: unknown) => JSON.parse(JSON.stringify(x))
const iso = (n: number) => new Date(n).toISOString()
const h = (id: string, o: Record<string, unknown> = {}) =>
  ({ id, agentId: `a-${id}`, toolCallId: `tc-${id}`, role: 'explore', description: `Job ${id}`, status: 'stopped', startedAt: iso(1000), endedAt: iso(61_000), steps: 0, toolCalls: 1, inputTokens: 0, outputTokens: 0, steers: 0, ...o }) as any
afterEach(() => {
  setLangPref('en')
})

const QUIT = 'Stopped when Open Ode Agent was closed — it won’t pick up again on its own'
const CRASH = 'Cut off when Open Ode Agent ended unexpectedly — it won’t pick up again on its own'

describe('helper end note', () => {
  it('desktop: why it stopped, and that it is from an earlier run', () => {
    expect(helperEndNote(h('h-1', { status: 'running', restored: true }))).toBeUndefined()
    expect(helperEndNote(h('h-1', { status: 'done' }))).toBeUndefined()
    expect(helperEndNote(h('h-1', { status: 'stopped' }))).toBeUndefined()
    expect(helperEndNote(h('h-1', { status: 'done', restored: true }))).toEqual({ tone: 'muted', text: 'From an earlier run' })
    expect(helperEndNote(h('h-1', { interrupted: 'quit' }))).toEqual({ tone: 'warn', text: QUIT })
    expect(helperEndNote(h('h-1', { interrupted: 'crash', restored: true }))).toEqual({ tone: 'warn', text: `${CRASH} · From an earlier run` })
    setLangPref('zh-CN')
    const z = helperEndNote(h('h-1', { interrupted: 'quit', restored: true }))!
    expect(z.text).toBe(`${ZH_CN[QUIT]} · ${ZH_CN['From an earlier run']}`)
    expect(z.text).not.toMatch(/closed|earlier/)
  })



})
