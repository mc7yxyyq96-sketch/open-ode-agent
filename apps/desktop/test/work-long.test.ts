// @vitest-environment jsdom
import type { AgentClient, ToolItem } from '@ode/client'
import type { SplitTaskState, WorkCheckpoint as Point } from '@ode/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { InspectFold, SelectedFold, inspectMember } from '../src/renderer/src/lib/fold-inspector'
import { activeWave } from '../src/renderer/src/lib/split-waves'
import { workReceipt } from '../src/renderer/src/lib/work-team'
import { extendedRun, roster } from '../src/renderer/src/lib/work-long'
import { FoldDispatch } from '../src/renderer/src/ui/FoldDispatch'
import { FoldInspector } from '../src/renderer/src/ui/FoldInspector'
import { FoldWaveLeaf } from '../src/renderer/src/ui/FoldWaveLeaf'
import { WorkBackground } from '../src/renderer/src/ui/WorkBackground'
import { WorkCheckpoint, currentCheckpoint } from '../src/renderer/src/ui/WorkCheckpoint'
import { WorkTeamCard } from '../src/renderer/src/ui/WorkTeam'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLElement
let root: Root
const onOpen = vi.fn()
const onChange = vi.fn()
const client = {
  roles: async () => ({ roles: ['analyst', 'challenger', 'verifier'].map(name => ({ name, source: 'builtin' })) }),
  workBackground: vi.fn(),
} as unknown as AgentClient
const member = (n: number, wave: number, status: SplitTaskState['status'] = 'done'): SplitTaskState => ({
  id: 'task' + n, description: '工序 ' + n, wave, workKind: 'table', status, tests: 'not-run',
  long: true, concurrency: 2, prompt: 'hidden instruction',
})
const past = Array.from({ length: 11 }, (_, n) => member(n, Math.ceil((n + 1) / 2)))
const current = [{ ...member(11, 7, 'running'), from: ['task1', 'task10'], transientRetries: 1 }, member(12, 7, 'running'), member(13, 7, 'queued')]
const team: ToolItem = {
  kind: 'tool', id: 'call_work', name: 'WorkTeam', status: 'running', input: { long: true, recoveries: 1, retry: 'call_old' },
  parallel: [...past, ...current],
}
const awaiting = [{ id: 'child', role: 'analyst', description: '工序 12', toolCallId: 'task12', state: 'awaiting' as const, steps: 0 }]
const point: Point = {
  version: 1, workId: team.id, sessionId: 'chat', title: '验收任务', stage: 'review', completed: 13,
  total: 16, long: true, recoveries: 1,
}
const find = (testId: string) => host.querySelector<HTMLButtonElement>('[data-testid="' + testId + '"]')!
const click = async (node: HTMLElement) => act(async () => node.click())
const pick = vi.fn()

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
})

function showWave(item: ToolItem, task = '') {
  return act(async () => root.render(h(SelectedFold.Provider, { value: { team: item.id, task } },
    h(InspectFold.Provider, { value: pick },
      h(FoldWaveLeaf, { team: activeWave([item])!, items: [item], rows: awaiting, onOpen })))))
}

