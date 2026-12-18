// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { applyEvent, emptyState, type ChatItem, type ToolItem } from '@ode/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { foldMotion, hasFoldReply } from '../src/renderer/src/lib/fold-motion'
import { FoldLeaf } from '../src/renderer/src/ui/FoldWorkspace'
import { concisePlanRows, groupRows } from '../src/renderer/src/lib/group'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const ask: ChatItem = { kind: 'user', id: 'u', text: 'Write Bash code' }
const answer: ChatItem = { kind: 'assistant', id: 'a', text: 'A reply', streaming: false }
const call = (name: string, status: ToolItem['status'] = 'running'): ToolItem => ({
  kind: 'tool', name, id: 'sample', input: {}, status,
})

describe('Fold live motion', () => {
  it('shows one progress update per request without hiding errors or approvals', () => {
    const plan = (id: string, status: ToolItem['status'] = 'done') => ({
      ...call('TodoWrite', status), id, input: { todos: [{ content: 'verify', status: 'pending' }] },
    })
    const transcript = [ask, plan('one'), plan('two'), plan('failed', 'error'), plan('waiting', 'awaiting'),
      answer, { ...ask, id: 'u2' }, plan('three'), plan('four')]
    const rows = concisePlanRows(groupRows(transcript))
    expect(rows.filter((r) => r.kind === 'todo').map((r) => r.id)).toEqual(['two', 'four'])
    expect(rows.filter((r) => r.kind === 'item').map((r) => r.id)).toContain('failed')
    expect(rows.filter((r) => r.kind === 'item').map((r) => r.id)).toContain('waiting')
  })

  it('only delivers when the latest checklist in this turn has no unfinished items', () => {
    const plan = (status: string) => ({ ...call('TodoWrite', 'done'), input: { todos: [{ content: 'verify', status }] } })
    expect(hasFoldReply([ask, plan('pending'), answer])).toBe(false)
    expect(hasFoldReply([ask, plan('in_progress'), plan('completed'), answer])).toBe(true)
    expect(hasFoldReply([ask, plan('pending'), answer, ask, answer])).toBe(true)
  })

  it('uses tool and stream events, never predictions from a user prompt or historical rows', () => {
    expect(foldMotion([ask], true)).toBe('working')
    expect(foldMotion([ask, answer], true)).toBe('working')
    expect(foldMotion([ask, { ...answer, streaming: true }], true)).toBe('writing')
    expect(foldMotion([{ kind: 'reasoning', id: 'r', streaming: true, text: '…' }], true)).toBe('thinking')
    for (const [name, pose] of Object.entries({ Bash: 'terminal', Read: 'reading', Write: 'editing', WebSearch: 'searching', Unknown: 'working' })) {
      const tool = call(name)
      expect(foldMotion([ask], true, tool)).toBe(pose)
      expect(foldMotion([ask], false, tool)).toBe('idle')
      expect(foldMotion([ask], true, { ...tool, status: 'awaiting' })).toBe('waiting')
      expect(foldMotion([ask], true, { ...tool, status: 'done' })).toBe('working')
    }
  })

  it('requires a complete reply after this request and clean tool results', () => {
    expect(hasFoldReply([ask, answer, { ...ask, id: 'u2' }])).toBe(false)
    expect(hasFoldReply([ask, { ...answer, text: ' ' }])).toBe(false)
    expect(hasFoldReply([ask, { ...answer, streaming: true }])).toBe(false)
    expect(hasFoldReply([ask, answer, call('Read', 'done')])).toBe(false)
    expect(hasFoldReply([ask, call('Read', 'error'), answer])).toBe(false)
    expect(hasFoldReply([ask, call('Read', 'denied'), answer])).toBe(false)
    expect(hasFoldReply([ask, call('Read', 'done'), { ...ask, steered: true }, answer])).toBe(true)
  })
})

