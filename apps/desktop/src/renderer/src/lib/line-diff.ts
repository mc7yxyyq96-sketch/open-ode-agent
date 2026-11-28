// DR-g2f: line diff for the 短剧工作台's "look before you save" view. Our own Myers (greedy, O((N+M)·D)) on interned
// lines after trimming the common head and tail; when a region needs more than MYERS_MAX_D edits it is split on lines
// that occur exactly once on both sides (longest increasing run of those = anchors) and each gap is diffed again, and a
// gap with no anchor at all becomes delete-all + add-all. So a 10 000-line text with a few edits is exact and fast,
// and a rewrite stays fast too. Pure TypeScript, no Node and no @ode/core value import: it runs in the renderer.

/** a run of lines: `same` (in both), `del` (only in the old text), `add` (only in the new); a / b = first index on each side */
export interface DiffRun {
  k: 'same' | 'del' | 'add'
  a: number
  b: number
  n: number
}
export interface LineDiff {
  /** old / new text split into lines, each keeping its line break (the last may have none) */
  a: string[]
  b: string[]
  runs: DiffRun[]
  added: number
  removed: number
  /** change blocks (a del / add group between unchanged lines) */
  blocks: number
}

/** above this many edits in one region the Myers pass gives way to anchors (keeps memory ≈ D² small) */
export const MYERS_MAX_D = 1024

/** split keeping each line's own break ("a\nb" → ["a\n", "b"]); "" → [] */
export function splitLines(text: string): string[] {
  const out: string[] = []
  let at = 0
  while (at < text.length) {
    const nl = text.indexOf('\n', at)
    if (nl < 0) {
      out.push(text.slice(at))
      break
    }
    out.push(text.slice(at, nl + 1))
    at = nl + 1
  }
  return out
}

type Pair = [number, number]

/**
 * Greedy Myers on a[aLo, aHi) × b[bLo, bHi) (no common head / tail expected but not needed). Pushes the matched
 * (i, j) pairs in order, or returns false when more than `maxD` edits would be needed.
 */
function myers(a: Int32Array, aLo: number, aHi: number, b: Int32Array, bLo: number, bHi: number, maxD: number, out: Pair[]): boolean {
  const N = aHi - aLo
  const M = bHi - bLo
  const lim = Math.min(maxD, N + M)
  const off = lim + 1
  const v = new Int32Array(2 * lim + 3).fill(-1)
  const trace: Int32Array[] = []
  // furthest x on diagonal k after d edits; -1 = no path of exactly d edits ends there (moves never leave the grid)
  const pick = (vv: Int32Array, k: number): { x: number; from: number } => {
    const up = vv[k + 1 + off]! // from k+1 by an insertion (y + 1)
    const left = vv[k - 1 + off]! // from k-1 by a deletion (x + 1)
    const ins = up >= 0 && up - (k + 1) < M ? up : -1
    const del = left >= 0 && left < N ? left + 1 : -1
    return ins >= del ? { x: ins, from: k + 1 } : { x: del, from: k - 1 }
  }
  for (let d = 0; d <= lim; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (d === 0) x = 0
      else {
        const p = pick(v, k)
        x = p.x
        if (x < 0) {
          v[k + off] = -1
          continue
        }
      }
      let y = x - k
      if (y < 0 || y > M) {
        v[k + off] = -1
        continue
      }
      while (x < N && y < M && a[aLo + x] === b[bLo + y]) x++, y++
      v[k + off] = x
      if (x === N && y === M) {
        trace.push(v.slice())
        backtrack(trace, d, N, M, aLo, bLo, off, pick, out)
        return true
      }
    }
    trace.push(v.slice())
  }
  return false
}

function backtrack(trace: Int32Array[], dEnd: number, N: number, M: number, aLo: number, bLo: number, off: number, pick: (vv: Int32Array, k: number) => { x: number; from: number }, out: Pair[]): void {
  const rev: Pair[] = []
  let x = N
  let y = M
  for (let d = dEnd; d >= 0; d--) {
    const k = x - y
    let sx = 0 // where this step's snake starts
    let px = 0
    let py = 0
    if (d > 0) {
      const p = pick(trace[d - 1]!, k)
      sx = p.x
      px = trace[d - 1]![p.from + off]!
      py = px - p.from
    }
    const sy = sx - k
    while (x > sx && y > sy) rev.push([aLo + --x, bLo + --y])
    x = px
    y = py
  }
  for (let i = rev.length - 1; i >= 0; i--) out.push(rev[i]!)
}

