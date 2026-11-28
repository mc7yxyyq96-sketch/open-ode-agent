/**
 * Line diff (Myers O(ND)) rendered as a git-style unified diff, used by the review panel (BL-041)
 * for the "this turn" / "this session" scopes where the old side comes from a checkpoint blob.
 */

export type Op = { kind: ' ' | '-' | '+'; text: string }

/** Lines of a text; a trailing newline does not make an extra empty line. */
export function splitLines(s: string): string[] {
  if (!s) return []
  const lines = s.replace(/\r\n/g, '\n').split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** Edit script turning `a` into `b`. Above `maxD` edits it gives up and replaces the middle wholesale. */
export function diffLines(a: string[], b: string[], maxD = 4000): Op[] {
  // common prefix / suffix are cheap and keep the core search small
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++
  const A = a.slice(pre, a.length - suf)
  const B = b.slice(pre, b.length - suf)
  const head: Op[] = a.slice(0, pre).map((text) => ({ kind: ' ', text }))
  const tail: Op[] = a.slice(a.length - suf).map((text) => ({ kind: ' ', text }))
  return [...head, ...myers(A, B, maxD), ...tail]
}

function myers(a: string[], b: string[], maxD: number): Op[] {
  const n = a.length
  const m = b.length
  if (!n) return b.map((text) => ({ kind: '+', text }))
  if (!m) return a.map((text) => ({ kind: '-', text }))
  const max = n + m
  const off = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  let found = false
  for (let d = 0; d <= Math.min(max, maxD) && !found; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) (x++, y++)
      v[off + k] = x
      if (x >= n && y >= m) {
        found = true
        break
      }
    }
  }
  if (!found) return [...a.map((text): Op => ({ kind: '-', text })), ...b.map((text): Op => ({ kind: '+', text }))]
  // walk back through the saved frontiers
  const ops: Op[] = []
  let x = n
  let y = m
  for (let d = trace.length - 1; d >= 0; d--) {
    const vv = trace[d]!
    const k = x - y
    const prevK = k === -d || (k !== d && vv[off + k - 1]! < vv[off + k + 1]!) ? k + 1 : k - 1
    const px = vv[off + prevK]!
    const py = px - prevK
    while (x > px && y > py) ops.push({ kind: ' ', text: a[--x]! }), y--
    if (d > 0) {
      if (x === px) ops.push({ kind: '+', text: b[--y]! })
      else ops.push({ kind: '-', text: a[--x]! })
    }
  }
  return ops.reverse()
}

/**
 * Git-style unified diff text. `context` lines around each change (Infinity = the whole file in one
 * hunk, which lets the client fold unchanged runs itself and expand them on demand).
 */
export function unifiedDiff(oldText: string, newText: string, o: { path?: string; context?: number } = {}): { diff: string; adds: number; dels: number } {
  const ops = diffLines(splitLines(oldText), splitLines(newText))
  const adds = ops.filter((x) => x.kind === '+').length
  const dels = ops.filter((x) => x.kind === '-').length
  if (!adds && !dels) return { diff: '', adds, dels }
  const ctx = o.context ?? 3
  // which ops to keep
  const keep = new Uint8Array(ops.length)
  ops.forEach((op, i) => {
    if (op.kind === ' ') return
    const lo = Math.max(0, i - ctx)
    const hi = Math.min(ops.length - 1, i + ctx)
    for (let j = lo; j <= hi; j++) keep[j] = 1
  })
  const out: string[] = []
  if (o.path) out.push(`--- a/${o.path}`, `+++ b/${o.path}`)
  let oldN = 1
  let newN = 1
  let i = 0
  while (i < ops.length) {
    if (!keep[i]) {
      if (ops[i]!.kind !== '+') oldN++
      if (ops[i]!.kind !== '-') newN++
      i++
      continue
    }
    let j = i
    while (j < ops.length && keep[j]) j++
    const hunk = ops.slice(i, j)
    const oc = hunk.filter((x) => x.kind !== '+').length
    const nc = hunk.filter((x) => x.kind !== '-').length
    out.push(`@@ -${oc ? oldN : oldN - 1},${oc} +${nc ? newN : newN - 1},${nc} @@`)
    for (const op of hunk) out.push(op.kind + op.text)
    oldN += oc
    newN += nc
    i = j
  }
  return { diff: out.join('\n') + '\n', adds, dels }
}
