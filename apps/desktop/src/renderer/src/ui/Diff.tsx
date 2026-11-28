import type { DiffLine } from '@ode/client'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  changeBlocks,
  currentBlock,
  jumpScrollTop,
  mapClickScrollTop,
  minimapMarks,
  minimapThumb,
  NAV_CONTEXT,
  navKey,
  navLabel,
  rowAt,
  showNav,
  splitNavRows,
  stepBlock,
  unifiedNavRows,
  type ChangeBlock,
} from '../lib/diff-nav'
import { prefersReducedMotion } from '../lib/motion'
import { t as tr } from '../i18n'
import { langFromPath, pairsAsync, SYNC_PAIRS, type Tok } from '../lib/highlight'
import { sameWindow, VIRTUAL_MIN, visibleWindow, type Window } from '../lib/virtual'
import { markTokens, pairedRanges, splitRows, type Range } from '../lib/worddiff'
import { gapCount, gapLabel } from '../lib/diff-gap'
import { lineScopes, scopePath, stickyAt, stickyFor, type Scope } from '../lib/diff-scope'
import { TokLine } from './Code'
import { useInView, useTokens } from './hooks'

export type DiffMode = 'unified' | 'split'

export const diffStat = (lines: DiffLine[]) => ({ adds: lines.filter((l) => l.sign === '+').length, dels: lines.filter((l) => l.sign === '-').length })

type RowToks = (Tok & { mark?: boolean })[] | undefined
const cls = (l: DiffLine) => (l.sign === '+' ? 'add' : l.sign === '-' ? 'del' : l.sign === '…' ? 'gap' : 'ctx')
/** px; replaced by the measured height of the first rendered row */
const ROW_GUESS = 12.5 * 1.55
const PAD = 6

/** Word-diff pairs: synchronous for small diffs, computed in the highlight worker for big ones. */
function usePairs(lines: DiffLine[], enabled: boolean) {
  const changed = useMemo(() => lines.reduce((n, l) => n + (l.sign === '+' || l.sign === '-' ? 1 : 0), 0), [lines])
  const small = changed <= SYNC_PAIRS
  const sync = useMemo(() => (small ? pairedRanges(lines) : undefined), [lines, small])
  const [big, setBig] = useState<Map<number, Range[]>>()
  useEffect(() => {
    if (small || !enabled) return
    let live = true
    pairsAsync(lines).then((m) => live && setBig(m), () => {})
    return () => {
      live = false
    }
  }, [lines, small, enabled])
  return sync ?? big
}

/** BL-041 review hooks: folded runs that expand on click, and line picking for comments. */
export interface DiffInteract {
  /** a fold row (`fold.id`) was clicked */
  onExpand?(id: number): void
  /** the line-number gutter of row `i` (index into `lines`) was clicked */
  onPick?(i: number, e: React.MouseEvent): void
  /** BL-106b: without comment picking, the gutter of row `i` opens the code peek at that line (BL-106c: with picking, Alt-click) */
  onPeek?(i: number): void
  selected?: ReadonlySet<number>
  commented?: ReadonlySet<number>
  /** BL-259: a language-server problem on this row (edit cards with auto-diagnostics): coloured gutter + tooltip */
  problem?(l: DiffLine): { sev: 'error' | 'warning'; title: string } | undefined
}
type Fold = { id: number; hidden: number }
const foldOf = (l: DiffLine) => (l as DiffLine & { fold?: Fold }).fold

function GapRow({ l, h, split, onExpand }: { l: DiffLine; h?: number; split?: boolean; onExpand?(id: number): void }) {
  const f = foldOf(l)
  const label = gapLabel(l.text)
  if (f && onExpand)
    return (
      <button type="button" className={`${split ? 'sr' : 'dl'} gap fold`} style={h ? { height: h } : undefined} onClick={() => onExpand(f.id)} title={tr('Show these unchanged lines')}>
        <span className="fold-ic" aria-hidden>
          ⇕
        </span>
        <span className="gap-text">{label}</span>
      </button>
    )
  return (
    // BL-103b: a core hunk gap ("… 12 unchanged lines") between the changes of an Edit/Write card
    <div className={`${split ? 'sr' : 'dl'} gap${!f && gapCount(l.text) !== undefined ? ' hunk-gap' : ''}`} style={h ? { height: h } : undefined}>
      {!f && gapCount(l.text) !== undefined && (
        <span className="fold-ic" aria-hidden>
          ⋯
        </span>
      )}
      <span className="gap-text">{split && !f && gapCount(l.text) === undefined ? '⋯' : label}</span>
    </div>
  )
}

