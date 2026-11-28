import { describe, expect, it } from 'vitest'
import { sideCanAsk, sideCount, sideDelta, sideDone, sideFail, sideHistory, sideQuestionFor, sideStart, sideToComposer, SIDE_MAX_HISTORY, SIDE_MAX_QUESTION, type SideMsg } from '../src/renderer/src/lib/side-chat'

describe('side chat thread (BL-114)', () => {
  it('streams an answer into the thread and finishes it with usage', () => {
    let t: SideMsg[] = sideStart([], '  why is it waiting?  ', 'a1')
    expect(t.map((m) => [m.role, m.text, m.status])).toEqual([
      ['user', 'why is it waiting?', undefined],
      ['assistant', '', 'streaming'],
    ])
    expect(sideCanAsk(t, 'next')).toBe('busy')
    t = sideDelta(sideDelta(t, 'a1', 'It needs '), 'a1', 'a format.')
    expect(t[1].text).toBe('It needs a format.')
    t = sideDone(t, 'a1', { text: 'It needs a format.', inputTokens: 900, outputTokens: 40, costUSD: 0.0002 })
    expect(t[1]).toMatchObject({ status: 'done', tokens: 940, costUSD: 0.0002 })
    expect(sideCanAsk(t, 'next')).toBe('ok')
    expect(sideCount(t)).toBe(1)
    expect(sideQuestionFor(t, 'a1')).toBe('why is it waiting?')
  })

  it('history keeps finished pairs only and caps the length', () => {
    let t: SideMsg[] = []
    t = sideDone(sideStart(t, 'q1', 'a1'), 'a1', { text: 'one' })
    t = sideFail(sideStart(t, 'q2', 'a2'), 'a2', 'network down')
    t = sideDone(sideStart(t, 'q3', 'a3'), 'a3', { aborted: true, text: 'partial' })
    t = sideStart(t, 'q4', 'a4')
    expect(sideHistory(t)).toEqual([
      { role: 'user', text: 'q1' },
      { role: 'assistant', text: 'one' },
      { role: 'user', text: 'q3' },
      { role: 'assistant', text: 'partial' },
    ])
    expect(t[3]).toMatchObject({ status: 'error', error: 'network down' })
    expect(t[5].status).toBe('stopped')
    let long: SideMsg[] = []
    for (let i = 0; i < 30; i++) long = sideDone(sideStart(long, `q${i}`, `a${i}`), `a${i}`, { text: `x${i}` })
    const h = sideHistory(long)
    expect(h).toHaveLength(SIDE_MAX_HISTORY)
    expect(h[0]).toEqual({ role: 'user', text: 'q20' })
    expect(h.at(-1)).toEqual({ role: 'assistant', text: 'x29' })
  })

  it('rejects empty and too-long questions', () => {
    expect(sideCanAsk([], '   ')).toBe('empty')
    expect(sideCanAsk([], 'x'.repeat(SIDE_MAX_QUESTION + 1))).toBe('too_long')
  })

  it('carries an answer to the composer as an editable quote', () => {
    expect(sideToComposer('Use CSV.\n\nIt opens in Excel.')).toBe('> Use CSV.\n>\n> It opens in Excel.\n\n')
    expect(sideToComposer('Use CSV.', 'Go ahead ')).toBe('Go ahead\n\n> Use CSV.\n\n')
  })
})