/** anchors: lines found exactly once in each range, kept in the order they agree on (longest increasing run on b) */
function anchors(a: Int32Array, aLo: number, aHi: number, b: Int32Array, bLo: number, bHi: number): Pair[] {
  const ca = new Map<number, number>()
  const cb = new Map<number, number>()
  for (let i = aLo; i < aHi; i++) ca.set(a[i]!, ca.has(a[i]!) ? -1 : i)
  for (let j = bLo; j < bHi; j++) cb.set(b[j]!, cb.has(b[j]!) ? -1 : j)
  const cand: Pair[] = []
  for (let i = aLo; i < aHi; i++) {
    const ia = ca.get(a[i]!)!
    const jb = cb.get(a[i]!)
    if (ia === i && jb !== undefined && jb >= 0) cand.push([i, jb])
  }
  if (!cand.length) return []
  // longest increasing subsequence of the b indices (patience piles + back links)
  const tails: number[] = []
  const prev = new Int32Array(cand.length).fill(-1)
  for (let c = 0; c < cand.length; c++) {
    const j = cand[c]![1]
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (cand[tails[mid]!]![1] < j) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) prev[c] = tails[lo - 1]!
    tails[lo] = c
  }
  const res: Pair[] = []
  for (let c = tails[tails.length - 1]!; c >= 0; c = prev[c]!) res.push(cand[c]!)
  return res.reverse()
}

/** the matched line pairs of a region, in order */
function match(a: Int32Array, b: Int32Array, maxD: number): Pair[] {
  const out: Pair[] = []
  // explicit work list (no deep recursion): [aLo, aHi, bLo, bHi] regions, or a ready pair to emit
  const work: Array<[number, number, number, number] | Pair> = [[0, a.length, 0, b.length]]
  while (work.length) {
    const w = work.pop()!
    if (w.length === 2) {
      out.push(w)
      continue
    }
    let [aLo, aHi, bLo, bHi] = w
    const head: Pair[] = []
    while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) head.push([aLo++, bLo++])
    const tail: Pair[] = []
    while (aLo < aHi && bLo < bHi && a[aHi - 1] === b[bHi - 1]) tail.push([--aHi, --bHi])
    out.push(...head)
    // the tail must come after whatever the middle produces: queue it first (LIFO)
    for (const t of tail) work.push(t)
    if (aLo === aHi || bLo === bHi) continue
    const mid: Pair[] = []
    if (myers(a, aLo, aHi, b, bLo, bHi, maxD, mid)) {
      for (let i = mid.length - 1; i >= 0; i--) work.push(mid[i]!)
      continue
    }
    const an = anchors(a, aLo, aHi, b, bLo, bHi)
    if (!an.length) continue // nothing shared that is safe to anchor on: all deleted, all added
    // regions between anchors, pushed in reverse so they come out in order
    const parts: Array<[number, number, number, number] | Pair> = []
    let pa = aLo
    let pb = bLo
    for (const [i, j] of an) {
      parts.push([pa, i, pb, j], [i, j])
      pa = i + 1
      pb = j + 1
    }
    parts.push([pa, aHi, pb, bHi])
    for (let i = parts.length - 1; i >= 0; i--) work.push(parts[i]!)
  }
  return out
}

/** diff two texts line by line */
export function diffLines(oldText: string, newText: string, o: { maxD?: number } = {}): LineDiff {
  const a = splitLines(oldText)
  const b = splitLines(newText)
  const ids = new Map<string, number>()
  const intern = (ls: string[]) => {
    const r = new Int32Array(ls.length)
    for (let i = 0; i < ls.length; i++) {
      let id = ids.get(ls[i]!)
      if (id === undefined) ids.set(ls[i]!, (id = ids.size))
      r[i] = id
    }
    return r
  }
  const ia = intern(a)
  const ib = intern(b)
  const pairs = match(ia, ib, o.maxD ?? MYERS_MAX_D)
  const runs: DiffRun[] = []
  const put = (k: DiffRun['k'], at: number, bt: number, n: number) => {
    if (n <= 0) return
    const last = runs[runs.length - 1]
    if (last && last.k === k) last.n += n
    else runs.push({ k, a: at, b: bt, n })
  }
  let i = 0
  let j = 0
  let added = 0
  let removed = 0
  let blocks = 0
  const gap = (ti: number, tj: number) => {
    if (ti > i || tj > j) blocks++
    put('del', i, j, ti - i)
    put('add', ti, j, tj - j)
    removed += ti - i
    added += tj - j
  }
  for (const [pi, pj] of pairs) {
    gap(pi, pj)
    put('same', pi, pj, 1)
    i = pi + 1
    j = pj + 1
  }
  gap(a.length, b.length)
  return { a, b, runs, added, removed, blocks }
}

