// BL-270a: Auto-review shows up where you look — the chat's tool row (「自动审查已放行：…」), the Computer tab counts
// and the bot's approval card reason. The client state keeps the reviewer's reason from the events.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { applyEvent, emptyState } from '@ode/client'
import { PermNote } from '../src/renderer/src/ui/Tool'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))
const tool = (permission: any) => ({ kind: 'tool', id: 't1', name: 'Bash', input: { command: 'echo ok > report.txt' }, status: 'done', permission }) as any
const note = (p: any) => renderToStaticMarkup(createElement(PermNote, { t: tool(p) }))

describe('BL-270a Auto-review in the desktop', () => {
  it('the client keeps the reason: let through (no card) and still asking (on the card)', () => {
    let s = emptyState()
    for (const e of [
      { type: 'tool.call', toolCallId: 't1', name: 'Bash', input: { command: 'echo ok > report.txt' }, seq: 1 },
      { type: 'permission.result', requestId: '', toolCallId: 't1', decision: 'allow', review: '只写一个报告文件', seq: 2 },
      { type: 'tool.call', toolCallId: 't2', name: 'Bash', input: { command: 'python3 cleanup.py' }, seq: 3 },
      { type: 'permission.request', requestId: 'r2', toolCallId: 't2', name: 'Bash', input: {}, reason: 'commands require approval', review: '看不到脚本会做什么', seq: 4 },
    ] as any[])
      s = applyEvent(s, e)
    const [a, b] = s.items.filter((i: any) => i.kind === 'tool') as any[]
    expect(a.permission).toMatchObject({ decision: 'allow', review: '只写一个报告文件' })
    expect(b.permission).toMatchObject({ requestId: 'r2', review: '看不到脚本会做什么' })
  })
  it('the tool row says Auto-review let it through, with the reason; a plain allow still says nothing', () => {
    expect(note({ requestId: '', reason: 'auto-review', decision: 'allow', review: '只写一个报告文件' })).toContain('Auto-review let it through: 只写一个报告文件')
    expect(note({ requestId: '', reason: 'x', decision: 'allow' })).toBe('')
    setLangPref('zh-CN')
    expect(note({ requestId: '', reason: 'auto-review', decision: 'allow', review: '只写一个报告文件' })).toContain('自动审查已放行：只写一个报告文件')
  })
})
