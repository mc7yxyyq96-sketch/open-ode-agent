// @vitest-environment jsdom
import type { AgentClient, ToolItem } from '@ode/client'
import type { SplitTaskState, WorkBaseline, WorkInsight } from '@ode/core'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { displayResult, displayTarget } from '../src/renderer/src/lib/fold-canvas'
import { workApproval, workFile } from '../src/renderer/src/lib/work-team'
import { FoldInspector } from '../src/renderer/src/ui/FoldInspector'
import { GenericApproval } from '../src/renderer/src/ui/Tool'
import { WorkLibrary } from '../src/renderer/src/ui/WorkLibrary'
import { WorkTeamCard } from '../src/renderer/src/ui/WorkTeam'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const sample = { path: '子目录/返工.csv', operation: 'sum' as const, digest: 'a'.repeat(64), value: '费用', groupBy: '车间' }
const current: WorkBaseline = { ...sample, id: 'new', sessionId: 'here', workId: 'call_data', sampleIndex: 0,
  sourceTitle: '返工记录', revision: 'v1', updatedAt: '2026-12-15T00:00:00Z', groups: 2, status: 'candidate' }
const old: WorkBaseline = { ...current, id: 'old', status: 'active', sourceTitle: '旧记录', sessionId: 'there', revision: 'v0' }
const insight: WorkInsight = {
  path: sample.path, groupBy: sample.groupBy, metric: 'sum(费用)', beforeDigest: 'b'.repeat(64), digest: sample.digest, verified: true,
  rows: [{ key: '一组', before: '10000000000000000.05', after: '10000000000000000.15', delta: .1 },
    { key: '二组', before: 18, after: 0, delta: -18 },
    { key: '三组', before: null, after: 0, delta: null },
    { key: '四组', before: 0, after: null, delta: null }, { key: '五组', before: 12, after: 12, delta: 0 }],
}
const receipt = { status: 'done', tasks: [], sessionId: 'here', workId: 'call_data', samples: [{ ...sample, values: [['一组', 42], ['二组', 13]] }], insights: [insight] }
const call: ToolItem = { kind: 'tool', name: 'WorkTeam', id: 'call_data', input: {}, status: 'done', output: JSON.stringify(receipt) }
const task: SplitTaskState = { id: 'verify', workKind: 'table', description: '重算', status: 'running', tests: 'not-run', insight: { ...insight, verified: false } }
const live: ToolItem = { ...call, status: 'running', output: undefined, parallel: [task] }
const workBaselines = vi.fn(), saveWorkBaseline = vi.fn(), onOpen = vi.fn(), onReviewBaseline = vi.fn()
const client = { workBaselines, saveWorkBaseline } as unknown as AgentClient
let host: HTMLDivElement, root: Root
beforeEach(() => {
  vi.resetAllMocks()
  setLangPref('zh-CN')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
  localStorage.clear()
})
const find = (id: string) => host.querySelector<HTMLButtonElement>('[data-testid=' + id + ']')
const click = async (id: string) => { await act(async () => find('work-baseline-' + id)!.click()) }
const render = async (item: ToolItem) => {
  await act(async () => root.render(createElement(WorkTeamCard, { item, items: [item], rows: [], client, onOpen, onReviewBaseline })))
}
const library = async (baselineWork?: string, item = call) => {
  await act(async () => root.render(createElement(WorkLibrary, { sid: 'here', client, cwd: '/project', canReuse: false, baselines: true,
    baselineWork, items: [item], onOpen, onClose: vi.fn(), onReuse: vi.fn() })))
}

it('shows a live comparison on both leaves without a child chat, then reports only verified changes', async () => {
  await render(live)
  expect(find('work-member')!.dataset.insight).toBe('true')
  expect(find('work-insight')!.textContent).toContain('复算中')
  expect(find('work-baseline-review')).toBeNull()
  await act(async () => root.render(createElement(FoldInspector, {
    client, sid: 'here', member: { team: call.id, task: task.id }, items: [live], rows: [], onAgent: vi.fn(), onBack: vi.fn(),
  })))
  expect(find('fi-insight')?.dataset.verified).toBe('false')
  expect(find('fi-chat')).toBeNull()
  expect(find('fi-insight-proof')?.textContent).toContain('已确认基线' + 'b'.repeat(12))
  expect(find('fi-insight-proof')?.textContent).toContain('本次原表' + 'a'.repeat(12))
  act(() => find('fi-insight-filter')!.click())
  expect(find('fi-insight')?.querySelectorAll('tbody tr')).toHaveLength(4)
  expect(find('fi-insight')?.textContent).not.toContain('五组')
  await render(call)
  expect(find('work-insight')?.textContent).toContain('4 组变化')
  expect(find('work-insight')?.textContent).toContain('已复算')
  const rows = Array.from(host.querySelectorAll('tbody tr'))
  expect(rows.map(tr => tr.getAttribute('data-direction'))).toEqual(['up', 'down', 'new', 'gone', 'flat'])
  expect(rows.map(tr => tr.lastChild?.textContent)).toEqual(['+0.1', '-18', '新增', '缺失', '0'])
  expect(rows[0]?.textContent).toContain('10000000000000000.15')
  await click('review')
  expect(onReviewBaseline).toHaveBeenCalledWith('call_data')
  const same = { ...insight, rows: insight.rows.slice(-1) }
  await render({ ...call, output: JSON.stringify({ ...receipt, insights: [same] }) })
  expect(find('work-insight')?.textContent).toContain('与基线一致')
  expect(find('work-insight')?.textContent).not.toContain('已复算')
})

