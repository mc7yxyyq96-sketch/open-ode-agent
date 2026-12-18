// @vitest-environment jsdom
import { act, createElement } from 'react'
import type { WorkflowState } from '@ode/client'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { setFold } from '../src/renderer/src/lib/fold-mode'
import { McpPanel, PlanPanel, SkillsPanel } from '../src/renderer/src/ui/Panels'
import { HooksPanel } from '../src/renderer/src/ui/HooksView'
import { AuditPanel } from '../src/renderer/src/ui/Audit'
import { WorkflowBoard } from '../src/renderer/src/ui/WorkflowBoard'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let host: HTMLElement
beforeEach(() => {
  setFold(true)
  setLangPref('en')
  host = document.createElement('aside')
  host.className = 'side-panel open'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setFold(true)
  localStorage.clear()
})

describe('Fold panel states', () => {
  it('keeps the idle paper out of classic mode and exposes checklist progress', () => {
    act(() => root.render(createElement(PlanPanel, { todos: [] })))
    expect(host.querySelector('.fp-quiet .fold-sprite')).toBeTruthy()
    act(() => setFold(false))
    expect(host.querySelector('.fold-sprite')).toBeNull()
    expect(host.textContent).toContain('multi-step')
    act(() => root.render(createElement(PlanPanel, { todos: [
      { content: 'Read', status: 'completed' }, { content: 'Report', status: 'in_progress' },
    ] })))
    const progress = host.querySelector('[role=progressbar]')
    expect(progress?.getAttribute('aria-valuenow')).toBe('1')
    expect(progress?.getAttribute('aria-valuemax')).toBe('2')
  })

  it('distinguishes an empty library from a filter with no matches and keeps management accessible', () => {
    const onManage = vi.fn()
    act(() => root.render(createElement(SkillsPanel, { skills: [], used: new Set<string>(), onManage })))
    expect(host.textContent).toContain('No skills yet')
    const input = host.querySelector('input')!
    const filter = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    filter('   ')
    expect(host.textContent).not.toContain('match')
    filter('  export  ')
    expect(host.textContent).toContain('No skills match “export”.')
    act(() => host.querySelector<HTMLButtonElement>('.skills-manage')!.click())
    expect(onManage).toHaveBeenCalledOnce()
  })

  it('keeps MCP instructions and their inline file names together', () => {
    act(() => root.render(createElement(McpPanel, { data: { servers: [] }, onRefresh: vi.fn(), onRestart: vi.fn() })))
    const paragraph = host.querySelector('.panel-empty code')!.parentElement!
    expect(paragraph.textContent).toContain('No MCP servers')
    expect(paragraph.querySelectorAll('code')).toHaveLength(4)
  })

  it('keeps custom stage names, localizes team defaults and preserves the model namespace', () => {
    setLangPref('zh-CN')
    const model = 'conn:c_abcd/vendor/model-v3'
    const render = (id: string, stage: string) => {
      const workflow: WorkflowState = {
        paused: false, updatedAt: '',
        tasks: [{ id, toolCallId: id, stage, model, description: 'Review', role: 'review', gate: false, status: 'done', dependsOn: [], acceptance: [], writeScope: [], updatedAt: '' }],
        stages: [{ name: stage, index: 0, status: 'done', taskIds: [id], gate: false, completedCount: 1, totalCount: 1 }],
      }
      act(() => root.render(createElement(WorkflowBoard, { workflow })))
      return host.querySelector('.wf-stage-name')?.textContent
    }
    const teamId = 'flock-0123456789abcdef-analyst'
    expect(render(teamId, 'Stage 1')).toBe('阶段 1')
    const chip = host.querySelector('.wf-chip.mono')!
    expect(chip.textContent).toBe('vendor/model-v3')
    expect(chip.getAttribute('title')).toBe(model)
    expect(render('custom', 'Stage 1')).toBe('Stage 1')
    expect(render(teamId, 'Stage 1 · Review')).toBe('Stage 1 · Review')
  })

  it('offers a scoped retry for each failed read without invoking restart or toggle', () => {
    const mutate = vi.fn()
    const onRefresh = vi.fn()
    const props = { error: 'Workspace unavailable', onRefresh }
    for (const panel of [
      createElement(SkillsPanel, { ...props, used: new Set<string>() }),
      createElement(McpPanel, { ...props, onRestart: mutate }),
      createElement(HooksPanel, { ...props, onToggle: mutate }),
      createElement(AuditPanel, props),
    ]) {
      act(() => root.render(panel))
      expect(host.querySelector('[role=alert]')?.textContent).toBe(props.error)
      const retry = host.querySelector<HTMLButtonElement>('.panel-empty button')!
      expect(retry.textContent).toBe('Retry')
      expect(onRefresh).not.toHaveBeenCalled()
      act(() => retry.click())
      expect(onRefresh).toHaveBeenCalledOnce()
      onRefresh.mockClear()
    }
    expect(mutate).not.toHaveBeenCalled()
  })
})
