// @vitest-environment jsdom
import type { AgentClient, ToolItem } from '@ode/client'
import type { SplitTaskState } from '@ode/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { InspectFold } from '../src/renderer/src/lib/fold-inspector'
import { activeWave } from '../src/renderer/src/lib/split-waves'
import { FoldWaveLeaf } from '../src/renderer/src/ui/FoldWaveLeaf'
import { WorkCheckpoint } from '../src/renderer/src/ui/WorkCheckpoint'
import { FoldDispatch } from '../src/renderer/src/ui/FoldDispatch'
import { FoldInspector } from '../src/renderer/src/ui/FoldInspector'
import { WorkTeamCard } from '../src/renderer/src/ui/WorkTeam'
import { InterruptedBar } from '../src/renderer/src/ui/InterruptedBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLElement
let root: Root
const client = {
  roles: async () => ({ roles: ['analyst', 'challenger', 'verifier'].map(name => ({ name, source: 'builtin' })) }),
} as unknown as AgentClient
const onOpen = vi.fn()
const pick = vi.fn()
const onChange = vi.fn()
const props = { client, work: true, model: 'openai/test', cwd: '/folder', profile: 'work' as const,
  onProfile: vi.fn(), onReady: vi.fn(), onClose: vi.fn(), onModels: vi.fn() }
const options = { long: { checked: true, onChange }, research: { checked: true, onChange },
  resume: { checked: true, title: '上次材料', onChange }, history: { sid: 'chat', onChange } }
const find = (name: string) => host.querySelector<HTMLButtonElement>('[data-testid="' + name + '"]')!
const entry = (verdict: string) => host.querySelector<HTMLButtonElement>('[data-testid=council-entry][data-verdict="' + verdict + '"]')!
const click = async (node: HTMLElement) => act(async () => node.click())
const task = (id: string, patch: Partial<SplitTaskState>): SplitTaskState => ({
  id, description: '成员 ' + id, status: 'done', workKind: 'review', tests: 'not-run', prompt: 'hidden-prompt', ...patch,
})
const tasks = [
  task('1', { workKind: 'table', sourceRefs: ['报价.csv'] }),
  task('2', { council: 'propose', verdict: 'support', report: '第一份报价最低', sourceRefs: ['报价.csv'] }),
  task('3', { council: 'challenge', verdict: 'object', objection: 1, report: '#1 忽略运费', sourceRefs: ['成本/报价.csv'] }),
  task('4', { council: 'resolve', verdict: 'resolved', report: '复查运费栏，含运费后第二份最低' }),
  task('5', { council: 'audit', verdict: 'revise', report: '请说明运费', superseded: true,
    draft: { title: '报价', summary: '采用第二份', digest: 'hash-before' } }),
  task('6', { council: 'audit', verdict: 'accept', report: '金额准确',
    draft: { title: '报价', summary: '第二份免运费', digest: 'hash-after' } }),
]
const item: ToolItem = { kind: 'tool', id: 'work', name: 'WorkTeam', status: 'running', input: { mode: 'council' }, parallel: tasks }

beforeEach(() => {
  vi.clearAllMocks()
  setLangPref('zh-CN')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
})

function show(team: ToolItem, other?: ToolItem) {
  return act(async () => root.render(h(InspectFold.Provider, { value: pick },
    h(WorkTeamCard, { item: team, items: other ? [team, other] : [team], rows: [], onOpen }))))
}