const pickable = (l: DiffLine | undefined) => !!l && l.sign !== '…' && !!l.n
/** BL-106c: with both comment picking and peeking (review dialog), Alt/⌥-click peeks */
const pickTitle = (x: DiffInteract) => `Comment on this line (Shift-click to extend${x.onPeek ? `, ${/Mac/.test(globalThis.navigator?.platform ?? '') ? '⌥' : 'Alt'}-click to peek the file` : ''})`
const pickOrPeek = (x: DiffInteract, i: number, e: React.MouseEvent) => (e.altKey && x.onPeek ? x.onPeek(i) : x.onPick!(i, e))

const UnifiedRow = memo(function UnifiedRow({ l, i, toks, h, x, sel, com }: { l: DiffLine; i: number; toks: RowToks; h?: number; x?: DiffInteract; sel?: boolean; com?: boolean }) {
  if (l.sign === '…') return <GapRow l={l} h={h} onExpand={x?.onExpand} />
  const prob = x?.problem?.(l)
  return (
    <div className={`dl ${cls(l)}${sel ? ' sel' : ''}${com ? ' commented' : ''}${prob ? ` prob-${prob.sev === 'error' ? 'err' : 'warn'}` : ''}`} title={prob?.title}>
      {x?.onPick && pickable(l) ? (
        <span className="ln pick" role="button" tabIndex={-1} title={pickTitle(x)} onMouseDown={(e) => e.preventDefault()} onClick={(e) => pickOrPeek(x, i, e)}>
          {l.n}
        </span>
      ) : x?.onPeek && pickable(l) ? (
        <button type="button" className="ln peek-ln-link" tabIndex={-1} title={tr('Peek line {n} in the file', { n: l.n! })} aria-label={tr('Peek line {n}', { n: l.n! })} onClick={() => x.onPeek!(i)}>
          {l.n}
        </button>
      ) : (
        <span className="ln">{l.n}</span>
      )}
      <span className="sg" aria-hidden>
        {l.sign === ' ' ? '' : l.sign === '-' ? '−' : '+'}
      </span>
      <span className="tx">
        <TokLine toks={toks} fallback={l.text} />
      </span>
    </div>
  )
})

const SplitRowView = memo(function SplitRowView({
  left,
  right,
  gap,
  lt,
  rt,
  h,
  li,
  ri,
  x,
  selKey,
}: {
  left?: DiffLine
  right?: DiffLine
  gap?: DiffLine
  lt: RowToks
  rt: RowToks
  h?: number
  li?: number
  ri?: number
  x?: DiffInteract
  /** changes when this row's selection/comment marks change, so memo re-renders */
  selKey?: string
}) {
  void selKey
  if (gap) return <GapRow l={gap} h={h} split onExpand={x?.onExpand} />
  return (
    <div className="sr">
      {[left, right].map((l, side) => {
        const prob = side && l ? x?.problem?.(l) : undefined
        return (
        <div key={side} title={prob?.title} className={`half ${l ? cls(l) : 'empty'}${prob ? ` prob-${prob.sev === 'error' ? 'err' : 'warn'}` : ''}${(side ? ri : li) !== undefined && x?.selected?.has((side ? ri : li)!) ? ' sel' : ''}${(side ? ri : li) !== undefined && x?.commented?.has((side ? ri : li)!) ? ' commented' : ''}`}>
          {x?.onPick && pickable(l) ? (
            <span className="ln pick" role="button" tabIndex={-1} title={pickTitle(x)} onMouseDown={(e) => e.preventDefault()} onClick={(e) => pickOrPeek(x, (side ? ri : li)!, e)}>
              {l!.n}
            </span>
          ) : x?.onPeek && pickable(l) ? (
            <button type="button" className="ln peek-ln-link" tabIndex={-1} title={tr('Peek line {n} in the file', { n: l!.n! })} aria-label={tr('Peek line {n}', { n: l!.n! })} onClick={() => x.onPeek!((side ? ri : li)!)}>
              {l!.n}
            </button>
          ) : (
            <span className="ln">{l?.n ?? ''}</span>
          )}
          <span className="tx">{l && <TokLine toks={side ? rt : lt} fallback={l.text} />}</span>
        </div>
        )
      })}
    </div>
  )
})

/**
 * Syntax-highlighted diff with intra-line word marks, unified or side by side. The old and new
 * sides are tokenized as two documents so multi-line constructs (strings, comments) color correctly.
 * BL-011: tokens and (for big diffs) word pairs come from a worker; above VIRTUAL_MIN rows only the
 * visible window plus overscan is in the DOM, so a 2,000-line diff mounts and scrolls like a short one.
 */
export function Diff({
  lines,
  file,
  mode,
  max = 20_000,
  interact,
  className = '',
  navKeys = 'focus',
}: {
  lines: DiffLine[]
  file?: string
  mode: DiffMode
  max?: number
  interact?: DiffInteract
  className?: string
  /** BL-103: n/p (and ]/[) move between changes when the diff has focus, or anywhere (review dialog) */
  navKeys?: 'focus' | 'global'
}) {
  const [ref, seen] = useInView<HTMLDivElement>()
  const lang = langFromPath(file)
  const shown = useMemo(() => lines.slice(0, max), [lines, max])
  const { oldSrc, newSrc, oldIdx, newIdx, index } = useMemo(() => {
    const oldIdx = new Map<number, number>()
    const newIdx = new Map<number, number>()
    const index = new Map<DiffLine, number>()
    const o: string[] = []
    const n: string[] = []
    shown.forEach((l, i) => {
      index.set(l, i)
      if (l.sign === '…') return
      if (l.sign !== '+') (oldIdx.set(i, o.length), o.push(l.text))
      if (l.sign !== '-') (newIdx.set(i, n.length), n.push(l.text))
    })
    return { oldSrc: o.join('\n'), newSrc: n.join('\n'), oldIdx, newIdx, index }
  }, [shown])
  const oldToks = useTokens(oldSrc, lang, seen)
  const newToks = useTokens(newSrc, lang, seen)
  const ranges = usePairs(shown, seen)
  // per-line token cache: rows keep the same token arrays across window shifts, so memo rows skip
  const toksFor = useMemo(() => {
    const memo = new Map<number, RowToks>()
    return (i: number): RowToks => {
      if (memo.has(i)) return memo.get(i)
      const l = shown[i]!
      const t = l.sign === '-' ? oldToks?.[oldIdx.get(i)!] : newToks?.[newIdx.get(i)!]
      const r = ranges?.get(i)
      const out = r ? markTokens(t ?? [{ content: l.text }], r) : t
      memo.set(i, out)
      return out
    }
  }, [shown, oldToks, newToks, oldIdx, newIdx, ranges])
  const rows = useMemo(() => (mode === 'split' ? splitRows(shown) : undefined), [mode, shown])
  // windowed rows would make the scroll width follow the widest *visible* line; pin it to the widest line
  const widest = useMemo(() => shown.reduce((w, l) => Math.max(w, l.text.replace(/\t/g, '  ').length), 0), [shown])
  const count = rows ? rows.length : shown.length
  const virtual = count > VIRTUAL_MIN

  const [rowH, setRowH] = useState(ROW_GUESS)
  const [win, setWin] = useState<Window>(() => visibleWindow({ count, rowHeight: ROW_GUESS, scrollTop: 0, viewport: 420, offset: PAD }))
  const bodyRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = bodyRef.current?.querySelector<HTMLElement>('.dl:not(.gap), .sr:not(.gap)')
    const h = row?.getBoundingClientRect().height
    if (h && Math.abs(h - rowH) > 0.01) setRowH(h)
  }, [virtual, rowH, mode, count > 0])
  useEffect(() => {
    const el = ref.current
    if (!virtual || !el) return
    let raf = 0
    const update = () => {
      raf = 0
      const next = visibleWindow({ count, rowHeight: rowH, scrollTop: el.scrollTop, viewport: el.clientHeight || 420, offset: PAD })
      setWin((w) => (sameWindow(w, next) ? w : next))
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update)
    }
    update()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [virtual, count, rowH, ref])

  // BL-103: change blocks + row geometry for the navigator (it owns its scroll state, so the rows don't re-render)
  const blocks = useMemo(() => changeBlocks(rows ? splitNavRows(rows) : unifiedNavRows(shown)), [rows, shown])
  const rowTop = useCallback(
    (k: number) => {
      const kids = bodyRef.current?.children
      if (virtual || !kids?.length) return PAD + k * rowH
      if (k >= kids.length) {
        const last = kids[kids.length - 1] as HTMLElement
        return last.offsetTop + last.offsetHeight
      }
      return (kids[Math.max(0, k)] as HTMLElement).offsetTop
    },
    [virtual, rowH],
  )
  const rowFromY = useCallback(
    (y: number) => {
      const kids = bodyRef.current?.children
      if (virtual || !kids?.length) return Math.max(0, Math.min(count - 1, Math.floor((y - PAD) / rowH)))
      return rowAt(Array.from(kids, (c) => (c as HTMLElement).offsetTop), y)
    },
    [virtual, rowH, count],
  )

  // BL-103c: enclosing class / function per line, and row ↔ line maps for the sticky scope header
  const scopes = useMemo(() => lineScopes(shown), [shown])
  const { rowLine, lineRow } = useMemo(() => {
    if (!rows) return { rowLine: (k: number) => (k < shown.length ? k : -1), lineRow: (i: number) => i }
    const rl = rows.map((r) => {
      const l = r.gap !== undefined ? r.gapLine : r.right ?? r.left
      return l ? index.get(l) ?? -1 : -1
    })
    const lr = new Map<number, number>()
    rows.forEach((r, k) => {
      for (const l of [r.left, r.right, r.gap !== undefined ? r.gapLine : undefined]) {
        const i = l ? index.get(l) : undefined
        if (i !== undefined && !lr.has(i)) lr.set(i, k)
      }
    })
    return { rowLine: (k: number) => rl[k] ?? -1, lineRow: (i: number) => lr.get(i) ?? -1 }
  }, [rows, shown, index])

  const pinnedAt = useCallback((top: number) => (top > 0 ? stickyAt(scopes, (y) => rowLine(rowFromY(y)), top, rowH).length : 0), [scopes, rowLine, rowFromY, rowH])
  const pinnedAbove = useCallback((k: number) => stickyFor(scopes, rowLine(k)).length, [scopes, rowLine])

  const start = virtual ? win.start : 0
  const end = virtual ? Math.min(win.end, count) : count
  const gapH = virtual ? rowH : undefined
  const body: React.ReactNode[] = []
  for (let k = start; k < end; k++) {
    if (rows) {
      const r = rows[k]!
      const li = r.left ? index.get(r.left) : undefined
      const ri = r.right ? index.get(r.right) : undefined
      const mark = (i: number | undefined) => (i === undefined ? '' : `${interact?.selected?.has(i) ? 's' : ''}${interact?.commented?.has(i) ? 'c' : ''}`)
      body.push(
        <SplitRowView
          key={k}
          left={r.left}
          right={r.right}
          gap={r.gap !== undefined ? r.gapLine : undefined}
          li={li}
          ri={ri}
          x={interact}
          selKey={`${mark(li)}|${mark(ri)}`}
          lt={r.left ? toksFor(index.get(r.left)!) : undefined}
          rt={r.right ? toksFor(index.get(r.right)!) : undefined}
          h={gapH}
        />,
      )
    } else body.push(<UnifiedRow key={k} l={shown[k]!} i={k} toks={toksFor(k)} h={gapH} x={interact} sel={interact?.selected?.has(k)} com={interact?.commented?.has(k)} />)
  }

  return (
    <div className={`diff-frame ${className}`}>
    <div
      className={`diff ${mode}${virtual ? ' virtual' : ''}`}
      ref={ref}
      role="table"
      tabIndex={0}
      aria-label={tr('Diff of {file}', { file: file ?? tr('file') })}
      aria-rowcount={count}
      data-rows={count}
    >
      <div
        className={rows ? 'diff-split' : 'diff-scroll'}
        ref={bodyRef}
        style={virtual && !rows ? { minWidth: `calc(${widest}ch + 78px)` } : undefined}
      >
        {virtual && <div className="diff-spacer" style={{ height: start * rowH }} aria-hidden />}
        {body}
        {virtual && <div className="diff-spacer" style={{ height: (count - end) * rowH }} aria-hidden />}
      </div>
      {lines.length > max && <div className="dl gap">… {tr('{n} more lines', { n: lines.length - max })}</div>}
    </div>
    <DiffSticky scroller={ref} scopes={scopes} lines={shown} rowLine={rowLine} lineRow={lineRow} rowTop={rowTop} rowFromY={rowFromY} rowH={rowH} toksFor={toksFor} />
    <DiffNav
      scroller={ref}
      blocks={blocks}
      count={count}
      rowH={rowH}
      rowTop={rowTop}
      rowFromY={rowFromY}
      keys={navKeys}
      pinnedAt={pinnedAt}
      pinnedAbove={pinnedAbove}
    />
    </div>
  )
}

type Geo = { top: number; client: number; height: number; sbw: number }

/**
 * BL-103: overview minimap (changes as coloured ticks, the viewport as a thumb; click or drag to
 * scroll, click a tick to jump), a "3 of 8" pill with previous/next buttons, n/p and ]/[ keys, and a
 * short highlight on the change you land on. Shown only when the diff scrolls.
 */
function DiffNav({
  scroller,
  blocks,
  count,
  rowH,
  rowTop,
  rowFromY,
  keys,
  pinnedAt = () => 0,
  pinnedAbove = () => 0,
}: {
  scroller: React.RefObject<HTMLDivElement | null>
  /** BL-103c: sticky scope rows covering the top at a scroll offset / above row k after a jump */
  pinnedAt?(scrollTop: number): number
  pinnedAbove?(k: number): number
  blocks: ChangeBlock[]
  count: number
  rowH: number
  rowTop(k: number): number
  rowFromY(y: number): number
  keys: 'focus' | 'global'
}) {
  const [geo, setGeo] = useState<Geo>({ top: 0, client: 0, height: 0, sbw: 0 })
  const [pin, setPin] = useState<{ idx: number; top: number }>()
  const [flash, setFlash] = useState<{ top: number; height: number; key: number }>()
  const jumping = useRef(false)
  const pinRef = useRef(pin)
  pinRef.current = pin

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let raf = 0
    const measure = () => {
      raf = 0
      const next = { top: el.scrollTop, client: el.clientHeight, height: el.scrollHeight, sbw: el.offsetWidth - el.clientWidth }
      setGeo((g) => (g.top === next.top && g.client === next.client && g.height === next.height && g.sbw === next.sbw ? g : next))
      const p = pinRef.current
      if (p && !jumping.current && Math.abs(el.scrollTop - p.top) > Math.max(4, rowH)) setPin(undefined)
    }
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure)
    }
    const ended = () => {
      jumping.current = false
      schedule()
    }
    measure()
    el.addEventListener('scroll', schedule, { passive: true })
    el.addEventListener('scrollend', ended)
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : undefined
    ro?.observe(el)
    if (el.firstElementChild) ro?.observe(el.firstElementChild)
    return () => {
      el.removeEventListener('scroll', schedule)
      el.removeEventListener('scrollend', ended)
      ro?.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [scroller, rowH])
  // a different diff (file / layout): forget where we were
  useEffect(() => setPin(undefined), [blocks])

  const overflows = geo.height > geo.client + 2 && geo.client > 0
  const visible = showNav(blocks.length, overflows)
  const anchor = rowFromY(geo.top + (NAV_CONTEXT + pinnedAt(geo.top)) * rowH + rowH / 2)
  const cur = currentBlock(blocks, anchor, pin?.idx)

  const jump = useCallback(
    (idx: number) => {
      const el = scroller.current
      const b = blocks[idx]
      if (!el || !b) return
      const y = rowTop(b.start)
      const top = jumpScrollTop(y, rowH, el.scrollHeight - el.clientHeight, NAV_CONTEXT + pinnedAbove(Math.max(0, b.start - NAV_CONTEXT)))
      const smooth = !prefersReducedMotion() && Math.abs(el.scrollTop - top) > 1
      jumping.current = smooth
      if (smooth) setTimeout(() => (jumping.current = false), 900)
      el.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' })
      setPin({ idx, top })
      setFlash((f) => ({ top: y, height: Math.max(rowH, rowTop(b.end) - y), key: (f?.key ?? 0) + 1 }))
    },
    [scroller, blocks, rowTop, rowH, pinnedAbove],
  )
  const step = useCallback(
    (dir: 1 | -1) => {
      const el = scroller.current
      if (!el) return
      const a = rowFromY(el.scrollTop + (NAV_CONTEXT + pinnedAt(el.scrollTop)) * rowH + rowH / 2)
      const t = stepBlock(blocks, a, dir, pinRef.current?.idx)
      if (t >= 0) jump(t)
    },
    [scroller, blocks, rowFromY, rowH, jump, pinnedAt],
  )

  useEffect(() => {
    if (!visible) return
    const el = scroller.current
    const target: EventTarget | null = keys === 'global' ? window : el
    if (!target) return
    const h = (ev: Event) => {
      const e = ev as KeyboardEvent
      if (e.defaultPrevented) return
      const t = e.target
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.isContentEditable)) return
      const d = navKey(e)
      if (!d) return
      e.preventDefault()
      step(d)
    }
    target.addEventListener('keydown', h)
    return () => target.removeEventListener('keydown', h)
  }, [visible, keys, scroller, step])

  const marks = useMemo(() => minimapMarks(blocks, count), [blocks, count])
  const drag = useRef(false)
  if (!visible) return null
  const thumb = minimapThumb(geo.top, geo.client, geo.height)
  const fromPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)))
  }
  const scrollToFrac = (f: number) => {
    const el = scroller.current
    if (el) el.scrollTop = mapClickScrollTop(f, el.clientHeight, el.scrollHeight)
  }
  const prev = stepBlock(blocks, anchor, -1, pin?.idx)
  const next = stepBlock(blocks, anchor, 1, pin?.idx)
  const b = cur >= 0 ? blocks[cur] : undefined
  return (
    <>
      <div
        className="diff-map"
        style={{ right: geo.sbw }}
        aria-hidden
        title={tr('Changes in this diff — click to jump')}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.preventDefault()
          const f = fromPointer(e)
          const h = e.currentTarget.getBoundingClientRect().height || 1
          const hit = marks.find((m) => f >= m.top - 4 / h && f <= m.top + m.height + 4 / h)
          if (hit) return jump(hit.block)
          drag.current = true
          e.currentTarget.setPointerCapture?.(e.pointerId)
          scrollToFrac(f)
        }}
        onPointerMove={(e) => drag.current && scrollToFrac(fromPointer(e))}
        onPointerUp={() => (drag.current = false)}
        onPointerCancel={() => (drag.current = false)}
      >
        <div className="dm-thumb" style={{ top: `${thumb.top * 100}%`, height: `${thumb.height * 100}%` }} />
        {marks.map((m) => (
          <div
            key={m.block}
            className={`dm-mark ${m.kind}${b && m.block === cur ? ' on' : ''}`}
            style={{ top: `${m.top * 100}%`, height: `${m.height * 100}%` }}
          />
        ))}
      </div>
      <div className="diff-nav" role="group" aria-label={tr('Changes')} style={{ right: geo.sbw + 18 }}>
        <button type="button" className="dn-btn" onClick={() => step(-1)} disabled={prev < 0} aria-label={tr('Previous change')} title={tr('Previous change (p or [)')}>
          <ChevronUp size={13} />
        </button>
        <span className="dn-label mono" aria-live="polite" title={b?.line ? tr('Line {line} · +{adds} −{dels}', { line: b.line, adds: b.adds, dels: b.dels }) : undefined}>
          {b && <span className={`dn-dot ${b.kind}`} aria-hidden />}
          {navLabel(cur, blocks.length)}
        </span>
        <button type="button" className="dn-btn" onClick={() => step(1)} disabled={next < 0} aria-label={tr('Next change')} title={tr('Next change (n or ])')}>
          <ChevronDown size={13} />
        </button>
      </div>
      {flash && scroller.current && createPortal(<div key={flash.key} className="diff-flash" style={{ top: flash.top, height: flash.height }} aria-hidden />, scroller.current)}
    </>
  )
}

