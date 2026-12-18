// @vitest-environment jsdom
import type { AgentClient, ToolItem } from '@ode/client'
import type { RoleSummary, RolesResponse } from '@ode/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { FoldDispatch, latestWorkResult } from '../src/renderer/src/ui/FoldDispatch'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const role = (name: string, extra: Partial<RoleSummary> = {}): RoleSummary => ({ name, source: 'builtin', description: name, tools: [], ...extra })
const data = (overrides: Partial<RoleSummary> = {}): RolesResponse => ({
  roles: [role('analyst', overrides), role('challenger', { pinned: 'inherit', model: 'openai/ignored' }), role('verifier', { pinned: 'anthropic/v' })],
  errors: [],
})
let root: Root
let host: HTMLElement
const roles = vi.fn<AgentClient['roles']>()
const props = {
  client: { roles } as unknown as AgentClient, profile: 'brief' as const, cwd: '/alpha', model: 'openai/main',
  onProfile: vi.fn(), onModels: vi.fn(), onClose: vi.fn(), onReady: vi.fn(),
}
const mount = (update: Partial<Parameters<typeof FoldDispatch>[0]> = {}) => act(async () => root.render(createElement(FoldDispatch, { ...props, ...update })))
const labels = () => [...host.querySelectorAll('.fd-role bdi')].map((node) => node.textContent)
const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  setLangPref('en')
  roles.mockResolvedValue(data())
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
  vi.resetAllMocks()
})