/** one row of the view: a line (with both line numbers, 1-based, where it has them) or a fold of unchanged lines */
export type DiffRow =
  | { t: 'line'; k: DiffRun['k']; a?: number; b?: number; text: string; eol: boolean; block?: number; mark?: [number, number] }
  | { t: 'fold'; id: number; a: number; b: number; n: number }

/**
 * The rows to show: every changed line with `context` unchanged lines around it; longer unchanged stretches fold
 * into one row (`id` = its first old line index; pass it in `open` to show it whole). Within a change block the
 * i-th removed and i-th added lines are paired and the part that differs is marked (`mark` = [from, to) in text).
 */
export function diffRows(d: LineDiff, context = 3, open: ReadonlySet<number> = new Set()): DiffRow[] {
  const rows: DiffRow[] = []
  const line = (k: DiffRun['k'], ai: number | undefined, bi: number | undefined, raw: string, block?: number): Extract<DiffRow, { t: 'line' }> => {
    const eol = raw.endsWith('\n')
    const text = raw.replace(/\r?\n$/, '')
    return { t: 'line', k, ...(ai !== undefined ? { a: ai + 1 } : {}), ...(bi !== undefined ? { b: bi + 1 } : {}), text, eol, ...(block !== undefined ? { block } : {}) }
  }
  let block = -1
  for (let r = 0; r < d.runs.length; r++) {
    const run = d.runs[r]!
    if (run.k === 'same') {
      const first = r === 0
      const last = r === d.runs.length - 1
      const keepHead = first ? 0 : context
      const keepTail = last ? 0 : context
      if (run.n > keepHead + keepTail + 1 && !open.has(run.a)) {
        for (let x = 0; x < keepHead; x++) rows.push(line('same', run.a + x, run.b + x, d.a[run.a + x]!))
        const n = run.n - keepHead - keepTail
        rows.push({ t: 'fold', id: run.a, a: run.a + keepHead + 1, b: run.b + keepHead + 1, n })
        for (let x = run.n - keepTail; x < run.n; x++) rows.push(line('same', run.a + x, run.b + x, d.a[run.a + x]!))
      } else for (let x = 0; x < run.n; x++) rows.push(line('same', run.a + x, run.b + x, d.a[run.a + x]!))
      continue
    }
    // a change block: its del run and / or add run
    block++
    const del = run.k === 'del' ? run : undefined
    const add = run.k === 'add' ? run : d.runs[r + 1]?.k === 'add' ? d.runs[r + 1] : undefined
    if (del && add) r++
    const dels = del ? Array.from({ length: del.n }, (_, x) => line('del', del.a + x, undefined, d.a[del.a + x]!, block)) : []
    const adds = add ? Array.from({ length: add.n }, (_, x) => line('add', undefined, add.b + x, d.b[add.b + x]!, block)) : []
    for (let x = 0; x < Math.min(dels.length, adds.length); x++) {
      const m = changedSpan(dels[x]!.text, adds[x]!.text)
      if (m) (dels[x]!.mark = m[0]), (adds[x]!.mark = m[1])
    }
    rows.push(...dels, ...adds)
  }
  return rows
}

/** the differing middle of two lines (common head and tail removed, never splitting a surrogate pair); none when the lines share nothing */
export function changedSpan(x: string, y: string): [[number, number], [number, number]] | undefined {
  let h = 0
  const min = Math.min(x.length, y.length)
  while (h < min && x.charCodeAt(h) === y.charCodeAt(h)) h++
  if (h > 0 && h < min && isLow(x.charCodeAt(h))) h--
  let t = 0
  while (t < min - h && x.charCodeAt(x.length - 1 - t) === y.charCodeAt(y.length - 1 - t)) t++
  if (t > 0 && t < min - h && isLow(x.charCodeAt(x.length - t))) t--
  if (h === 0 && t === 0) return undefined
  return [
    [h, x.length - t],
    [h, y.length - t],
  ]
}
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff
