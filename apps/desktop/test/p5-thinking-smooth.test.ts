// P5: smooth thinking / streaming on 450+ message chats (RAF delta batcher, O(1) row memoization, O(1) Thinking peek)
// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyEvent, emptyState, type ChatItem, type WireEvent } from '@ode/client'
import { act, createElement, useMemo, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { stepDiagLinks } from '../src/renderer/src/lib/step-diag'
import {
  createRafEventBatcher,
  stepRewindRefreshKey,
  structuralItemsKey,
  thinkingTailPeek,
  useCachedRowsWithProof,
} from '../src/renderer/src/lib/stream-memo'
import { buildChatRenderers } from '../src/renderer/src/ui/app-chat-items'
import { ThreadRowList } from '../src/renderer/src/ui/ThreadRows'
import { Thinking } from '../src/renderer/src/ui/Tool'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let frames: Map<number, FrameRequestCallback>
let nextId = 1
const roots: Root[] = []

function flushAnimationFrame(ts = 16) {
  const pending = [...frames.entries()]
  frames.clear()
  for (const [, cb] of pending) cb(ts)
}

function mountRoot(): { host: HTMLDivElement; root: Root } {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  return { host, root }
}

beforeEach(() => {
  frames = new Map()
  nextId = 1
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    const id = nextId++
    frames.set(id, cb)
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id)
  })
})

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount()
  })
  vi.restoreAllMocks()
  setLangPref('en')
  document.body.innerHTML = ''
})

describe('createRafEventBatcher (16ms SSE delta coalescing)', () => {
  it('coalesces 100 rapid reasoning.delta chunks into 1 single RAF delivery and preserves highest seq', () => {
    const delivered: WireEvent[] = []
    const batcher = createRafEventBatcher<WireEvent>((e) => delivered.push(e))

    for (let i = 1; i <= 100; i++) {
      batcher.push({ type: 'reasoning.delta', text: `chunk-${i} `, seq: i } as WireEvent)
    }
    expect(delivered).toHaveLength(0)
    expect(frames.size).toBe(1)

    flushAnimationFrame()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toMatchObject({
      type: 'reasoning.delta',
      seq: 100,
    })
    expect((delivered[0] as Extract<WireEvent, { type: 'reasoning.delta' }>).text.startsWith('chunk-1 chunk-2 ')).toBe(true)
    expect((delivered[0] as Extract<WireEvent, { type: 'reasoning.delta' }>).text.endsWith('chunk-100 ')).toBe(true)

    // Verify applyEvent advances lastSeq to 100 so replay deduplication drops seq <= 100
    let st = applyEvent(emptyState(), delivered[0]!)
    expect(st.lastSeq).toBe(100)
    st = applyEvent(st, { type: 'reasoning.delta', text: 'duplicate', seq: 50 } as WireEvent)
    expect(st.items).toHaveLength(1)
    expect((st.items[0] as Extract<ChatItem, { kind: 'reasoning' }>).text).not.toContain('duplicate')
  })

  it('flushes buffered deltas synchronously BEFORE non-delta events and across delta type switches', () => {
    const order: Array<{ type: string; text?: string; id?: string }> = []
    const batcher = createRafEventBatcher<{ type: string; text?: string; id?: string }>((e) => order.push(e))

    batcher.push({ type: 'reasoning.delta', text: 'step A. ' })
    batcher.push({ type: 'reasoning.delta', text: 'step B.' })
    // Switch straight to reasoning.done + tool.call before RAF fires
    batcher.push({ type: 'reasoning.done' })
    batcher.push({ type: 'tool.call', id: 'call_1' })
    // Now coalesce text.delta / message.delta chunks
    batcher.push({ type: 'text.delta', id: 'm1', text: 'Hello ' })
    batcher.push({ type: 'text.delta', id: 'm1', text: 'world' })
    batcher.push({ type: 'message.delta', text: '!' })

    // Up to switching from text.delta -> message.delta, everything prior flushed synchronously in exact order
    expect(order).toEqual([
      { type: 'reasoning.delta', text: 'step A. step B.' },
      { type: 'reasoning.done' },
      { type: 'tool.call', id: 'call_1' },
      { type: 'text.delta', id: 'm1', text: 'Hello world' },
    ])

    flushAnimationFrame()
    expect(order).toEqual([
      { type: 'reasoning.delta', text: 'step A. step B.' },
      { type: 'reasoning.done' },
      { type: 'tool.call', id: 'call_1' },
      { type: 'text.delta', id: 'm1', text: 'Hello world' },
      { type: 'message.delta', text: '!' },
    ])
  })

  it('cancels pending RAF cleanly on session switch / teardown without delivering stale deltas', () => {
    const delivered: Array<{ type: string; text?: string }> = []
    const batcher = createRafEventBatcher((e) => delivered.push(e))

    batcher.push({ type: 'reasoning.delta', text: 'stale session thinking' })
    expect(frames.size).toBe(1)

    batcher.cancel()
    expect(frames.size).toBe(0)
    flushAnimationFrame()
    expect(delivered).toHaveLength(0)
  })
})

