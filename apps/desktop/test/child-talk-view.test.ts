// @vitest-environment jsdom
/**
 * NS-c 可对话的子会话 (desktop): the sub-agent view's breadcrumb + composer (steer while it runs, wake it up after, stop,
 * INV-3 estimate), the follow-up card under the Task card, and the rows/helper maps behind them.
 */
import type { SubagentSummary } from '@ode/server'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { agentChain, agentRows, childTranscript, type AgentRow } from '../src/renderer/src/lib/agents'
import { helperIds } from '../src/renderer/src/lib/helpers'
import { ChildComposer, ChildCrumbs, childTalkError, FollowUpCards } from '../src/renderer/src/ui/ChildTalk'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => setLangPref('en'))

const stored = (over: Partial<SubagentSummary>): SubagentSummary =>
  ({ id: 'c1', toolCallId: 'tc1', role: 'review', description: 'Review pay.ts', model: 'mock/scripted', createdAt: '2026-11-11T07:00:00.000Z', updatedAt: '2026-11-11T07:00:05.000Z', status: 'done', ...over }) as SubagentSummary
const row = (over: Partial<AgentRow> = {}): AgentRow => ({ id: 'c1', role: 'review', description: 'Review pay.ts', model: 'mock/scripted', state: 'done', steps: 1, ...over })

