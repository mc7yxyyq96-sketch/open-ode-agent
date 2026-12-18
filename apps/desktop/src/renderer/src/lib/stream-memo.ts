import type { ChatItem } from '@ode/client'
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { groupRows, type Row, type ToolItem } from './group'

function itemSig(it: ChatItem): string {
  switch (it.kind) {
    case 'assistant':
    case 'reasoning':
      return `${it.id}:${it.kind}:${it.streaming ? 1 : 0}`
    case 'tool': {
      const ag = it.agent
        ? `:${it.agent.status}:${it.agent.control ?? ''}:${it.agent.items.some((c) => c.status === 'awaiting') ? 1 : 0}:${it.agent.items.filter((c) => c.status !== 'running' && c.status !== 'awaiting').length}`
        : ''
      return `${it.id}:t:${it.name}:${it.status}:${it.agent?.items?.length ?? 0}${ag}`
    }
    case 'notice':
      return `${it.id}:n:${it.rewind ? `${it.rewind.undone ? 1 : 0}` : it.resume ? 'r' : it.settings ? 's' : 't'}`
    case 'user':
      return `${it.id}:u:${it.index ?? ''}:${it.blocked ? 1 : 0}:${it.steered ? 1 : 0}`
    default:
      return `${it.id}:${it.kind}`
  }
}

export interface StructuralKeyMemo {
  keyOf: (items: readonly ChatItem[]) => string
}

/** Per-transcript memoized structural signature so sub-agent transcripts do not thrash the main cache. */
export function createStructuralKeyMemo(): StructuralKeyMemo {
  let cachedItems: readonly ChatItem[] | undefined
  let cachedPrefix = ''
  return {
    keyOf(items: readonly ChatItem[]): string {
      const n = items.length
      if (n === 0) return '0'
      if (cachedItems && cachedItems.length === n) {
        let samePrefix = true
        for (let i = 0; i < n - 1; i++) {
          if (cachedItems[i] !== items[i]) {
            samePrefix = false
            break
          }
        }
        if (samePrefix) {
          cachedItems = items
          return `${n}|${cachedPrefix}|${itemSig(items[n - 1]!)}`
        }
      }
      const parts: string[] = []
      for (let i = 0; i < n - 1; i++) parts.push(itemSig(items[i]!))
      cachedPrefix = parts.join(',')
      cachedItems = items
      return `${n}|${cachedPrefix}|${itemSig(items[n - 1]!)}`
    },
  }
}

const defaultStructuralMemo = createStructuralKeyMemo()

/**
 * Structural signature of `items` that stays constant across streaming text/reasoning deltas,
 * avoiding 7-10x O(N) full-array scans per SSE token on 400+ message chats while still invalidating
 * immediately whenever items are added/removed, streaming finishes, or tool/rewind status changes.
 */
export function structuralItemsKey(items: readonly ChatItem[]): string {
  return defaultStructuralMemo.keyOf(items)
}

/** Memo-friendly refreshKey for StepRewindProvider (`length:undoneCount`). */
export function stepRewindRefreshKey(items: readonly ChatItem[]): string {
  let undone = 0
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (it.kind === 'notice' && it.rewind?.undone) undone++
  }
  return `${items.length}:${undone}`
}

export interface StreamDeltaLike {
  type: string
  text?: unknown
  id?: string | number
  seq?: number
  agent?: { toolCallId?: string }
}

export interface RafEventBatcher<E extends StreamDeltaLike> {
  push: (event: E) => void
  flush: () => void
  cancel: () => void
}

export interface RafBatcherOptions {
  schedule?: (cb: () => void) => number
  cancelSchedule?: (handle: number) => void
}

const BATCHABLE_DELTAS = new Set(['reasoning.delta', 'message.delta', 'text.delta'])

function canCoalesce<E extends StreamDeltaLike>(prev: E, next: E): boolean {
  if (prev.type !== next.type || prev.id !== next.id) return false
  if ((prev.agent?.toolCallId ?? '') !== (next.agent?.toolCallId ?? '')) return false
  if (typeof prev.seq === 'number' && typeof next.seq === 'number' && next.seq <= prev.seq) return false
  return true
}

/**
 * Coalesces consecutive `reasoning.delta` / `message.delta` / `text.delta` SSE chunks into at most
 * one React dispatch per animation frame (~60fps), while flushing synchronously before any structural
 * event (`reasoning.done`, `message.done`, `tool.*`, `permission.*`, `done`, etc.) to preserve order.
 */