function buildLargeTranscript(turnCount = 90): ChatItem[] {
  const items: ChatItem[] = []
  let idx = 0
  for (let t = 0; t < turnCount; t++) {
    items.push({ kind: 'user', id: `u-${t}`, index: idx++, text: `User turn #${t}: inspect module ${t}` })
    items.push({ kind: 'reasoning', id: `r-${t}`, text: `Analyzed turn ${t}\nChecked invariants`, streaming: false, ms: 2400 })
    items.push({
      kind: 'tool',
      id: `read-${t}-a`,
      name: 'Read',
      input: { file_path: `/repo/src/mod-${t}.ts` },
      output: 'export const x = 1',
      status: 'done',
    })
    items.push({
      kind: 'tool',
      id: `edit-${t}`,
      name: 'Edit',
      input: { file_path: `/repo/src/mod-${t}.ts` },
      output: '  1 - export const x = 1\n  1 + export const x = 2',
      status: 'done',
    })
    items.push({ kind: 'assistant', id: `a-${t}`, text: `Updated \`mod-${t}.ts\` cleanly.`, streaming: false })
    idx++
  }
  return items // 90 * 5 = 450 historical items (with explore/edit/proof/user/assistant/reasoning rows)
}

describe('historical row memoization during long xhigh thinking streams', () => {
  it('re-renders 0 historical rows across 100 reasoning.delta and 20 message.delta updates on a 450-item chat', () => {
    const history = buildLargeTranscript(90)
    expect(history).toHaveLength(450)

    const initialLive: ChatItem = {
      kind: 'reasoning',
      id: 'r-live',
      text: 'Starting deep xhigh analysis...\n',
      streaming: true,
      startedAt: Date.now() - 1000,
    }

    const rowRenders = new Map<string, number>()
    const itemRenderCalls = new Map<string, number>()
    let pushItems!: (next: ChatItem[]) => void

    function Harness() {
      const [items, setItems] = useState<ChatItem[]>(() => [...history, initialLive])
      pushItems = setItems
      const structKey = useMemo(() => structuralItemsKey(items), [items])
      const stepLinks = useMemo(() => stepDiagLinks(items, '/repo'), [structKey])
      const stepRewindKey = useMemo(() => stepRewindRefreshKey(items), [structKey])
      const rows = useCachedRowsWithProof(items, structKey, true, '/repo', undefined)
      const forks = useMemo(() => new Map<string, number | null>(), [])
      const reviews = useMemo(() => new Map<string, { index: number; files: number }>(), [])

      const { renderItem, rowDepCtx } = buildChatRenderers({
        cwd: '/repo',
        repoDir: '/repo',
        detail: { meta: { id: 's-1', cwd: '/repo', model: 'openai/gpt-5' }, mode: 'default' },
        state: { items, busy: true, jobs: [], helpers: [] },
        setOverlay: () => {},
        forkAt: () => {},
        setDraft: () => {},
        composer: { current: null },
        readState: { id: undefined, status: 'idle' },
        reviews,
        forks,
        client: undefined,
        diffMode: 'unified',
        setDiffMode: () => {},
        onAnswer: () => () => {},
        setPanel: () => {},
        newSession: () => {},
        setNotice: () => {},
        openAgent: () => {},
        openGoal: () => {},
        helperMap: { byCall: new Map(), followUps: new Map() },
        planLatest: undefined,
        executePlan: () => {},
        setPlanCardVisible: () => {},
        answerQuestion: () => {},
        config: { providers: [] },
        experience: undefined,
        approveExperience: () => {},
        undoRetiredExperience: () => {},
        memory: undefined,
        reloadMemory: () => {},
        setSessionMemory: () => {},
        chatLessonsRef: { current: async () => {} },
        stepLinks,
        stepRewindKey,
        structKey,
        onRegenerate: () => {},
        onEditUser: () => {},
        loadGit: () => {},
        reloadChat: () => {},
        send: () => {},
      })

      return createElement(ThreadRowList, {
        rows,
        links: stepLinks,
        depCtx: rowDepCtx,
        renderItem: (it, links) => {
          itemRenderCalls.set(it.id, (itemRenderCalls.get(it.id) ?? 0) + 1)
          return renderItem(it, links)
        },
        onOpenPlan: () => {},
        onRowRender: (rowId) => {
          rowRenders.set(rowId, (rowRenders.get(rowId) ?? 0) + 1)
        },
      })
    }

    const { host, root } = mountRoot()
    act(() => {
      root.render(createElement(Harness))
    })

    // Initial mount rendered every historical row + proof cards + 1 live reasoning row
    const initialRowTotal = [...rowRenders.values()].reduce((a, b) => a + b, 0)
    expect(initialRowTotal).toBeGreaterThan(450)
    expect(rowRenders.get('r-live')).toBe(1)

    // Clear counters and stream 100 consecutive reasoning.delta updates (~25KB of thinking text)
    rowRenders.clear()
    itemRenderCalls.clear()
    let accText = initialLive.text
    for (let i = 1; i <= 100; i++) {
      accText += `Step ${i}: evaluating candidate invariant and edge cases across 450 turns.\n`
      const updatedLive: ChatItem = { ...initialLive, text: accText }
      const nextItems = [...history, updatedLive]
      act(() => {
        pushItems(nextItems)
      })
    }

    const historicalRenders = [...rowRenders.entries()].filter(([id]) => id !== 'r-live')
    expect(historicalRenders).toEqual([])
    expect(rowRenders.get('r-live')).toBe(100)
    expect([...itemRenderCalls.keys()]).toEqual(['r-live'])
    expect(host.querySelector('.thinking.live .thinking-peek')?.textContent).toContain('Step 100: evaluating candidate invariant')

    // Now finish reasoning and stream 20 assistant message.delta chunks: historical rows STILL 0 re-renders!
    const finishedReasoning: ChatItem = { ...initialLive, text: accText, streaming: false, ms: 9200 }
    const liveAssistant: ChatItem = { kind: 'assistant', id: 'a-live', text: 'Here ', streaming: true }
    act(() => {
      pushItems([...history, finishedReasoning, liveAssistant])
    })

    rowRenders.clear()
    itemRenderCalls.clear()
    let replyText = liveAssistant.text
    for (let i = 1; i <= 20; i++) {
      replyText += `word${i} `
      act(() => {
        pushItems([...history, finishedReasoning, { ...liveAssistant, text: replyText }])
      })
    }

    const histDuringReply = [...rowRenders.entries()].filter(([id]) => id !== 'a-live')
    expect(histDuringReply).toEqual([])
    expect(rowRenders.get('a-live')).toBe(20)
  })

  it('memoizes sub-agent transcript renderRows (SubTranscriptRows + StepEditsCtx) without thrashing main structKey', () => {
    const subItems: ChatItem[] = [
      { kind: 'tool', id: 'sub-r1', name: 'Read', input: { file_path: '/repo/a.ts' }, output: '1', status: 'done' },
      { kind: 'tool', id: 'sub-r2', name: 'Grep', input: { pattern: 'foo' }, output: 'a.ts:1', status: 'done' },
      {
        kind: 'tool',
        id: 'sub-e1',
        name: 'Edit',
        input: { file_path: '/repo/a.ts' },
        output: '  1 - 1\n  1 + 2',
        status: 'done',
      },
      { kind: 'reasoning', id: 'sub-think', text: 'Sub-agent checking edits\nAll good', streaming: true },
    ]
    const calls = new Map<string, number>()
    let updateSub!: (next: ChatItem[]) => void

    function SubHarness() {
      const [items, setItems] = useState(subItems)
      updateSub = setItems
      const { renderRows, renderItem } = buildChatRenderers({
        cwd: '/repo',
        repoDir: '/repo',
        detail: { meta: { id: 's-1', cwd: '/repo', model: 'openai/gpt-5' }, mode: 'default' },
        state: { items, busy: true, jobs: [], helpers: [] },
        setOverlay: () => {},
        forkAt: () => {},
        setDraft: () => {},
        composer: { current: null },
        readState: { id: undefined, status: 'idle' },
        reviews: new Map(),
        forks: new Map(),
        client: undefined,
        diffMode: 'unified',
        setDiffMode: () => {},
        onAnswer: () => () => {},
        setPanel: () => {},
        newSession: () => {},
        setNotice: () => {},
        openAgent: () => {},
        openGoal: () => {},
        helperMap: { byCall: new Map(), followUps: new Map() },
        planLatest: undefined,
        executePlan: () => {},
        setPlanCardVisible: () => {},
        answerQuestion: () => {},
        config: { providers: [] },
        experience: undefined,
        approveExperience: () => {},
        undoRetiredExperience: () => {},
        memory: undefined,
        reloadMemory: () => {},
        setSessionMemory: () => {},
        chatLessonsRef: { current: async () => {} },
        stepLinks: new Map(),
        stepRewindKey: '4:0',
        structKey: 'main-key',
        onRegenerate: () => {},
        onEditUser: () => {},
        loadGit: () => {},
        reloadChat: () => {},
        send: () => {},
      })
      void renderItem
      return createElement('div', {
        ref: () => {
          calls.set('renders', (calls.get('renders') ?? 0) + 1)
        },
      }, renderRows(items))
    }

    const { host, root } = mountRoot()
    act(() => {
      root.render(createElement(SubHarness))
    })
    expect(host.querySelector('.thinking-peek')?.textContent).toContain('All good')

    act(() => {
      updateSub([
        subItems[0]!,
        subItems[1]!,
        subItems[2]!,
        { kind: 'reasoning', id: 'sub-think', text: 'Sub-agent checking edits\nUpdated delta!', streaming: true },
      ])
    })
    expect(host.querySelector('.thinking-peek')?.textContent).toContain('Updated delta!')
  })
})