it('hides restricted, mismatched, invalid and private controls', async () => {
  for (const item of [
    { ...call, output: JSON.stringify({ ...receipt, workId: 'other' }) },
    { ...call, permission: { requestId: 'req', decision: 'deny' as const } },
  ]) {
    await render(item)
    expect(find('work-insight')).toBeNull()
    expect(find('work-baseline-review')).toBeNull()
  }
  await render({ ...call, output: JSON.stringify({ ...receipt, privateWork: true, insights: [{ ...insight, rows: [{ before: 12 }] }] }) })
  expect(find('work-insight')).toBeNull()
  expect(find('work-baseline-review')).toBeNull()
})

it('confirms before replacing, retains only the selected revisions, and can remove a baseline', async () => {
  workBaselines.mockResolvedValue({ enabled: true, items: [old, current] })
  saveWorkBaseline.mockResolvedValueOnce({ enabled: true, items: [{ ...current, status: 'active', revision: 'v2' }] })
    .mockResolvedValueOnce({ enabled: true, items: [{ ...current, revision: 'v3' }] })
  await library('call_data')
  expect(find('work-baseline-preview')?.textContent).toContain('一组42')
  await click('save')
  expect(saveWorkBaseline).not.toHaveBeenCalled()
  expect(host.textContent).toContain('将替换当前基线 · 旧记录')
  await click('confirm')
  expect(saveWorkBaseline).toHaveBeenCalledWith('here', { action: 'save', id: 'new', revision: 'v1', replace: { id: 'old', revision: 'v0' } })
  expect(find('work-baseline-saved')).not.toBeNull()
  await click('forget')
  expect(saveWorkBaseline).toHaveBeenCalledTimes(1)
  await click('confirm')
  expect(saveWorkBaseline).toHaveBeenLastCalledWith('here', { action: 'delete', id: 'new', revision: 'v2' })
  expect(find('work-baseline-deleted')).not.toBeNull()
})

it('loads on demand, offers no local preview across chats, and reloads after a conflict', async () => {
  workBaselines.mockResolvedValueOnce({ enabled: true, items: [old] }).mockResolvedValueOnce({ enabled: false, items: [old] })
  saveWorkBaseline.mockRejectedValueOnce({ status: 409 })
  await library()
  expect(workBaselines).not.toHaveBeenCalled()
  await act(async () => find('work-library-baselines')!.click())
  expect(find('work-baseline-preview')).toBeNull()
  await click('origin')
  expect(onOpen).toHaveBeenCalledWith('there', 'call_data')
  await click('forget')
  await click('confirm')
  expect(find('work-baseline-confirm')).toBeNull()
  await click('reload')
  expect(host.textContent).toContain('经验学习')
  expect(host.textContent).not.toContain('旧记录')
})

it('does not fall back to an unrelated older baseline if the intended result disappeared', async () => {
  workBaselines.mockResolvedValueOnce({ enabled: true, items: [old] })
  await library('call_data')
  expect(host.textContent).toContain('这次结果不可用')
  expect(find('work-baseline-origin')).toBeNull()
  expect(find('work-baseline-forget')).toBeNull()
})

it('confirms only a safe PNG destination and renders PNG files from actual export receipts', async () => {
  const file = { path: '变化.png', format: 'png', bytes: 2749, digest: sample.digest }
  const ask: ToolItem = { ...call, name: 'OfficeGraphic', status: 'awaiting', input: { name: '变化' }, output: undefined,
    permission: { requestId: 'req', safety: true, reason: 'Confirm PNG export with Inkscape.' } }
  const html = renderToStaticMarkup(createElement(GenericApproval, { t: ask, onAnswer: vi.fn() }))
  expect(html).toContain('允许用 Inkscape 导出 PNG 图表吗')
  expect(html).toContain('变化.png')
  expect(html).not.toContain('Confirm PNG')
  expect(workApproval({ ...ask, input: { name: '../out' } }, false)).not.toContain('../out')
  expect(displayTarget(ask, [])).toBe(file.path)
  expect(displayResult({ ...ask, status: 'done', output: JSON.stringify({ files: [file] }) })).toBe(file.path)
  expect(workFile({ ...file, path: '变化.svg' })).toBe(false)
  await render({ ...call, output: JSON.stringify({ ...receipt, files: [file] }) })
  expect(find('work-artifact')?.dataset.format).toBe('png')
})