describe('general task modes', () => {
  it('limits selection to supported general tasks and omits incompatible controls in Quick', async () => {
    await act(async () => root.render(h(FoldDispatch, props)))
    expect(find('work-mode-standard')).toBeNull()
    await act(async () => root.render(h(FoldDispatch, { ...props, profile: 'brief', mode: { onChange } })))
    expect(find('work-mode-quick')).toBeNull()
    await act(async () => root.render(h(FoldDispatch, { ...props, ...options, mode: { onChange } })))
    expect(find('work-mode-standard').getAttribute('aria-pressed')).toBe('true')
    await click(find('work-mode-quick'))
    expect(onChange).toHaveBeenLastCalledWith('quick')
    await act(async () => root.render(h(FoldDispatch, { ...props, ...options, mode: { choice: 'quick', onChange } })))
    expect(find('work-quick-hint').textContent).toContain('不单独复核')
    expect(host.querySelectorAll('.fd-stage')).toHaveLength(2)
    expect(host.querySelector('.fd-options input')).toBeNull()
    expect(host.textContent).not.toContain('上次材料')
    await click(find('work-mode-council'))
    expect(onChange).toHaveBeenLastCalledWith('council')
    await act(async () => root.render(h(FoldDispatch, { ...props, ...options, mode: { choice: 'council', onChange } })))
    expect(find('work-council-hint').textContent).toContain('不会自动恢复')
    expect(find('work-long')).toBeTruthy()
    expect(host.querySelector('[aria-label=并行]')).toBeTruthy()
    await click(find('work-mode-standard'))
    expect(onChange).toHaveBeenLastCalledWith(undefined)
    await act(async () => root.render(h(FoldDispatch, { ...props, locked: true, mode: { choice: 'council', onChange } })))
    expect(find('work-mode-standard').disabled).toBe(true)
  })
  it('marks Quick results explicitly, including restored receipts with no call input', async () => {
    await show({ ...item, input: {}, parallel: [], status: 'done',
      output: JSON.stringify({ workId: item.id, status: 'done', mode: 'quick', tasks: tasks.slice(0, 1) }) })
    expect(find('work-mode-badge').textContent).toBe('速查')
    expect(find('work-quick-note').textContent).toContain('未复核')
    expect(find('work-council')).toBeNull()
    await show({ ...item, input: {}, parallel: [], status: 'done',
      output: JSON.stringify({ workId: 'different', status: 'done', mode: 'quick', tasks: [] }) })
    expect(find('work-mode-badge')).toBeNull()
  })
  it('shows each decision, independent evidence, draft and revision in order with direct member inspection', async () => {
    await show(item)
    expect(find('work-mode-badge').textContent).toBe('会审')
    expect(find('work-council').querySelectorAll('[data-testid=council-entry]')).toHaveLength(5)
    expect(entry('object').textContent).toContain('忽略运费')
    expect(entry('object').textContent).toContain('报价.csv')
    expect(entry('resolved').textContent).toContain('异议已解决')
    expect(entry('revise').textContent).toMatch(/退回修订.*初稿.*采用第二份/)
    expect(entry('accept').textContent).toMatch(/通过.*修订稿.*第二份免运费/)
    expect(host.textContent).not.toMatch(/hidden-prompt|hash-after/)
    await click(entry('object'))
    expect(pick).toHaveBeenCalledWith({ team: 'work', task: '3' })
    await act(async () => root.render(h(FoldInspector, {
      sid: 'chat', client, onAgent: onOpen, onBack: vi.fn(), rows: [], items: [item], member: { team: item.id, task: '3' },
    })))
    expect(find('fi-verdict').textContent).toMatch(/质疑.*提出异议.*成本\/报价.csv/)
    expect(find('fi-report').textContent).toContain('忽略运费')
  })
  it('does not infer approval from a pending, superseded, restricted or mismatched review', async () => {
    const audit = tasks.at(-1)!
    for (const state of [{ status: 'running' as const }, { superseded: true }, { verdict: undefined, report: '[ACCEPT] approved' }]) {
      await show({ ...item, parallel: [{ ...audit, ...state }] })
      expect(entry('accept')).toBeNull()
    }
    await show(item, { kind: 'tool', id: '6', name: 'Task', status: 'denied', input: {} })
    expect(entry('accept')).toBeNull()
    expect(host.textContent).not.toMatch(/第二份免运费|金额准确/)
    await show({ ...item, status: 'done', output: JSON.stringify({ workId: 'other', status: 'done', tasks }) })
    expect(find('council-entry')).toBeNull()
  })
  it('keeps the live leaf and resumable checkpoint consistent with the recorded mode and verdict', async () => {
    const team = { ...item, parallel: tasks.slice(0, 5).map((t, i) => ({ ...t, wave: i + 1 })) }
    await act(async () => root.render(h(FoldWaveLeaf, { team: activeWave([team])!, items: [team], rows: [], onOpen })))
    expect(host.querySelector('[data-verdict=revise]')?.textContent).toContain('退回修订')
    expect(host.querySelector('.fr-open')?.textContent).toContain('修订草案')
    const point = { workId: 'call_work', sessionId: 'chat', version: 1 as const, title: '报价', stage: 'delivery' as const, completed: 2, total: 2 }
    for (const mode of ['quick', 'council'] as const) {
      await act(async () => root.render(h(WorkCheckpoint, { point: { ...point, mode }, locked: false, onContinue: onOpen })))
      expect(find('work-checkpoint').textContent).toContain(mode === 'quick' ? '速查' : '会审')
    }
  })
  it('keeps interrupted actions visible and disables duplicate submissions until acknowledgement', async () => {
    await act(async () => root.render(h(InterruptedBar, { info: { cause: 'crash', step: 2, phase: 'tools', pending: [] },
      pending: true, onContinue: onOpen, onDismiss: onOpen })))
    expect(find('interrupted-bar').getAttribute('aria-busy')).toBe('true')
    expect(find('interrupted-continue').disabled).toBe(true)
    expect(find('interrupted-dismiss').disabled).toBe(true)
  })
})
