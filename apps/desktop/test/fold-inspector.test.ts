// @vitest-environment jsdom
import type { AgentClient, ChatItem, ToolItem } from '@ode/client'
import type { SplitTaskState } from '@ode/core'
import type { SubagentTranscript } from '@ode/server'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { setFold } from '../src/renderer/src/lib/fold-mode'
import { InspectFold, SelectedFold, inspectMember, previewCalculation, storedSteps } from '../src/renderer/src/lib/fold-inspector'
import { activeWave } from '../src/renderer/src/lib/split-waves'
import { workApproval, workBrowserText, workMemberIds } from '../src/renderer/src/lib/work-team'
import { FoldTeam } from '../src/renderer/src/ui/FoldTeam'
import { FoldActivity } from '../src/renderer/src/ui/FoldActivity'
import { FoldInspector } from '../src/renderer/src/ui/FoldInspector'
import { FoldWaveLeaf } from '../src/renderer/src/ui/FoldWaveLeaf'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const base: SplitTaskState = { id: 't1', description: '核算运输费', wave: 1, workKind: 'table', status: 'running', tests: 'not-reported', prompt: 'internal request' }
const second: SplitTaskState = { ...base, id: 't2', description: '复核条件', wave: 2, workKind: 'review', from: ['t1'], status: 'queued' }
const team: ToolItem = { kind: 'tool', id: 'group', name: 'WorkTeam', input: {}, status: 'running', parallel: [base, second] }
const doc: ToolItem = { kind: 'tool', id: 'd', name: 'Read', status: 'done', input: { file_path: 'etc/运输.txt' }, output: '1 仅配送上海' }
const url = 'https://example.com/shipping'
const detail = 'HTML 表 1 · 整批运费'
const calculation = { path: url, rows: 2, columns: ['厂商', 'sum(费用)'], values: [['云川', 320]], detail, summary: detail + ' · sum(费用) · 按 厂商 分组' }
const data = { pageId: 'internal-page-id', links: ['hidden-link'], url, calculation, lines: ['<script>不运行</script>', '单次配送'] }
const browser: ToolItem = { kind: 'tool', id: 'b', name: 'BrowserFollow', status: 'done', input: {}, output: JSON.stringify(data) }
const member = { team: team.id, task: base.id }
const rows = [base, second].map(t => ({ id: t.id + '-child', role: 'analyst', toolCallId: t.id, description: t.description, steps: 0, state: 'done' as const }))
const worker = (...items: ToolItem[]): ToolItem => ({
  kind: 'tool', id: base.id, name: 'Task', status: 'running', input: { prompt: 'private prompt' },
  agent: { id: rows[0]!.id, role: 'analyst', description: base.description, status: 'running', startedAt: 1, items },
})
function transcript(i: number, output: string): SubagentTranscript {
  const row = rows[i]!
  return {
    agent: { ...row, model: 'example', createdAt: '', updatedAt: '', status: 'done' },
    messages: [
      { role: 'user', content: 'internal request' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'k1', toolName: 'Read', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'k1', toolName: 'Read', output: { type: 'text', value: output } }] },
      { role: 'user', content: 'next assignment' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'k2', toolName: 'Bash', input: { command: 'unrelated' } }] },
    ],
  }
}
const pick = vi.fn(), onAgent = vi.fn(), onBack = vi.fn(), agentTranscript = vi.fn()
const client = { agentTranscript } as unknown as AgentClient
let host: HTMLDivElement, root: Root
const find = (s: string) => host.querySelector<HTMLElement>(s)!
async function render(items: ChatItem[], task = base.id) {
  await act(async () => root.render(h(InspectFold.Provider, { value: pick }, h(FoldInspector,
    { sid: 'parent', client, member: { ...member, task }, items, rows, onAgent, onBack }))))
}
beforeEach(() => {
  vi.resetAllMocks()
  setLangPref('zh-CN')
  setFold(true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setFold(false)
  setLangPref('en')
})

describe('member canvas', () => {
  it('pins earlier calls across deltas and follows the latest again without opening a second transcript', async () => {
    await render([team, worker(doc, { ...browser, status: 'running', output: undefined })])
    expect(find('[data-tool=BrowserFollow]').getAttribute('aria-expanded')).toBe('true')
    await act(async () => find('[data-tool=Read]').click())
    await render([team, worker(doc, browser)])
    expect(host.textContent).toContain('仅配送上海')
    expect(host.textContent).not.toContain('云川')
    await act(async () => find('[data-testid=fi-follow]').click())
    expect(host.textContent).toContain('费用合计')
    expect(host.textContent!.split('整批运费')).toHaveLength(2)
    expect(find('table').textContent).toContain('云川320')
    expect(find('[data-testid=fi-source]').hasAttribute('open')).toBe(false)
    expect(find('[data-testid=fi-source]').textContent).toContain('单次配送')
    expect(host.querySelector('script, a, .wt-peek')).toBeNull()
    expect(host.innerHTML).not.toMatch(/internal-page-id|hidden-link|internal request|private prompt/)
    expect(agentTranscript).not.toHaveBeenCalled()
    await act(async () => find('[data-testid=fi-chat]').click())
    expect(onAgent).toHaveBeenCalledWith('t1-child')
    await act(async () => find('[data-testid=fi-back]').click())
    expect(onBack).toHaveBeenCalledOnce()
  })
  it('links exact upstream and downstream members, including keyboard navigation and the active left leaf', async () => {
    await render([team, worker(doc)])
    await act(async () => find('.fi-route button').click())
    expect(pick).toHaveBeenCalledWith({ team: team.id, task: second.id })
    await render([team, worker(doc)], second.id)
    expect(document.activeElement).toBe(find('[aria-pressed=true]'))
    await act(async () => find('[aria-pressed=true]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    expect(pick).toHaveBeenLastCalledWith(member)
    await act(async () => root.render(h(SelectedFold.Provider, { value: member },
      h(InspectFold.Provider, { value: pick }, h(FoldWaveLeaf, { team: activeWave([team])!, rows, items: [team], onOpen: onAgent })))))
    expect(find('.sw-archive [aria-current=true]').textContent).toContain(base.description)
    await act(async () => find('.sw-current button').click())
    expect(pick).toHaveBeenLastCalledWith({ team: team.id, task: second.id })
    expect(onAgent).not.toHaveBeenCalled()
  })
  it('excludes hidden arguments, file labels and payloads while awaiting permission or when redacted', async () => {
    const pending: ToolItem = { ...doc, status: 'awaiting' }
    const sensitive: ToolItem = { ...browser, permission: { requestId: 'id', reason: 'review', draft: {} } as ToolItem['permission'] }
    await render([team, worker(pending, sensitive)])
    expect(host.textContent).toContain('等待授权')
    expect(host.innerHTML).not.toMatch(/仅配送|运输\.txt|云川|example\.com/)
    await act(async () => find('[data-tool=BrowserFollow]').click())
    expect(host.querySelector('[data-testid=fi-preview]')).toBeNull()
    expect(previewCalculation(sensitive)).toBeUndefined()
    expect(previewCalculation({ ...browser, status: 'denied' })).toBeUndefined()
  })
  it('keeps browser evidence text-only, scoped to the source, and keeps the full approval preview', () => {
    const local = { ...browser, name: 'BrowserInspect', input: { file_path: '物流.html' }, output: JSON.stringify({
      lines: ['货期'], calculation: { ...calculation, path: '物流.html' },
    }) }
    expect(workBrowserText(local)).toBe('货期')
    expect(previewCalculation(local)?.path).toBe('物流.html')
    expect(previewCalculation({ ...local, input: { file_path: '其他.html' } })).toBeUndefined()
    const invalid = { ...browser, output: JSON.stringify({ ...data, url: url + '?token=123' }) }
    expect(workBrowserText(invalid)).toBe('')
    expect(previewCalculation(invalid)).toBeUndefined()
    const preview = url + '\n展开「报价」\n表 1 · sum(费用)'
    expect(workApproval({ ...browser, preview }, true)).toContain(preview)
  })
  it('rejects ambiguous, foreign or denied tasks instead of joining by position or description', () => {
    expect(inspectMember([team, worker(doc)], rows, member)?.child).toBe('t1-child')
    expect(inspectMember([team, worker(doc), worker(doc)], rows, member)).toBeUndefined()
    expect(inspectMember([team, { kind: 'user', id: 'next', text: '下一个' }, worker(doc)], rows, member)).toBeUndefined()
    expect(inspectMember([{ ...team, parallel: [base, base] }], rows, member)).toBeUndefined()
    expect(inspectMember([{ ...team, output: '{"sessionId":"other"}' }], rows, member, 'parent')).toBeUndefined()
    expect(inspectMember([team, { ...worker(doc), status: 'denied' }], rows, member)?.child).toBeUndefined()
    expect(inspectMember([team], [{ ...rows[0]!, parentAgentId: 'another' }], member)?.child).toBeUndefined()
  })
  it('keeps first-run calls only and ignores a stale response after switching members', async () => {
    const historical: ToolItem = { ...team, status: 'done', parallel: [base, second].map(t => ({ ...t, status: 'done' })) }
    let resolve!: (data: SubagentTranscript) => void
    agentTranscript.mockImplementationOnce(() => new Promise(r => { resolve = r })).mockResolvedValueOnce(transcript(1, '本次结果'))
    await render([historical])
    expect(agentTranscript).toHaveBeenCalledWith('parent', 't1-child')
    await render([historical], second.id)
    await act(async () => resolve(transcript(0, '之前的结果')))
    expect(host.textContent).toContain('本次结果')
    expect(host.innerHTML).not.toMatch(/之前的结果|internal request|unrelated/)
    expect(storedSteps(transcript(1, ''), 't1-child', 't1')).toBeUndefined()
    expect(storedSteps(transcript(1, ''), 't2-child', 't1')).toBeUndefined()
  })
  it('opens isolated programming tasks from either activity or a fold and keeps their actual patch', async () => {
    const task = { ...base, wave: undefined, diff: '+const value = 2', workKind: undefined }
    const split: ToolItem = { ...team, name: 'Split', parallel: [task] }
    await act(async () => root.render(h(InspectFold.Provider, { value: pick },
      h(FoldTeam, { rows, items: [split, worker(doc)], onOpen: onAgent, onAll: vi.fn() }),
      h(FoldActivity, { calls: [split], files: [], follow: true, onAgent, onImages: vi.fn(), onFile: vi.fn() }))))
    await act(async () => find('[data-agent-id=t1-child]').click())
    await act(async () => find('.fc-links button').click())
    expect(pick).toHaveBeenCalledTimes(2)
    expect(pick).toHaveBeenCalledWith(member)
    await act(async () => find('[data-agent-id=t2-child]').click())
    expect(onAgent).toHaveBeenCalledWith('t2-child')
    await render([split, worker(doc)])
    expect(find('.fi-diff pre').textContent).toBe(task.diff)
  })
  it('shows a superseded failure and links its recalculation without blocking round seven', async () => {
    const initial: SplitTaskState = { ...base, status: 'failed', superseded: true, error: '列名与表头不一致' }
    const retry: SplitTaskState = { ...second, status: 'done', from: [], recoveredFrom: initial.id, report: '费用共 180 元', wave: 7 }
    const finished: ToolItem = { ...team, status: 'done', parallel: [initial, retry] }
    agentTranscript.mockRejectedValue(new Error('missing'))
    const failed: ToolItem = { ...worker(doc), status: 'error', output: initial.error, isError: true }
    expect(workMemberIds([finished, failed], rows).has(initial.id)).toBe(true)
    expect(workMemberIds([finished, { ...failed, output: 'other' }], rows).size).toBe(0)
    expect(workMemberIds([finished, failed], [{ ...rows[0]!, followUps: 1 }]).size).toBe(0)
    expect(workMemberIds([{ ...finished, parallel: [initial] }, failed], rows).size).toBe(0)
    expect(activeWave([finished])).toMatchObject({ wave: 7, blocked: false })
    await render([finished], second.id)
    expect(host.textContent).toContain('原始操作记录已不可用')
    expect(host.textContent).toContain('费用共 180 元')
    await act(async () => find('.fi-route button').click())
    expect(pick).toHaveBeenCalledWith(member)
    await render([finished])
    expect(host.textContent).toContain('此结果已被替换')
  })
})
