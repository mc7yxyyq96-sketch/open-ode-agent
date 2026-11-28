// BL-224: the Permissions → Decisions panel tags built-in safety checks on the row itself (shield + "Safety check"),
// counts them in the header, offers a "Safety" filter only when there are any, explains them when a row is opened,
// and never says "You · always" for a safety check that added no rule (old logs, CLI/phone before BL-222).
// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import type { PermissionAuditResponse } from '@ode/server'
import { auditCounts, filterAudit, safetyNote, visibleFilters, whoLabel, type AuditEntry } from '../src/renderer/src/lib/audit-panel'
import { AuditPanel } from '../src/renderer/src/ui/Audit'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN as zh } from '../src/renderer/src/i18n/zh-CN'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const read = (p: string) => fs.readFileSync(path.resolve(import.meta.dirname, p), 'utf8')
const e = (o: Partial<AuditEntry>): AuditEntry => ({
  at: '2026-11-01T19:00:00.000Z',
  sessionId: 's',
  toolCallId: 't',
  tool: 'Bash',
  kind: 'exec',
  subject: 'npm test',
  outcome: 'allowed',
  by: 'user',
  reason: 'commands require approval',
  mode: 'default',
  ...o,
})
const RM = 'dangerous command: recursive force delete (rm -rf)'
const log: AuditEntry[] = [
  e({ toolCallId: '1', subject: 'sudo apt-get install -y jq', outcome: 'denied', asked: true, answer: 'deny', safety: true, reason: 'dangerous command: uses sudo' }),
  e({ toolCallId: '2', subject: 'rm -rf build', asked: true, answer: 'once', safety: true, reason: RM, waitedMs: 900 }),
  e({ toolCallId: '3', asked: true, answer: 'always', rule: 'Bash(npm test*)' }),
  e({ toolCallId: '4', subject: 'rm -rf dist', asked: true, answer: 'always', safety: true, reason: RM }), // an old "always"
  e({ toolCallId: '5', subject: 'rm -rf /', outcome: 'denied', by: 'mode', safety: true, reason: RM }),
]
const resp = (entries: AuditEntry[]): PermissionAuditResponse => ({ sessionId: 's', entries, summary: { total: entries.length, allowed: 0, denied: 0, asked: 0, byUser: 0, safety: 0 } })

afterEach(() => {
  setLangPref('en')
  document.body.innerHTML = ''
})

async function mount(data: PermissionAuditResponse) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  await act(async () => root.render(createElement(AuditPanel, { data, cwd: '/p', onRefresh() {} })))
  const click = (el: Element | null) => act(async () => void (el as HTMLElement).click())
  return { box, click, unmount: () => act(async () => root.unmount()) }
}

describe('audit panel: safety-check rows (BL-224)', () => {
  it('counts and filters safety checks; the filter only shows when there is one', () => {
    expect(auditCounts(log).safety).toBe(4)
    expect(filterAudit(log, 'safety').map((x) => x.toolCallId)).toEqual(['5', '4', '2', '1'])
    expect(visibleFilters(auditCounts(log)).map((f) => f.id)).toEqual(['all', 'denied', 'asked', 'auto', 'safety'])
    expect(visibleFilters(auditCounts([log[2]!])).map((f) => f.id)).toEqual(['all', 'denied', 'asked', 'auto'])
  })
  it('an "always" on a safety check that added no rule reads as once; real always rules are unchanged', () => {
    expect(log.map(whoLabel)).toEqual(['You · denied', 'You · once', 'You · always', 'You · once', 'Permission mode'])
    expect(whoLabel(e({ answer: 'always', safety: true, rule: 'Bash(x*)' }))).toBe('You · always')
  })
  it('explains what a safety check is, by how it ended', () => {
    expect(safetyNote(log[2]!)).toBeUndefined()
    expect(safetyNote(log[1]!)).toMatch(/^Built-in safety check: asked every time, even in Auto/)
    expect(safetyNote(log[4]!)).toBe('Built-in safety check: refused without asking (Permission mode).')
    expect(safetyNote(e({ by: 'rule', safety: true }))).toBe('Built-in safety check, let through by Settings rule.')
  })
  it('renders the tag, header count, filter and note (en)', async () => {
    const { box, click, unmount } = await mount(resp(log))
    const rows = [...box.querySelectorAll('.audit-row')]
    expect(rows).toHaveLength(5)
    // newest first: 5, 4, 3, 2, 1 — every one but npm test is tagged on the closed row
    expect(rows.map((r) => !!r.querySelector('.audit-safety-tag'))).toEqual([true, true, false, true, true])
    expect(rows.map((r) => r.classList.contains('safety'))).toEqual([true, true, false, true, true])
    expect(rows[0]!.querySelector('.audit-icon-badge')).not.toBeNull()
    expect(rows[2]!.querySelector('.audit-icon-badge')).toBeNull()
    expect(rows[0]!.querySelector('.audit-safety-tag')!.textContent).toBe(' Safety check')
    expect(box.querySelector('.audit-safety-count')!.textContent).toBe(' · 4 safety checks')
    // BL-227: the header counts what is in view (the rows), not the server's summary
    expect(box.querySelector('.audit-sum')!.textContent).toBe('5 decisions · 2 denied · 4 asked you · 4 safety checks')
    const f = box.querySelector('.audit-filter[data-filter="safety"]')!
    expect(f.textContent).toBe('Safety4')
    await click(f)
    expect(box.querySelectorAll('.audit-row')).toHaveLength(4)
    expect(box.querySelector('[data-testid="audit-safety-note"]')).toBeNull()
    await click(box.querySelector('.audit-row .audit-head'))
    expect(box.querySelector('[data-testid="audit-safety-note"]')!.textContent).toBe('Built-in safety check: refused without asking (Permission mode).')
    await unmount()
  })
  it('no safety checks: no tag, no count, no filter', async () => {
    const { box, unmount } = await mount(resp([log[2]!]))
    expect(box.querySelector('.audit-safety-tag, .audit-safety-count, .audit-filter[data-filter="safety"]')).toBeNull()
    await unmount()
  })
  it('reads in Chinese', async () => {
    setLangPref('zh-CN')
    const { box, click, unmount } = await mount(resp(log))
    expect(box.querySelector('.audit-safety-tag')!.textContent).toBe(' 安全检查')
    expect(box.querySelector('.audit-safety-count')!.textContent).toBe(' · 4 项安全检查')
    expect(box.querySelector('.audit-filter[data-filter="safety"]')!.textContent).toBe('安全4')
    await click(box.querySelectorAll('.audit-row .audit-head')[3]!) // rm -rf build, asked
    expect(box.querySelector('[data-testid="audit-safety-note"]')!.textContent).toBe('内置安全检查：每次都会询问，自动模式也一样。规则关不掉这项检查，所以没有“始终允许”。')
    expect(whoLabel(log[3]!)).toBe('你 · 允许一次')
    for (const k of ['Built-in safety check: refused without asking ({who}).', 'Built-in safety check, let through by {who}.', 'Built-in safety checks: asked every time, even in Auto; rules can’t turn them off', '{n} safety check', '{n} safety checks']) expect((zh as Record<string, string>)[k], k).toBeTruthy()
    await unmount()
  })
  it('styles: warn colours from theme tokens, forced-colors border', () => {
    const css = read('../src/renderer/src/styles.css')
    for (const sel of ['.audit-safety-tag {', '.audit-icon-badge {', '.audit-safety-note {', ".audit-filter[data-filter='safety'] svg {"]) expect(css, sel).toContain(sel)
    const block = css.slice(css.indexOf('.audit-safety-tag {'), css.indexOf('}', css.indexOf('.audit-safety-tag {')))
    expect(block).toContain('var(--warn)')
    expect(block).not.toMatch(/#[0-9a-f]{3,6}/i)
  })
})
