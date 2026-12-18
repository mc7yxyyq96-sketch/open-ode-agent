// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkflowActionBody, WorkflowState } from '@ode/client'
import { _resetLocale, setLangPref } from '../src/renderer/src/i18n'
import type { SideMsg } from '../src/renderer/src/lib/side-chat'
import { formatSideChatMerge, WORKFLOW_STATUS_LABEL } from '../src/renderer/src/lib/workflow'
import { AgentsPanel } from '../src/renderer/src/ui/Agents'
import { SideChatPanel } from '../src/renderer/src/ui/SideChat'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  _resetLocale()
  localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  _resetLocale()
  vi.restoreAllMocks()
})

function sampleWorkflow(): WorkflowState {
  return {
    goal: 'Ship multi-stage auth upgrade',
    paused: false,
    updatedAt: '2026-11-19T04:00:00Z',
    stages: [
      {
        name: 'Stage 1 · Design',
        index: 0,
        status: 'awaiting_review',
        taskIds: ['design'],
        gate: true,
        completedCount: 0,
        totalCount: 1,
      },
      {
        name: 'Stage 2 · Implementation',
        index: 1,
        status: 'pending',
        taskIds: ['impl-a', 'impl-b'],
        gate: false,
        completedCount: 0,
        totalCount: 2,
      },
    ],
    tasks: [
      {
        id: 'design',
        toolCallId: 'tc-1',
        agentId: 'child-design-1',
        stage: 'Stage 1 · Design',
        description: 'Draft token rotation spec',
        role: 'explore',
        model: 'anthropic/claude-sonnet-4-5',
        dependsOn: [],
        acceptance: ['Defines refresh rotation', 'Covers revocation'],
        writeScope: ['docs/auth'],
        gate: true,
        status: 'awaiting_review',
        summary: 'Spec drafted.\n\n## Acceptance\n- Defines refresh rotation: met\n- Covers revocation: not met',
        updatedAt: '2026-11-19T04:00:00Z',
      },
      {
        id: 'impl-a',
        toolCallId: 'tc-2',
        stage: 'Stage 2 · Implementation',
        description: 'Implement token service',
        role: 'build',
        dependsOn: ['design'],
        acceptance: [],
        writeScope: ['src/auth'],
        gate: false,
        status: 'pending',
        waitingOn: ['design'],
        updatedAt: '2026-11-19T04:00:00Z',
      },
      {
        id: 'impl-b',
        toolCallId: 'tc-3',
        stage: 'Stage 2 · Implementation',
        description: 'Implement auth middleware',
        role: 'build',
        dependsOn: ['design'],
        acceptance: [],
        writeScope: ['src/auth/middleware'],
        gate: false,
        status: 'pending',
        waitingOn: ['design'],
        updatedAt: '2026-11-19T04:00:00Z',
      },
    ],
  }
}