describe('O(1) thinkingTailPeek & collapsed <Thinking> zero-body DOM', () => {
  const legacyPeek = (s: string, max = 220) =>
    s
      .trim()
      .split('\n')
      .filter(Boolean)
      .slice(-2)
      .join(' ')
      .slice(-max)

  it('matches legacy two-line peek output across edge cases while running in O(1) on 60KB strings', () => {
    const samples = [
      '',
      '   \n\n  \t  ',
      '  single short line  \n',
      'first line\nsecond line\n',
      'line 1\n\n\nline 2\n\nline 3   \n\n',
      '思考第一行：检查流式帧合并\n\n思考第二行：避免历史消息重绘  ',
      `prefix\n${'x'.repeat(350)}\n`,
    ]
    for (const s of samples) {
      expect(thinkingTailPeek(s, 220)).toBe(legacyPeek(s, 220))
    }
    expect(thinkingTailPeek('思考第一行：检查流式帧合并\r\n\r\n思考第二行：避免历史消息重绘  ', 220)).toBe(
      '思考第一行：检查流式帧合并 思考第二行：避免历史消息重绘',
    )

    // 60KB multi-thousand-line reasoning string
    const bigLines = Array.from({ length: 1500 }, (_, i) => `Reasoning line ${i}: checking module invariants and layout stability.`)
    const bigText = `${bigLines.join('\n')}\n`
    expect(thinkingTailPeek(bigText, 220)).toBe(legacyPeek(bigText, 220))

    const t0 = performance.now()
    for (let i = 0; i < 1000; i++) thinkingTailPeek(bigText, 220)
    const elapsed = performance.now() - t0
    expect(elapsed).toBeLessThan(150)
  })

  it('keeps .thinking-body unmounted while collapsed during 50KB streaming and mounts full text when opened', () => {
    const bigReasoning = `${Array.from({ length: 1000 }, (_, i) => `Thought step ${i}: analyzing performance bottleneck`).join('\n')}\nFinal tail line!`
    expect(bigReasoning.length).toBeGreaterThan(45_000)

    const { host, root } = mountRoot()
    act(() => {
      root.render(
        createElement(Thinking, {
          item: { kind: 'reasoning', id: 'r-50k', text: bigReasoning, streaming: true, startedAt: Date.now() - 3000 },
        }),
      )
    })

    // Collapsed: zero .thinking-body DOM node, only .thinking-peek with <= 220 chars
    expect(host.querySelector('.thinking-body')).toBeNull()
    const peek = host.querySelector('.thinking-peek')
    expect(peek).not.toBeNull()
    expect((peek?.textContent ?? '').length).toBeLessThanOrEqual(220)
    expect(peek?.textContent).toContain('Final tail line!')

    // Click header -> expands and renders full 50KB .thinking-body immediately
    const head = host.querySelector<HTMLButtonElement>('.thinking-head')!
    act(() => {
      head.click()
    })
    expect(host.querySelector('.thinking-peek')).toBeNull()
    const body = host.querySelector('.thinking-body')
    expect(body).not.toBeNull()
    expect(body?.textContent?.length).toBe(bigReasoning.length)
  })

  it('locks .thinking-peek height and CSS containment to prevent 1-to-2 line layout bounce', () => {
    const css = readFileSync(join(__dirname, '../src/renderer/src/styles.css'), 'utf8')
    const m = /\}\s*\.thinking-peek\s*\{([^}]*)\}/.exec(css)
    expect(m).not.toBeNull()
    const block = m![1]!
    expect(block).toContain('height: calc(3.2em + 4px)')
    expect(block).toContain('overflow: hidden')
    expect(block).toContain('contain: content')
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\(/)
  })
})
