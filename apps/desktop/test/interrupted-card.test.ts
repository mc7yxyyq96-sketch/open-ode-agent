// BL-301b: text of the "Continue" card
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { continueText, interruptedDetail, interruptedError, interruptedHead, showInterrupted, type InterruptedInfo } from '../src/renderer/src/lib/interrupted'

afterEach(() => _resetLocale({ pref: 'en' }))
const info = (o: Partial<InterruptedInfo> = {}): InterruptedInfo => ({ cause: 'crash', step: 3, phase: 'tools', pending: [{ toolCallId: 't', toolName: 'Bash' }], prompt: 'run the tests', updatedAt: new Date(2026, 10, 5, 7, 40).toISOString(), ...o })
const now = new Date(2026, 10, 5, 9, 0).getTime()

describe('interrupted card text', () => {
  it('head has the time the turn was last alive', () => {
    expect(interruptedHead(info(), now)).toMatch(/^The last turn was cut off · 7:40\s?AM$/)
    expect(interruptedHead(info({ updatedAt: undefined }), now)).toBe('The last turn was cut off')
  })
  it('detail names the prompt, the step and the open tool calls', () => {
    expect(interruptedDetail(info())).toBe('Working on “run the tests” · stopped at step 3 · 1 tool call never finished (marked as interrupted)')
    expect(interruptedDetail(info({ pending: [{ toolCallId: 'a', toolName: 'Bash' }, { toolCallId: 'b', toolName: 'Edit' }] }))).toContain('2 tool calls never finished')
  })
  it('leaves out what it does not know and shortens a long prompt', () => {
    expect(interruptedDetail(info({ prompt: '', step: 0, pending: [] }))).toBe('')
    const long = interruptedDetail(info({ prompt: 'x'.repeat(200), step: 0, pending: [] }))
    expect(long.length).toBeLessThan(100)
    expect(long).toContain('…')
  })
  it('zh strings exist', () => {
    _resetLocale({ pref: 'zh-CN' })
    expect(interruptedHead(info(), now)).toContain('上一轮被中断了')
    expect(interruptedDetail(info())).toBe('正在做“run the tests” · 停在第 3 步 · 有 1 个工具调用没有做完（已标为中断）')
    expect(continueText()).toBe('接着刚才被中断的工作继续做。')
  })
  it('shows only while nothing runs', () => {
    expect(showInterrupted(info(), false)).toBe(true)
    expect(showInterrupted(info(), true)).toBe(false)
    expect(showInterrupted(undefined, false)).toBe(false)
  })
  it('BL-301b: a turn the model connection gave up on says so, keeps the error as hover text, and has zh', () => {
    const m = info({ cause: 'model', phase: 'model', pending: [], step: 2, error: 'Connection dropped (ECONNRESET) (gave up after 4 retries)' })
    expect(interruptedHead(m, now)).toMatch(/^The model connection dropped and the turn stopped · 7:40\s?AM$/)
    expect(interruptedDetail(m)).toBe('Working on “run the tests” · stopped at step 2 · your work so far is kept')
    expect(interruptedError(m)).toContain('ECONNRESET')
    expect(interruptedError(info())).toBeUndefined()
    _resetLocale({ pref: 'zh-CN' })
    expect(interruptedHead(m, now)).toContain('模型连接断了')
    expect(interruptedDetail(m)).toContain('已做的工作都保留着')
  })
})