describe('WorkflowBoard & SideChat merge-back UI', () => {
  it('translates all 8+1 canonical workflow states in zh-CN', () => {
    setLangPref('zh-CN')
    expect(WORKFLOW_STATUS_LABEL.pending).toBe('待开始')
    expect(WORKFLOW_STATUS_LABEL.running).toBe('进行中')
    expect(WORKFLOW_STATUS_LABEL.awaiting_review).toBe('待验收')
    expect(WORKFLOW_STATUS_LABEL.approved).toBe('已通过')
    expect(WORKFLOW_STATUS_LABEL.done).toBe('已完成')
    expect(WORKFLOW_STATUS_LABEL.rework).toBe('需返工')
    expect(WORKFLOW_STATUS_LABEL.paused).toBe('已暂停')
    expect(WORKFLOW_STATUS_LABEL.failed).toBe('需处理')
    expect(WORKFLOW_STATUS_LABEL.interrupted).toBe('已中断')
  })

  it('renders WorkflowBoard inside AgentsPanel with goal progress, scope overlap notice, acceptance checks, approve, rework & pause actions', async () => {
    setLangPref('zh-CN')
    const actions: WorkflowActionBody[] = []
    const opened: string[] = []
    const wf = sampleWorkflow()

    await act(async () => {
      root.render(
        createElement(AgentsPanel, {
          rows: [],
          now: Date.now(),
          onOpen: (id) => opened.push(id),
          onRefresh: vi.fn(),
          workflow: wf,
          onWorkflowAction: async (body) => {
            actions.push(body)
          },
        }),
      )
    })

    const board = host.querySelector('[data-testid="workflow-board"]')
    expect(board).not.toBeNull()
    expect(board!.textContent).toContain('工作流看板')
    expect(board!.textContent).toContain('Ship multi-stage auth upgrade')
    expect(board!.textContent).toContain('待验收')
    expect(board!.textContent).toContain('待开始')
    expect(host.querySelector('[data-write-scope="docs/auth"]')).not.toBeNull()

    // Concurrent tasks impl-a ('src/auth') & impl-b ('src/auth/middleware') trigger overlap serialization banner
    const overlap = host.querySelector('[data-testid="wf-scope-overlap"]')
    expect(overlap?.textContent).toContain('#impl-a ↔ #impl-b')

    // Acceptance criteria: 1st met ('1'), 2nd unmet ('0')
    const criteria = [...host.querySelectorAll('.wf-criterion')].map((el) => el.getAttribute('data-criterion-met'))
    expect(criteria).toEqual(['1', '0'])

    // Clicking task title opens child transcript
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="wf-task-design"] .wf-task-link')!.click()
    })
    expect(opened).toEqual(['child-design-1'])

    // Approve gate action
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="wf-approve-design"]')!.click()
    })
    expect(actions).toContainEqual({ action: 'approve', taskId: 'design' })

    // Rework with evidence requires non-empty input
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="wf-rework-toggle-design"]')!.click()
    })
    const submitBtn = host.querySelector<HTMLButtonElement>('[data-testid="wf-rework-submit-design"]')!
    const textarea = host.querySelector<HTMLTextAreaElement>('[data-testid="wf-rework-input-design"]')!
    expect(submitBtn.disabled).toBe(true)

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, '  Add token revocation table and retry tests  ')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      textarea.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(submitBtn.disabled).toBe(false)

    await act(async () => {
      submitBtn.click()
    })
    expect(actions).toContainEqual({
      action: 'rework',
      taskId: 'design',
      evidence: 'Add token revocation table and retry tests',
    })

    // Pause workflow action
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="wf-toggle-pause"]')!.click()
    })
    expect(actions).toContainEqual({ action: 'pause' })
  })

  it('merges multi-turn SideChat Q&A conclusions cleanly back into the main chat via SideChatPanel', async () => {
    setLangPref('zh-CN')
    const merged: string[] = []
    const msgs: SideMsg[] = [
      { id: '1-q', role: 'user', text: '为什么 token 刷新会偶发 401？' },
      { id: '1-a', role: 'assistant', text: '并发请求复用了旧 refresh token，需加 5 秒宽限窗口。', status: 'done' },
      { id: '2-q', role: 'user', text: '数据库需要加字段吗？' },
      { id: '2-a', role: 'assistant', text: '只需记录 replacedByHash 与 rotatedAt。', status: 'done' },
      { id: '3-q', role: 'user', text: '失败的问题会被跳过吗？' },
      { id: '3-a', role: 'assistant', text: '', status: 'error', error: 'network error' },
    ]

    expect(formatSideChatMerge(msgs, '请按以下结论执行：')).toContain('[旁聊结论归并]')
    expect(formatSideChatMerge(msgs)).not.toContain('失败的问题会被跳过吗')

    await act(async () => {
      root.render(
        createElement(SideChatPanel, {
          msgs,
          agentBusy: false,
          onAsk: vi.fn(),
          onStop: vi.fn(),
          onClear: vi.fn(),
          onAskAgent: vi.fn(),
          onUseAnswer: (txt) => merged.push(txt),
        }),
      )
    })

    const mergeBtn = host.querySelector<HTMLButtonElement>('[data-testid="side-chat-merge"]')
    expect(mergeBtn).not.toBeNull()
    expect(mergeBtn!.textContent).toContain('归并结论到主对话')

    act(() => {
      mergeBtn!.click()
    })
    expect(merged).toHaveLength(1)
    expect(merged[0]).toContain('[旁聊结论归并]')
    expect(merged[0]).toContain('1. 为什么 token 刷新会偶发 401？')
    expect(merged[0]).toContain('2. 数据库需要加字段吗？')
  })

  it('offers rework on interrupted tasks, hides rework on approved/paused workflows, and clears board on session switch', async () => {
    setLangPref('zh-CN')
    const wf = sampleWorkflow()
    wf.tasks[0]!.status = 'interrupted'

    // Interrupted task with agentId offers rework; approved task hides rework
    await act(async () => {
      root.render(
        createElement(AgentsPanel, {
          rows: [],
          now: Date.now(),
          onOpen: vi.fn(),
          onRefresh: vi.fn(),
          workflow: wf,
          onWorkflowAction: vi.fn(),
        }),
      )
    })
    expect(host.querySelector('[data-testid="wf-rework-toggle-design"]')).not.toBeNull()
    expect([...host.querySelectorAll('.wf-criterion')].map((el) => el.getAttribute('data-criterion-met'))).toEqual(['0', '0'])

    const approvedWf = sampleWorkflow()
    approvedWf.tasks[0]!.status = 'approved'
    await act(async () => {
      root.render(
        createElement(AgentsPanel, {
          rows: [],
          now: Date.now(),
          onOpen: vi.fn(),
          onRefresh: vi.fn(),
          workflow: approvedWf,
          onWorkflowAction: vi.fn(),
        }),
      )
    })
    expect(host.querySelector('[data-testid="wf-rework-toggle-design"]')).toBeNull()
    expect([...host.querySelectorAll('.wf-criterion')].map((el) => el.getAttribute('data-criterion-met'))).toEqual(['1', '0'])

    // Session switch via localStorage.agent.lastSession clears stale WorkflowBoard when new chat has null workflow
    localStorage.setItem('agent.lastSession', 'sid-with-wf')
    const fakeClient = {
      sessionWorkflow: vi.fn(async (id: string) => ({ workflow: id === 'sid-with-wf' ? sampleWorkflow() : null })),
      workflowAction: vi.fn(async () => ({ ok: true as const, workflow: sampleWorkflow() })),
    }
    await act(async () => {
      root.render(
        createElement(AgentsPanel, {
          rows: [],
          now: Date.now(),
          onOpen: vi.fn(),
          onRefresh: vi.fn(),
          client: fakeClient,
          watchKey: 'v1',
        } as any),
      )
    })
    expect(host.querySelector('[data-testid="workflow-board"]')).not.toBeNull()

    localStorage.setItem('agent.lastSession', 'sid-empty')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(host.querySelector('[data-testid="workflow-board"]')).toBeNull()
  })
})
