import type { DiffLine } from '@ode/client'

export type Range = [start: number, end: number]

const tokenize = (s: string) => s.match(/\w+|\s+|[^\w\s]/g) ?? []

/**
 * Word-level difference between two lines: character ranges in `a` that were removed and in `b`
 * that were added (LCS over word/space/punctuation tokens). Very long lines are marked whole.
 */
export function wordDiff(a: string, b: string): { a: Range[]; b: Range[] } {
  const d = scoredWordDiff(a, b)
  return d.score < 0.5 ? { a: [], b: [] } : { a: d.a, b: d.b }
}

/** Word ranges plus a 0..1 similarity score (share of non-space characters left unmarked). */
export function scoredWordDiff(a: string, b: string): { a: Range[]; b: Range[]; score: number } {
  const A = tokenize(a)
  const B = tokenize(b)
  if (A.length * B.length > 40_000) return { a: a ? [[0, a.length]] : [], b: b ? [[0, b.length]] : [], score: 0 }
  const L = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1))
  for (let i = A.length - 1; i >= 0; i--)
    for (let j = B.length - 1; j >= 0; j--) L[i]![j] = A[i] === B[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!)
  const ra: Range[] = []
  const rb: Range[] = []
  const push = (r: Range[], s: number, e: number) => {
    const last = r[r.length - 1]
    if (last && last[1] === s) last[1] = e
    else r.push([s, e])
  }
  let i = 0
  let j = 0
  let pa = 0
  let pb = 0
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) {
      pa += A[i]!.length
      pb += B[j]!.length
      i++
      j++
    } else if (j < B.length && (i >= A.length || L[i]![j + 1]! >= L[i + 1]![j]!)) {
      push(rb, pb, pb + B[j]!.length)
      pb += B[j]!.length
      j++
    } else {
      push(ra, pa, pa + A[i]!.length)
      pa += A[i]!.length
      i++
    }
  }
  // whitespace-only changes are noise
  const trim = (s: string) => (r: Range[]) =>
    r
      .map(([x, y]): Range => {
        while (x < y && /\s/.test(s[x]!)) x++
        while (y > x && /\s/.test(s[y - 1]!)) y--
        return [x, y]
      })
      .filter(([x, y]) => y > x)
  const out = { a: trim(a)(ra), b: trim(b)(rb) }
  // lines that share little are rewrites, not edits: word marks would only add noise
  const solid = (s: string) => s.replace(/\s/g, '').length || 1
  const marked = (s: string, r: Range[]) => r.reduce((n, [x, y]) => n + s.slice(x, y).replace(/\s/g, '').length, 0) / solid(s)
  return { ...out, score: 1 - (marked(a, out.a) + marked(b, out.b)) / 2 }
}

export type SplitRow = { left?: DiffLine; right?: DiffLine; gap?: string; gapLine?: DiffLine }

/** Pair deletions with the additions that follow them for a side-by-side view. */
export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  let i = 0
  while (i < lines.length) {
    const l = lines[i]!
    if (l.sign === '…') {
      rows.push({ gap: l.text, gapLine: l })
      i++
    } else if (l.sign === ' ') {
      rows.push({ left: l, right: l })
      i++
    } else {
      const dels: DiffLine[] = []
      const adds: DiffLine[] = []
      while (lines[i]?.sign === '-') dels.push(lines[i++]!)
      while (lines[i]?.sign === '+') adds.push(lines[i++]!)
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push({ left: dels[k], right: adds[k] })
    }
  }
  return rows
}

/** For a unified view: word ranges for each -/+ line paired by position within a change block. */
export function pairedRanges(lines: DiffLine[]): Map<number, Range[]> {
  const out = new Map<number, Range[]>()
  let i = 0
  while (i < lines.length) {
    if (lines[i]!.sign !== '-' && lines[i]!.sign !== '+') {
      i++
      continue
    }
    const dels: number[] = []
    const adds: number[] = []
    while (lines[i]?.sign === '-') dels.push(i++)
    while (lines[i]?.sign === '+') adds.push(i++)
    // pair each deletion with the most similar later addition, keeping order
    let from = 0
    for (const di of dels) {
      let best: { j: number; d: ReturnType<typeof scoredWordDiff> } | undefined
      for (let j = from; j < adds.length && j < from + 8; j++) {
        const d = scoredWordDiff(lines[di]!.text, lines[adds[j]!]!.text)
        if (!best || d.score > best.d.score) best = { j, d }
      }
      if (!best || best.d.score < 0.5) continue
      out.set(di, best.d.a)
      out.set(adds[best.j]!, best.d.b)
      from = best.j + 1
    }
  }
  return out
}

/** Split syntax tokens at range boundaries so changed words can carry an extra class. */
export function markTokens<T extends { content: string }>(tokens: T[], ranges: Range[]): Array<T & { mark?: boolean }> {
  if (!ranges.length) return tokens
  const out: Array<T & { mark?: boolean }> = []
  let pos = 0
  for (const t of tokens) {
    let start = 0
    const end = t.content.length
    while (start < end) {
      const abs = pos + start
      const inR = ranges.find((r) => abs >= r[0] && abs < r[1])
      const nextB = inR ? inR[1] : Math.min(...ranges.filter((r) => r[0] > abs).map((r) => r[0]), Infinity)
      const stop = Math.min(end, nextB - pos)
      out.push({ ...t, content: t.content.slice(start, stop), mark: !!inR })
      start = stop
    }
    pos += end
  }
  return out
}