describe('Fold performer', () => {
  let root: Root
  const onActivity = vi.fn()
  const noop = () => {}
  const render = (props: Partial<ComponentProps<typeof FoldLeaf>>, key = 'one') => act(() => {
    root.render(createElement(FoldLeaf, {
      key, onActivity, rows: [], items: [], busy: true, files: [], onOpen: noop, onAll: noop, onGit: noop,
      onFolder: noop, onHistory: noop, onNew: noop, ...props,
    }))
  })
  const pose = () => document.querySelector<HTMLElement>('.fold-desk')!.dataset.motion
  beforeEach(() => {
    vi.useFakeTimers()
    root = createRoot(document.body.appendChild(document.createElement('div')))
  })
  afterEach(() => {
    act(() => root.unmount())
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    document.body.replaceChildren()
  })

  it('opens the activity canvas from the terminal, but routes approval to the actual permission card even with pending attachments', () => {
    const tool = call('Bash')
    render({ tool })
    act(() => document.querySelector<HTMLButtonElement>('.fold-live')!.click())
    expect(onActivity).toHaveBeenCalledOnce()
    render({ tool, motionPaused: true })
    expect(pose()).toBe('paused')
    expect(document.querySelector('.fold-sprite.busy')).toBeNull()
    vi.stubGlobal('CSS', { escape: (s: string) => s })
    const card = document.body.appendChild(document.createElement('div'))
    card.className = 'card'
    card.dataset.toolId = tool.id
    card.scrollIntoView = vi.fn()
    render({ tool: { ...tool, status: 'awaiting' }, files: [{ name: 'Draft.md', id: 'file' }] })
    expect(pose()).toBe('waiting')
    act(() => document.querySelector<HTMLButtonElement>('.fold-live')!.click())
    expect(card.scrollIntoView).toHaveBeenCalledOnce()
    expect(onActivity).toHaveBeenCalledOnce()
  })

  it('delivers one live reply, clears it, and skips replay, aborted and superseded turns', () => {
    const started = applyEvent(emptyState(), { seq: 1, type: 'turn.start', text: 'Hello' })
    const streaming = applyEvent(started, { seq: 2, type: 'message.delta', text: 'Part one' })
    const ended = applyEvent(streaming, { seq: 3, type: 'done', reason: 'stop' })
    const active = { motionItems: streaming.items, busy: streaming.busy }
    const done = { motionItems: ended.items, busy: ended.busy, motionDone: ended.lastSeq }
    render(done)
    expect(pose()).toBe('idle')
    render(active)
    expect(pose()).toBe('writing')
    render(done)
    expect(pose()).toBe('delivered')
    act(() => { vi.advanceTimersByTime(1800) })
    expect(pose()).toBe('idle')
    render(done, 'two')
    expect(pose()).toBe('idle')
    render(active, 'two')
    const aborted = applyEvent(streaming, { seq: 3, type: 'done', reason: 'aborted' })
    render({ motionItems: aborted.items, busy: aborted.busy }, 'two')
    expect(pose()).toBe('idle')
    render(active)
    render(done)
    render({ busy: true, motionItems: started.items })
    expect(pose()).toBe('working')
  })

  it('jumps to the pending question even without a tool id, without answering it', () => {
    document.querySelector('div')!.className = 'app'
    const tool = { ...call('AskUserQuestion', 'awaiting'), question: { questions: [] } }
    render({ tool })
    const main = document.querySelector('.app')!.appendChild(document.createElement('section'))
    main.className = 'main'
    main.innerHTML = '<div class="transcript"><div class="card qcard answered"></div><div class="card qcard" tabindex="-1"></div></div>'
    const question = main.querySelector<HTMLElement>('.qcard:not(.answered)')!
    question.scrollIntoView = vi.fn()
    act(() => document.querySelector<HTMLButtonElement>('.fold-live')!.click())
    expect(question.scrollIntoView).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(question)
    expect(onActivity).not.toHaveBeenCalled()
  })
})