export function createRafEventBatcher<E extends StreamDeltaLike>(
  deliver: (event: E) => void,
  opts?: RafBatcherOptions,
): RafEventBatcher<E> {
  const schedule =
    opts?.schedule ??
    (typeof requestAnimationFrame === 'function'
      ? (cb: () => void) => requestAnimationFrame(cb)
      : (cb: () => void) => setTimeout(cb, 16) as unknown as number)
  const cancelSchedule =
    opts?.cancelSchedule ??
    (typeof cancelAnimationFrame === 'function'
      ? (id: number) => cancelAnimationFrame(id)
      : (id: number) => clearTimeout(id))

  let pending: E | null = null
  let handle: number | null = null

  const flush = () => {
    if (handle !== null) {
      cancelSchedule(handle)
      handle = null
    }
    if (pending !== null) {
      const out = pending
      pending = null
      deliver(out)
    }
  }

  const cancel = () => {
    if (handle !== null) {
      cancelSchedule(handle)
      handle = null
    }
    pending = null
  }

  const push = (event: E) => {
    if (BATCHABLE_DELTAS.has(event.type) && typeof event.text === 'string') {
      if (pending !== null && canCoalesce(pending, event)) {
        pending = {
          ...pending,
          text: (typeof pending.text === 'string' ? pending.text : '') + event.text,
          ...(typeof event.seq === 'number' ? { seq: event.seq } : {}),
        }
        return
      }
      if (pending !== null) flush()
      pending = event
      handle = schedule(() => {
        handle = null
        const out = pending
        pending = null
        if (out !== null) deliver(out)
      })
      return
    }
    flush()
    deliver(event)
  }

  return { push, flush, cancel }
}

function isTrailingWs(text: string, idx: number): boolean {
  const c = text.charCodeAt(idx)
  return c <= 32 || (c >= 0x00a0 && /\s/.test(text[idx]!))
}

/**
 * O(1) tail-window preview of streaming reasoning text: scans only the trailing ~660 non-whitespace
 * characters instead of `.trim().split('\n')` across 30KB-100KB strings on every animation frame.
 */
export function thinkingTailPeek(text: string, maxChars = 220): string {
  if (!text || maxChars <= 0) return ''
  let end = text.length
  while (end > 0 && isTrailingWs(text, end - 1)) end--
  if (end === 0) return ''
  const winSize = Math.max(660, maxChars * 3)
  const start = Math.max(0, end - winSize)
  const win = start === 0 ? text.slice(0, end).trimStart() : text.slice(start, end)
  const lines = win.split(/\r?\n/).filter(Boolean)
  if (lines.length === 0) return ''
  const joined = lines.length >= 2 ? `${lines[lines.length - 2]} ${lines[lines.length - 1]}` : lines[0]!
  return joined.length > maxChars ? joined.slice(-maxChars) : joined
}

function sameRow(a: Row, b: Row): boolean {
  if (a.kind !== b.kind || a.id !== b.id) return false
  if (a.kind === 'item' && b.kind === 'item') return a.item === b.item
  if (a.kind === 'todo' && b.kind === 'todo') return a.item === b.item
  if (a.kind === 'explore' && b.kind === 'explore') {
    return a.items.length === b.items.length && a.items.every((t, i) => t === b.items[i])
  }
  return false
}

function reusePrevRows(prevRows: Row[], nextRows: Row[]): Row[] {
  if (prevRows.length === 0) return nextRows
  const byId = new Map<string, Row>()
  for (let i = 0; i < prevRows.length; i++) byId.set(prevRows[i]!.id, prevRows[i]!)
  return nextRows.map((r) => {
    const old = byId.get(r.id)
    return old && sameRow(old, r) ? old : r
  })
}

function patchStreamingRows(prevRows: Row[], prevItems: readonly ChatItem[], nextItems: readonly ChatItem[]): Row[] {
  const changed = new Map<string, ChatItem>()
  for (let i = 0; i < nextItems.length; i++) {
    const next = nextItems[i]!
    if (prevItems[i] !== next) changed.set(next.id, next)
  }
  if (changed.size === 0) return prevRows
  let mutated = false
  const out = prevRows.map((r): Row => {
    if (r.kind === 'item') {
      const next = changed.get(r.id)
      if (!next || next === r.item) return r
      mutated = true
      return { kind: 'item', id: r.id, item: next }
    }
    if (r.kind === 'todo') {
      const next = changed.get(r.id)
      if (!next || next.kind !== 'tool' || next === r.item) return r
      mutated = true
      return { kind: 'todo', id: r.id, item: next }
    }
    if (r.kind === 'explore') {
      if (!r.items.some((t) => changed.has(t.id))) return r
      mutated = true
      return { kind: 'explore', id: r.id, items: r.items.map((t) => (changed.get(t.id) as ToolItem | undefined) ?? t) }
    }
    return r
  })
  return mutated ? out : prevRows
}

interface RowCacheState {
  key: string
  items: readonly ChatItem[]
  rows: Row[]
}