async function render(el: ReturnType<typeof createElement>) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.append(box)
  const r = createRoot(box)
  await act(async () => r.render(el))
  await act(async () => new Promise((res) => setTimeout(res, 10)))
  return { box, act, unmount: () => act(async () => (r.unmount(), box.remove())) }
}
const type = (el: HTMLTextAreaElement, v: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  set.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('NS-c rows and helper maps', () => {
  it('a woken-up child shows running (the Task card still says done) with its follow-up count', () => {
    const task = { kind: 'tool', id: 'tc1', name: 'Task', input: { description: 'Review pay.ts', subagent_type: 'review' }, status: 'done', agent: { id: 'c1', role: 'review', description: 'Review pay.ts', status: 'done', items: [] } } as any
    const [r] = agentRows([task], [stored({ status: 'running', live: 'helper', helper: 'h-2', followUps: 1 })])
    expect(r).toMatchObject({ id: 'c1', state: 'running', live: 'helper', helper: 'h-2', followUps: 1 })
    expect(agentRows([task], [stored({ followUps: 2 })])[0]).toMatchObject({ state: 'done', followUps: 2 })
  })
  it('follow-up helpers are grouped under the Task call that first started the child, not shown as its background id', () => {
    const m = helperIds([
      { id: 'h-1', toolCallId: 'tc9', agentId: 'c9' },
      { id: 'h-2', toolCallId: 'tc1', agentId: 'c1', followUp: 'also check rounding' },
      { id: 'h-3', toolCallId: 'tc1', agentId: 'c1', followUp: 'and tests' },
    ])
    expect(m.byCall.get('tc1')).toBeUndefined()
    expect(m.byCall.get('tc9')).toBe('h-1')
    expect(m.followUps.get('tc1')?.map((h) => h.id)).toEqual(['h-2', 'h-3'])
    expect(m.byAgent.get('c1')).toBe('h-3')
  })
  it('a follow-up in the child transcript shows as what you wrote', () => {
    const { brief, items } = childTranscript([
      { role: 'user', content: 'Review pay.ts fee' },
      { role: 'assistant', content: 'done' },
      { role: 'user', content: '[Follow-up from the user, who read your transcript]\n也看看取整\n第二行\n\nDo what it asks (more work if needed), then end with a complete, self-contained updated report for the other agent.' },
    ])
    expect(brief).toBe('Review pay.ts fee')
    expect(items.find((i) => i.kind === 'user')).toMatchObject({ text: '也看看取整\n第二行' })
  })
  it('core errors read in Chinese', () => {
    setLangPref('zh-CN')
    expect(childTalkError('HTTP 409: 4 background helpers are already running; wait for one to finish or stop one first')).toBe('已有 4 个后台助手在运行；等一个结束或先停掉一个')
    expect(childTalkError('the message is empty')).toBe('消息是空的')
  })
})

describe('NS-d nested rows', () => {
  it('sub-agents of a sub-agent stay under it, with their level; the breadcrumb chain is outermost first', () => {
    const task = (id: string, tc: string) => ({ kind: 'tool', id: tc, name: 'Task', input: { description: id, subagent_type: 'research' }, status: 'done', agent: { id, role: 'research', description: id, status: 'done', items: [] } }) as any
    const list = [stored({ id: 'a', toolCallId: 't1' }), stored({ id: 'a1', toolCallId: 'x', depth: 2, parentAgentId: 'a' }), stored({ id: 'a1x', toolCallId: 'y', depth: 3, parentAgentId: 'a1' }), stored({ id: 'b', toolCallId: 't2' })]
    const rows = agentRows([task('a', 't1'), task('b', 't2')], list)
    expect(rows.map((r) => `${r.id}:${r.depth ?? 1}`)).toEqual(['a:1', 'a1:2', 'a1x:3', 'b:1'])
    expect(agentChain(rows, 'a1x')).toEqual(['a', 'a1'])
    expect(agentChain(rows, 'a')).toEqual([])
  })
  it('breadcrumb shows every level and opens a parent sub-agent', async () => {
    setLangPref('zh-CN')
    const opened: string[] = []
    const v = await render(createElement(ChildCrumbs, { row: row({ id: 'g', role: 'explore', description: '读 app.ts', depth: 2, parentAgentId: 'c1' }), parents: [row({ role: 'research' })], onBack: () => {}, onOpen: (id: string) => opened.push(id) }))
    expect(v.box.textContent).toBe('主对话调研代理探索代理 · 读 app.ts')
    await v.act(async () => (v.box.querySelectorAll('.ns-crumb')[1] as HTMLButtonElement).click())
    expect(opened).toEqual(['c1'])
    await v.unmount()
  })
})

describe('NS-c view', () => {
  it('breadcrumb goes back to the main chat', async () => {
    setLangPref('zh-CN')
    let back = 0
    const v = await render(createElement(ChildCrumbs, { row: row({ followUps: 1 }), onBack: () => back++ }))
    expect(v.box.textContent).toContain('主对话')
    expect(v.box.textContent).toContain('审查代理 · Review pay.ts')
    expect(v.box.textContent).toContain('追问 1 次')
    await v.act(async () => (v.box.querySelector('.ns-crumb') as HTMLButtonElement).click())
    expect(back).toBe(1)
    await v.unmount()
  })


  it('while it runs: 引导 + 停止 (no estimate call); a refused message shows why', async () => {
    setLangPref('zh-CN')
    const calls: string[] = []
    const client = {
      agentEstimate: async () => (calls.push('est'), { estimate: {}, contextTokens: 0 }),
      messageAgent: async () => {
        throw new Error('the sub-agent is starting; try again in a moment')
      },
      stopAgent: async (sid: string, id: string) => (calls.push(`stop:${sid}:${id}`), { stopped: true }),
    }
    const v = await render(createElement(ChildComposer, { row: row({ state: 'running' }), talk: { client: client as never, sid: 's1', onSent: () => {} } }))
    expect(calls).toEqual([])
    expect(v.box.querySelector('.ns-send')?.textContent).toContain('引导')
    await v.act(async () => type(v.box.querySelector('textarea')!, '先别改测试'))
    await v.act(async () => (v.box.querySelector('.ns-send') as HTMLButtonElement).click())
    await v.act(async () => new Promise((res) => setTimeout(res, 10)))
    expect(v.box.querySelector('[role=alert]')?.textContent).toContain('子代理正在启动，请稍后再试')
    await v.act(async () => (v.box.querySelector('.ns-stop') as HTMLButtonElement).click())
    await v.act(async () => new Promise((res) => setTimeout(res, 10)))
    expect(calls).toEqual(['stop:s1:c1'])
    expect(v.box.querySelector('.ns-note')?.textContent).toContain('已停止这个子代理')
    await v.unmount()
  })



  it('follow-up card under the Task card: question, running, then the updated report and how it reaches the main agent', async () => {
    setLangPref('zh-CN')
    const opened: string[] = []
    const h = { id: 'h-2', agentId: 'c1', role: 'review', description: 'Review pay.ts', followUp: '也看看取整', status: 'running' as const }
    let v = await render(createElement(FollowUpCards, { list: [h], onOpen: (id: string) => opened.push(id) }))
    expect(v.box.textContent).toContain('你追问了审查代理')
    expect(v.box.textContent).toContain('“也看看取整”')
    expect(v.box.textContent).toContain('正在处理（h-2）')
    await v.act(async () => (v.box.querySelector('.agent-open') as HTMLButtonElement).click())
    expect(opened).toEqual(['c1'])
    await v.unmount()
    v = await render(createElement(FollowUpCards, { list: [{ ...h, status: 'done', report: '补充：金额应先换成分再取整。' }] }))
    expect(v.box.textContent).toContain('更新后的结果')
    expect(v.box.textContent).toContain('金额应先换成分再取整')
    expect(v.box.textContent).toContain('取代之前的结果')
    await v.unmount()
    v = await render(createElement(FollowUpCards, { list: [] }))
    expect(v.box.innerHTML).toBe('')
    await v.unmount()
  })
})
