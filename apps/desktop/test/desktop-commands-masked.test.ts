// INV-7h: the desktop shows commands masked wherever it shows them — the chat's command card and tool line, a
// system notification, background jobs — with the shared rules (core redactDisplay, renderer subpath); the copy
// button keeps the real command. The bell's Recent rows for asks that are not a command read in Chinese.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { CommandCard, toolArg } from '../src/renderer/src/ui/Tool'
import { attentionText } from '../src/renderer/src/lib/attention'
import { jobTitle } from '../src/renderer/src/lib/jobs'
import { maskCommand, maskText } from '../src/renderer/src/lib/mask'
import { askLine } from '../src/renderer/src/lib/waiting-bell'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))
const FAKE = ['tk', 'live', 'Q7w9E2r4T6y8U0i1O3p5'].join('_')
const GH = ['ghp', 'Fak3T0kenFak3T0kenFak3T0kenFak3T0ken12'].join('_')
const CMD = `echo 税率检查 DEPLOY_TOKEN=${FAKE} --token ${GH}`
const pieces = (t: string) => Array.from({ length: t.length - 9 }, (_, i) => t.slice(i, i + 10))
const leaks = (s: string) => [...pieces(FAKE), ...pieces(GH)].filter((p) => s.includes(p))

describe('INV-7h: desktop command lines masked', () => {
  it('chat tool line, command card (copy keeps the real one), notification, background job', () => {
    expect(toolArg('Bash', { command: CMD })).toBe('echo 税率检查 DEPLOY_TOKEN=[REDACTED] --token [REDACTED]')
    const t = { kind: 'tool', id: 't1', name: 'Bash', input: { command: CMD }, status: 'awaiting' } as any
    const html = renderToStaticMarkup(createElement(CommandCard, { t }))
    const shown = html.replace(/data-copy="[^"]*"/g, '')
    expect(shown).toContain('DEPLOY_TOKEN=[REDACTED]')
    expect(leaks(html.replace(/<button[^>]*>/g, ''))).toEqual([])
    expect(leaks(attentionText(t).body)).toEqual([])
    expect(attentionText(t).body).toContain('[REDACTED]')
    expect(leaks(jobTitle({ command: CMD } as any))).toEqual([])
    expect(jobTitle({ command: 'npm run dev', description: '' } as any)).toBe('npm run dev')
    expect(maskText(`API_KEY=${FAKE}`)).toBe('API_KEY=[REDACTED]')
    expect(maskCommand('echo hi')).toBe('echo hi')
  })

  it('the bell’s Recent rows: asks that are not a command in Chinese', () => {
    setLangPref('zh-CN')
    expect(askLine('Run: echo hi')).toBe('运行：echo hi')
    expect(askLine('The agent has a question')).toBe('智能体有一个问题')
    expect(askLine('今晚几点发版？ (+1 more)')).toBe('今晚几点发版？（另有 1 个）')
    expect(askLine('Write /w/shop/src/tax.ts')).toBe('写入 tax.ts')
    expect(askLine('Edit /w/shop/src/tax.ts')).toBe('修改 tax.ts')
    expect(askLine('WebFetch https://example.invalid/a')).toBe('打开 https://example.invalid/a')
    expect(askLine('Use github · create_issue')).toBe('使用 github · create_issue')
    expect(askLine('set up a routine “日报” (every day 9:00)')).toBe('设置一个例行任务 “日报” (every day 9:00)')
    expect(askLine('pause its routine 1a2b3c4d')).toBe('暂停它的一个例行任务')
    expect(askLine('hand a coding task to Codex: 修复登录')).toContain('Codex')
    expect(askLine('hand a coding task to Codex: 修复登录')).not.toContain('hand a coding task')
  })
})