describe('FoldDispatch preview', () => {
  it('offers dynamic dispatch only on supported servers and identifies user-named connections', async () => {
    await mount()
    expect(host.querySelectorAll('.fd-choice button')).toHaveLength(2)
    await mount({ dynamic: true, profile: 'dynamic', model: 'conn:local/main',
      providers: [{ id: 'conn:local', label: 'Studio', available: true, models: ['main'] }] })
    expect(host.querySelectorAll('.fd-choice button')).toHaveLength(3)
    expect(button('.fd-choice [aria-pressed=true]').textContent).toBe('Auto split')
    expect(labels()[0]).toBe('main · Studio')
    expect(host.textContent).not.toContain('conn:local')
    expect(host.textContent).toContain('2–3 read-only tasks')
    expect(props.onReady).toHaveBeenLastCalledWith(true)
  })

  it('only offers a general task on supported servers and requires no Git repository', async () => {
    await mount()
    expect(button('[data-team=work]')).toBeNull()
    const config = { dynamic: true, develop: true, work: true, developHead: null }
    await mount(config)
    const general = button('[data-team=work]')
    expect(general.getAttribute('aria-pressed')).toBe('false')
    act(() => general.click())
    expect(props.onProfile).toHaveBeenCalledWith('work')
    await mount({ ...config, profile: 'work' })
    expect(general.getAttribute('aria-pressed')).toBe('true')
    expect(host.textContent).toContain('public HTTPS')
    expect(host.textContent).toContain('Word, Excel, PDF or PowerPoint')
    expect(host.textContent).toContain('local HTML')
    expect(host.textContent).not.toContain('Git')
    expect(host.querySelector('[data-testid=work-resume]')).toBeNull()
    expect(labels()).toEqual(['openai/main', 'openai/main', 'anthropic/v', 'openai/main'])
    expect(props.onReady).toHaveBeenLastCalledWith(true)
    await mount({ ...config, profile: 'work', providers: [{ id: 'openai', models: ['main'], available: true }] })
    expect(host.textContent).toContain('team model is unavailable')
    expect(props.onReady).toHaveBeenLastCalledWith(false)
    await mount({ ...config, profile: 'work', work: false })
    expect(button('[data-team=work]')).toBeNull()
    expect(props.onReady).toHaveBeenLastCalledWith(false)
  })

  it('offers an unchecked, one-turn option to reuse a named result', async () => {
    const config = { work: true, resume: { title: '成本估算', checked: false, onChange: vi.fn() } }
    const input = () => host.querySelector<HTMLInputElement>('[data-testid=work-resume]')
    await mount(config)
    expect(input()).toBeNull()
    act(() => setLangPref('zh-CN'))
    await mount({ ...config, profile: 'work' })
    expect(button('[data-team=work]').textContent).toBe('综合任务')
    expect(host.textContent).toContain('沿用上次成果')
    expect(host.textContent).toContain('成本估算')
    expect(input()?.checked).toBe(false)
    act(() => input()!.click())
    expect(config.resume.onChange).toHaveBeenCalledWith(true)
    await mount({ ...config, profile: 'work', resume: { ...config.resume, checked: true }, locked: true })
    expect(input()?.disabled).toBe(true)
    expect(input()?.checked).toBe(true)
    await mount({ ...config, profile: 'work', work: false })
    expect(input()).toBeNull()
  })

  it('keeps research and history opt-in, and sends just a selected id and a display title to the parent', async () => {
    const row = { id: 'other:call_1', title: '采购核对', summary: '供应商 A 最低', updatedAt: '2026-01-01T00:00:00.000Z' }
    const workHistory = vi.fn<AgentClient['workHistory']>().mockResolvedValue({ items: [row] })
    const research = { checked: false, onChange: vi.fn() }
    const history = { sid: 'current', onChange: vi.fn() }
    const opt = { work: true, profile: 'work' as const, history, research, client: { roles, workHistory } as unknown as AgentClient }
    await mount(opt)
    expect(workHistory).not.toHaveBeenCalled()
    expect(host.textContent).not.toContain(row.summary)
    const search = () => host.querySelector<HTMLInputElement>('[data-testid=work-research]')!
    expect(search().checked).toBe(false)
    act(() => search().click())
    expect(research.onChange).toHaveBeenCalledWith(true)
    await mount({ ...opt, research: { ...research, checked: true } })
    expect(host.textContent).toContain('Each search, visit and export')
    await act(async () => button('[data-testid=work-history]').click())
    expect(workHistory).toHaveBeenCalledWith('current')
    expect(host.textContent).toContain(row.summary)
    expect(history.onChange).not.toHaveBeenCalled()
    act(() => button('[data-testid=work-history-item]').click())
    expect(history.onChange).toHaveBeenCalledWith({ id: row.id, title: row.title })
    expect(button('[data-testid=work-history-item]')).toBeNull()
    await mount({ ...opt, history: { ...history, selected: row }, resume: { title: 'Same chat', checked: false, onChange: vi.fn() } })
    expect(host.textContent).toContain(row.title)
    expect(host.textContent).not.toContain(row.summary)
    expect(host.textContent).not.toContain('Same chat')
    act(() => button('[data-testid=work-history-clear]').click())
    expect(history.onChange).toHaveBeenLastCalledWith()
    await mount({ ...opt, locked: true })
    expect(search().disabled).toBe(true)
    expect(button('[data-testid=work-history]').disabled).toBe(true)
    await mount({ ...opt, profile: 'brief' })
    expect(search()).toBeNull()
    expect(button('[data-testid=work-history]')).toBeNull()
  })

  it('drops late history responses after a folder switch and closes the picker on Escape', async () => {
    let resolve!: (result: Awaited<ReturnType<AgentClient['workHistory']>>) => void
    const workHistory = vi.fn<AgentClient['workHistory']>()
      .mockImplementationOnce(() => new Promise(done => { resolve = done }))
      .mockResolvedValue({ items: [] })
    const first = { work: true, profile: 'work' as const, history: { sid: 'one', onChange: vi.fn() }, client: { roles, workHistory } as unknown as AgentClient }
    await mount(first)
    await act(async () => button('[data-testid=work-history]').click())
    expect(host.textContent).toContain('Loading results')
    await mount({ ...first, cwd: '/beta', history: { ...first.history, sid: 'two' } })
    await act(async () => resolve({ items: [{ id: 'old:call_1', title: 'Old folder', summary: 'Private preview', updatedAt: '' }] }))
    expect(host.textContent).not.toContain('Private preview')
    await act(async () => button('[data-testid=work-history]').click())
    expect(workHistory).toHaveBeenLastCalledWith('two')
    expect(host.textContent).toContain('No eligible results')
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(button('[data-testid=work-history]').getAttribute('aria-expanded')).toBe('false')
    expect(first.history.onChange).not.toHaveBeenCalled()
  })

  it('accepts only a complete, successful receipt for this chat and returns only its call id and display title', () => {
    const receipt = { version: 1, status: 'done', sessionId: 'here', workId: 'call_1', title: 'First', summary: 'private', sources: [{ ref: 'a.csv' }] }
    const first: ToolItem = { kind: 'tool', id: 'call_1', name: 'WorkTeam', input: {}, status: 'done', output: JSON.stringify(receipt) }
    const bad: ToolItem[] = [
      { ...first, status: 'running' }, { ...first, isError: true }, { ...first, name: 'Task' },
      { ...first, output: 'bad JSON' }, { ...first, output: first.output + '\nextra' },
      ...[{ status: 'error' }, { sessionId: 'elsewhere' }, { version: 2 }, { title: ' ' }, { summary: '' }, { workId: 'call_2' }, { sources: [{}] }]
        .map(patch => ({ ...first, output: JSON.stringify({ ...receipt, ...patch }) })),
    ]
    expect(latestWorkResult(bad, 'here')).toBeUndefined()
    expect(latestWorkResult([first], 'elsewhere')).toBeUndefined()
    const last = { ...first, id: 'call_2', output: JSON.stringify({ ...receipt, workId: 'call_2', title: 'Latest' }) }
    expect(latestWorkResult([first, last, ...bad], 'here')).toEqual({ id: 'call_2', title: 'Latest' })
  })

  it('keeps development opt-in and shows the actual lead and build model for each step', async () => {
    roles.mockResolvedValue({ roles: [...data().roles, role('build', { pinned: 'openai/builder' })], errors: [] })
    const config = { dynamic: true, develop: true, developHead: '1a2b3c4' }
    await mount(config)
    const develop = button('[data-team=develop]')
    expect(develop.getAttribute('aria-pressed')).toBe('false')
    expect(host.textContent).toContain('read-only')
    act(() => develop.click())
    expect(props.onProfile).toHaveBeenCalledWith('develop')
    await mount({ ...config, profile: 'develop' })
    expect(labels()).toEqual(['openai/main', 'openai/builder', 'openai/main', 'openai/builder'])
    expect(host.querySelector('.fd-commit')?.textContent).toBe('1a2b3c4')
    expect(host.textContent).toContain('Git worktrees')
    expect(host.textContent).not.toContain('read-only')
    expect(props.onReady).toHaveBeenLastCalledWith(true)
    act(() => setLangPref('zh-CN'))
    expect(develop.textContent).toBe('自主开发')
    expect(host.textContent).toContain('独立验收后由你确认合并')
    await mount({ ...config, profile: 'develop', locked: true })
    expect(host.querySelectorAll('.fd-head button:enabled')).toHaveLength(0)
  })

  it('requires a current Git starting point and a supported client before allowing writes', async () => {
    roles.mockResolvedValue({ roles: [role('build')], errors: [] })
    const config = { profile: 'develop' as const, develop: true, onRefreshGit: vi.fn() }
    await mount(config)
    expect(props.onReady).toHaveBeenLastCalledWith(false)
    await mount({ ...config, developHead: null })
    expect(host.textContent).toContain('at least one commit')
    act(() => button('.fd-hint button').click())
    expect(config.onRefreshGit).toHaveBeenCalledOnce()
    await mount({ ...config, developHead: 'a629172' })
    expect(props.onReady).toHaveBeenLastCalledWith(true)
    expect(host.querySelector('.fd-shared')?.textContent).toBe('openai/main')
    expect(host.querySelectorAll('.fd-role strong')).toHaveLength(4)
    expect(labels()).toEqual([])
    await mount({ ...config, develop: false, developHead: 'a629172' })
    expect(props.onReady).toHaveBeenLastCalledWith(false)
    expect(host.querySelector('[data-team=develop]')).toBeNull()
    expect(host.textContent).toContain('unavailable')
  })

  it('does not dispatch a replacement build role or an unavailable pinned builder', async () => {
    const mode = { profile: 'develop' as const, develop: true, developHead: 'abcdef0' }
    roles.mockResolvedValueOnce({ roles: [role('build', { source: 'project' })], errors: [] })
      .mockResolvedValueOnce({ roles: [role('build', { pinned: 'conn:missing/writer' })], errors: [] })
    await mount(mode)
    expect(host.textContent).toContain('built-in role')
    await mount({ ...mode, cwd: '/beta', providers: [{ id: 'openai', models: ['main'], available: true }] })
    expect(host.textContent).toContain('model is unavailable')
    expect(props.onReady).not.toHaveBeenCalledWith(true)
  })

  it('shows configured providers, preserves local model paths and respects inherit and pins', async () => {
    roles.mockResolvedValue(data({ pinned: 'org/analyst', model: 'mock/old' }))
    await mount()
    expect(labels()).toEqual(['openai/org/analyst', 'openai/main', 'anthropic/v', 'openai/main'])
    expect(props.onReady).toHaveBeenLastCalledWith(true)
    expect(host.textContent).toContain('Extra charges')
    await mount({ model: 'conn:local/runner' })
    expect(labels()).toEqual(['conn:local/org/analyst', 'conn:local/runner', 'anthropic/v', 'conn:local/runner'])
    expect(roles).toHaveBeenCalledOnce()
    act(() => { button('[aria-pressed=false]').click(); button('.fd-models').click(); button('[aria-label^=Cancel]').click() })
    expect(props.onProfile).toHaveBeenCalledWith('code')
    expect(props.onModels).toHaveBeenCalledOnce()
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('invalidates a workspace on change, ignores late replies and refreshes pins after editing', async () => {
    let finish!: (v: RolesResponse) => void
    roles.mockResolvedValueOnce(data({ pinned: 'first' }))
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
      .mockResolvedValueOnce(data({ pinned: 'third' }))
    await mount()
    expect(labels()[0]).toBe('openai/first')
    await mount({ cwd: '/beta' })
    expect(labels()[0]).toBe('…')
    expect(props.onReady).toHaveBeenLastCalledWith(false)
    await mount({ cwd: '/gamma' })
    await act(async () => finish(data({ pinned: 'late' })))
    expect(labels()[0]).toBe('openai/third')
    await mount({ cwd: '/gamma', editing: true })
    expect(props.onReady).toHaveBeenLastCalledWith(false)
    roles.mockResolvedValueOnce(data({ pinned: 'conn:personal/fresh' }))
    await mount({ cwd: '/gamma', editing: false })
    expect(labels()[0]).toBe('conn:personal/fresh')
    expect(props.onReady).toHaveBeenLastCalledWith(true)
    act(() => root.render(null))
    expect(props.onReady).toHaveBeenLastCalledWith(false)
  })

  it('fails closed when the role service is absent, unavailable or overridden, with a retry', async () => {
    roles.mockRejectedValueOnce(new Error('untrusted backend error'))
      .mockResolvedValueOnce(data({ source: 'project' }))
      .mockResolvedValueOnce({ roles: [], errors: [] })
    await mount()
    expect(props.onReady).not.toHaveBeenCalledWith(true)
    expect(host.textContent).not.toContain('untrusted backend error')
    const retry = () => act(async () => button('.fd-hint button').click())
    await retry()
    expect(host.textContent).toContain('built-in role')
    await retry()
    expect(props.onReady).not.toHaveBeenCalledWith(true)
    await retry()
    expect(props.onReady).toHaveBeenLastCalledWith(true)
    await mount({ client: {} as AgentClient })
    expect(props.onReady).toHaveBeenLastCalledWith(false)
    expect(host.textContent).toContain('Retry')
  })

  it('follows language changes and keeps a caller-supplied send restriction visible', async () => {
    await mount({ profile: 'code' })
    act(() => setLangPref('zh-CN'))
    expect(host.textContent).toContain('可能产生额外费用')
    expect(button('[aria-pressed=true]').textContent).toBe('代码审查')
    await mount({ profile: 'code', blocked: '本次暂不支持图片。' })
    expect(host.querySelector('[role=status]')!.textContent).toContain('本次暂不支持图片。')
  })
})