/** O(1) streaming-delta row cache for sub-agent / panel transcripts (`groupRows` without proof cards). */
export function useCachedGroupRows(items: readonly ChatItem[], structKey: string): Row[] {
  const ref = useRef<RowCacheState | null>(null)
  const prev = ref.current
  if (prev && prev.items === items && prev.key === structKey) return prev.rows
  if (prev && prev.key === structKey && prev.items.length === items.length) {
    const rows = patchStreamingRows(prev.rows, prev.items, items)
    ref.current = { key: structKey, items, rows }
    return rows
  }
  const fresh = groupRows(items as ChatItem[])
  const rows = prev ? reusePrevRows(prev.rows, fresh) : fresh
  ref.current = { key: structKey, items, rows }
  return rows
}

export const STICK_BOTTOM_PX = 80

export interface StickScrollState {
  wasStick: boolean
  scrollTop: number
  peakScrollTop: number
  scrollHeight: number
  clientHeight: number
}

/**
 * Pure scroll-pin decision for `.transcript`:
 * - Within `STICK_BOTTOM_PX` (80px) of the bottom -> always `true` (attaches to bottom).
 * - Already detached (`!wasStick`) and `>= 80px` from bottom -> stays `false`.
 * - Currently attached (`wasStick`) and `>= 80px` from bottom -> only detaches (`false`) if `scrollTop`
 *   actually moved upward (`scrollTop < peakScrollTop - 4`), never when content expanded downward below.
 */
export function computeNextStick(s: StickScrollState): boolean {
  const dist = s.scrollHeight - s.scrollTop - s.clientHeight
  if (dist < STICK_BOTTOM_PX) return true
  if (!s.wasStick) return false
  return s.scrollTop >= s.peakScrollTop - 4
}

/**
 * Sticky bottom scroll: synchronous on structural turn changes (zero flash on session open / send),
 * RAF-coalesced during token streaming and `.thread` height growth, with upward-scroll detach protection.
 */
export function useStickyStreamScroll(
  scroller: RefObject<HTMLElement | null>,
  stick: RefObject<boolean>,
  items: readonly ChatItem[],
  busy: boolean,
  structKey: string,
): (e: { currentTarget: HTMLElement }) => void {
  const prevStruct = useRef('')
  const peakTop = useRef(0)
  const raf = useRef<number | null>(null)

  const pinNow = useCallback((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight
    peakTop.current = el.scrollTop
  }, [])

  const schedulePin = useCallback(() => {
    if (raf.current !== null) return
    if (typeof requestAnimationFrame === 'function') {
      raf.current = requestAnimationFrame(() => {
        raf.current = null
        const cur = scroller.current
        if (cur && stick.current) pinNow(cur)
      })
    } else if (scroller.current && stick.current) {
      pinNow(scroller.current)
    }
  }, [scroller, stick, pinNow])

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !stick.current) {
      prevStruct.current = structKey
      return
    }
    if (prevStruct.current !== structKey) {
      prevStruct.current = structKey
      if (raf.current !== null) {
        cancelAnimationFrame(raf.current)
        raf.current = null
      }
      pinNow(el)
      return
    }
    schedulePin()
  }, [scroller, stick, items, busy, structKey, pinNow, schedulePin])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < -2) {
        if (raf.current !== null) {
          cancelAnimationFrame(raf.current)
          raf.current = null
        }
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight
        if (dist >= 16 || e.deltaY < -12) stick.current = false
      }
    }
    el.addEventListener('wheel', onWheel, { passive: true })

    const thread = el.firstElementChild
    let lastThreadH = thread?.getBoundingClientRect().height ?? 0
    let lastClientH = el.clientHeight
    const ro =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            const th = thread?.getBoundingClientRect().height ?? 0
            const ch = el.clientHeight
            const changed = Math.abs(th - lastThreadH) > 1 || Math.abs(ch - lastClientH) > 1
            lastThreadH = th
            lastClientH = ch
            if (changed && stick.current) schedulePin()
          })
    ro?.observe(el)
    if (thread) ro?.observe(thread)

    return () => {
      el.removeEventListener('wheel', onWheel)
      ro?.disconnect()
    }
  }, [scroller, stick, schedulePin])

  useEffect(
    () => () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current)
    },
    [],
  )

  return useCallback(
    (e: { currentTarget: HTMLElement }) => {
      const el = e.currentTarget
      const top = el.scrollTop
      if (stick.current && top > peakTop.current) peakTop.current = top
      const next = computeNextStick({
        wasStick: stick.current,
        scrollTop: top,
        peakScrollTop: peakTop.current,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      })
      stick.current = next
      if (next && el.scrollHeight - top - el.clientHeight < STICK_BOTTOM_PX) {
        peakTop.current = top
      }
    },
    [stick],
  )
}