/**
 * BL-103c: sticky scope header. While you scroll through a long diff, the class / function / test
 * block the top rows belong to stays pinned above them (up to three levels, innermost last), drawn
 * like the code rows themselves (line number, syntax colours). Click one to scroll to its line.
 */
function DiffSticky({
  scroller,
  scopes,
  lines,
  rowLine,
  lineRow,
  rowTop,
  rowFromY,
  rowH,
  toksFor,
}: {
  scroller: React.RefObject<HTMLDivElement | null>
  scopes: Scope[][]
  lines: DiffLine[]
  rowLine(k: number): number
  lineRow(i: number): number
  rowTop(k: number): number
  rowFromY(y: number): number
  rowH: number
  toksFor(i: number): RowToks
}) {
  const [geo, setGeo] = useState({ top: 0, sbw: 0, map: false })
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let raf = 0
    const measure = () => {
      raf = 0
      const next = { top: el.scrollTop, sbw: el.offsetWidth - el.clientWidth, map: !!el.parentElement?.querySelector(':scope > .diff-map') }
      setGeo((g) => (g.top === next.top && g.sbw === next.sbw && g.map === next.map ? g : next))
    }
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure)
    }
    measure()
    el.addEventListener('scroll', schedule, { passive: true })
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : undefined
    ro?.observe(el)
    return () => {
      el.removeEventListener('scroll', schedule)
      ro?.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [scroller])
  const lineAtY = useCallback((y: number) => rowLine(rowFromY(y)), [rowLine, rowFromY])
  const pinned = geo.top > 0 ? stickyAt(scopes, lineAtY, geo.top, rowH) : []
  if (!pinned.length) return null
  const go = (s: Scope, depth: number) => {
    const el = scroller.current
    const k = lineRow(s.row)
    if (!el || k < 0) return
    const top = Math.max(0, Math.round(rowTop(k) - depth * rowH))
    el.scrollTo({ top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    el.focus({ preventScroll: true })
  }
  const path = scopePath(pinned)
  return (
    <div className="diff-sticky" role="group" aria-label={tr('In {scope}', { scope: path })} style={{ right: geo.sbw + (geo.map ? 10 : 0) }}>
      {pinned.map((s, d) => {
        const l = lines[s.row]
        return (
          <button
            key={`${s.row}:${s.text}`}
            type="button"
            className={`ds-row ${s.kind}${s.header ? ' header' : ''}`}
            style={{ height: rowH }}
            tabIndex={-1}
            title={s.header ? tr('Go to {name} (hunk header)', { name: s.name }) : tr('Go to {name} (line {n})', { name: s.name, n: l?.n ?? '' })}
            onClick={() => go(s, d)}
          >
            <span className="ln">{s.header ? '@@' : l?.n}</span>
            <span className="sg" aria-hidden />
            <span className="tx">{s.header ? s.text : <TokLine toks={toksFor(s.row)} fallback={l?.text ?? s.text} />}</span>
          </button>
        )
      })}
    </div>
  )
}