describe('opt-in extended runs', () => {
  it('only offers the one-turn option in supported general mode, and tells a private turn about manual recovery', async () => {
    const props = { client, work: true, model: 'openai/test', cwd: '/folder', profile: 'work' as const,
      onProfile: vi.fn(), onReady: vi.fn(), onClose: vi.fn(), onModels: vi.fn() }
    const long = { checked: false, onChange }
    await act(async () => root.render(h(FoldDispatch, props)))
    expect(find('work-long')).toBeNull()
    await act(async () => root.render(h(FoldDispatch, { ...props, profile: 'brief', long })))
    expect(find('work-long')).toBeNull()
    await act(async () => root.render(h(FoldDispatch, { ...props, long })))
    expect((find('work-long') as unknown as HTMLInputElement).checked).toBe(false)
    expect(find('work-long-hint')).toBeNull()
    await click(find('work-long'))
    expect(onChange).toHaveBeenCalledWith(true)
    await act(async () => root.render(h(FoldDispatch, { ...props, locked: true, long: { checked: true, onChange } })))
    expect(find('work-long').disabled).toBe(true)
    expect(find('work-long-hint').textContent).toMatch(/3 人并行.*16 项.*自动恢复一次.*确认/)
    await act(async () => root.render(h(FoldDispatch, { ...props, long: { checked: true, onChange, manual: true } })))
    expect(find('work-long-hint').textContent).toContain('不会在重启后自动恢复')
    setLangPref('en')
    await act(async () => root.render(h(FoldDispatch, { ...props, long: { checked: true, onChange }, research: { checked: true, onChange } })))
    expect(find('work-long-hint').textContent).toContain('won’t resume automatically')
  })

  it('counts occupied, awaiting and queued slots separately and resizes over real worker transitions', async () => {
    await showWave(team)
    const data = () => find('fold-roster').dataset
    expect(data()).toMatchObject({ concurrency: '2', running: '1', queued: '1', awaiting: '1', finished: '0' })
    expect(host.querySelector('.sw-current [data-member="14"]')?.textContent).toContain('排队中')
    expect(roster(current, awaiting, true)).toMatchObject({ paused: 1, running: 0, queued: 1, awaiting: 1 })
    const done = current.map(t => ({ ...t, status: 'done' as const }))
    await showWave({ ...team, parallel: [...past, ...done] })
    expect(data()).toMatchObject({ running: '0', queued: '0', awaiting: '0', finished: '3' })
    const next = { ...member(14, 8, 'running'), from: ['task13'], concurrency: 1 }
    await showWave({ ...team, parallel: [...past, ...done, next] })
    expect(data()).toMatchObject({ round: '8', concurrency: '1', running: '1', queued: '0', awaiting: '0', finished: '0' })
    expect(host.querySelectorAll('.sw-current button')).toHaveLength(1)
    expect(host.querySelectorAll('.fc-flow path')).toHaveLength(1)
    expect(host.textContent).not.toContain('hidden instruction')
  })

  it('pages earlier tasks with live upstream links and follows cross-panel selections by task id', async () => {
    await showWave(team)
    const older = () => host.querySelectorAll('.sw-archive .fr-member')
    expect(older()).toHaveLength(4)
    expect(older()[0]?.getAttribute('data-member')).toBe('08')
    expect(find('fold-later').disabled).toBe(true)
    expect(host.querySelectorAll('.fc-flow path')).toHaveLength(1)
    await click(find('fold-earlier'))
    expect(older()[0]?.getAttribute('data-member')).toBe('04')
    expect(host.querySelectorAll('.fc-flow path')).toHaveLength(0)
    await click(find('fold-earlier'))
    expect(older()).toHaveLength(3)
    expect(find('fold-earlier').disabled).toBe(true)
    expect(host.querySelectorAll('.fc-flow path')).toHaveLength(1)
    await click(older()[1] as HTMLElement)
    expect(pick).toHaveBeenCalledWith({ team: team.id, task: 'task1' })
    await showWave(team, 'task7')
    expect(older()[0]?.getAttribute('aria-current')).toBe('true')
    await showWave(team, 'task5')
    expect(older()[2]?.getAttribute('aria-current')).toBe('true')
  })

  it('restores a 16-member receipt from a short stream, with the exact saved retry and recovery counts', async () => {
    const tasks = [...past, ...current.map(t => ({ ...t, status: 'done' as const })), member(14, 8), member(15, 9)]
    const saved: ToolItem = { ...team, status: 'done', parallel: [past[0]!], input: {},
      output: JSON.stringify({ workId: team.id, tasks, status: 'done', long: true, recoveries: 1, transientRetries: 2 }) }
    const inspect = (item: ToolItem) => inspectMember([item], [], { team: item.id, task: 'task15' })
    expect(inspect(saved)?.task.wave).toBe(9)
    expect(activeWave([saved])?.wave).toBe(9)
    expect(inspect({ ...team, parallel: [...tasks, member(16, 10)] })).toBeUndefined()
    expect(inspect({ ...team, input: {}, parallel: tasks.map(t => ({ ...t, long: undefined })) })).toBeUndefined()
    await act(async () => root.render(h(InspectFold.Provider, { value: pick },
      h(WorkTeamCard, { item: saved, items: [saved], rows: [], onOpen }))))
    expect(find('work-transient-retries').textContent).toContain('2 次')
    expect(find('work-auto-recovered').textContent).toContain('1 次')
    expect(host.querySelectorAll('[data-testid=work-long-history] [data-testid=work-member]')).toHaveLength(15)
    await click(find('work-long-history').querySelector('summary')!)
    expect(find('work-long-history').hasAttribute('open')).toBe(true)
    await click(find('work-long-history').querySelectorAll('button')[0]!)
    expect(pick).toHaveBeenCalledWith({ team: team.id, task: 'task0' })
    expect(extendedRun({ ...saved, status: 'denied' }, tasks)).toBeUndefined()
    expect(extendedRun({ ...saved, id: 'other' }, tasks)).toBeUndefined()
  })

  it('shows worker-specific retries and capacity on the focused member, not other members', async () => {
    const show = (task: string) => act(async () => root.render(h(FoldInspector, {
      sid: 'chat', client, onAgent: onOpen, onBack: vi.fn(), rows: [], items: [team], member: { team: team.id, task },
    })))
    await show('task11')
    expect(find('fi-concurrency').textContent).toContain('上限 2 人')
    expect(find('fi-transient-retries').textContent).toContain('1 次')
    await show('task13')
    expect(find('fi-transient-retries')).toBeNull()
    expect(host.textContent).toContain('等待成员开始执行')
  })

  it('keeps the original 8-task limit and accepts manual recovery for an opted-in 16-task checkpoint', async () => {
    expect(currentCheckpoint('chat', [], { ...point, total: 8, completed: 7, long: undefined })).toBeDefined()
    expect(currentCheckpoint('chat', [], { ...point, total: 9, completed: 8, long: undefined })).toBeUndefined()
    expect(currentCheckpoint('chat', [], { ...point, total: 17 })).toBeUndefined()
    expect(currentCheckpoint('chat', [], point)).toEqual(point)
    await act(async () => root.render(h(WorkCheckpoint, { point, locked: false, onContinue: onOpen })))
    expect(host.textContent).toContain('13/16')
    expect(host.textContent).toContain('请手动继续')
    await click(find('work-retry'))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('keeps a partial export only when each failed calculation has a verified replacement', () => {
    const original = { ...member(0, 1, 'failed'), superseded: true }
    const retry = { ...member(1, 2), recoveredFrom: original.id }
    const files = [{ format: 'xlsx', path: 'cost.xlsx', bytes: 130, digest: 'a'.repeat(64) }]
    const partial = (tasks: SplitTaskState[]) => workReceipt({ ...team, status: 'error', isError: true,
      output: JSON.stringify({ status: 'blocked', workId: team.id, tasks, files }) })?.files
    expect(partial([original, retry, member(2, 3)])).toEqual(files)
    expect(partial([original, { ...retry, recoveredFrom: 'unrelated' }])).toEqual([])
    expect(partial([retry, original])).toEqual([])
    expect(partial([original, { ...retry, status: 'interrupted' }])).toEqual([])
  })

  it('keeps an armed restart distinct from a completed automatic recovery in the background list', async () => {
    const row = { sessionId: 'chat', status: 'running', jobs: 0, queued: 0, helpers: 0 }
    vi.mocked(client.workBackground).mockResolvedValue({ items: [
      { ...row, status: 'running', progress: { ...point, recoveries: undefined, autoResume: true } },
      { ...row, status: 'running', sessionId: 'other', progress: point },
    ] })
    await act(async () => root.render(h(WorkBackground, { client, sid: 'chat', onOpen })))
    expect(host.querySelector('[data-session=chat]')?.textContent).toContain('持续执行 · 异常恢复已开启')
    expect(host.querySelector('[data-session=chat]')?.textContent).not.toContain('已自动恢复')
    expect(host.querySelector('[data-session=other]')?.textContent).toContain('已自动恢复')
  })
})
