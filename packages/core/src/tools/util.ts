import path from 'node:path'
import { rgPath as rgModulePath } from '@vscode/ripgrep'
import { spawn } from 'node:child_process'
import { resolveWorkspacePath } from './read-state'

/**
 * BL-090a: in a packaged Electron app the ripgrep binary sits in app.asar.unpacked (child_process can't run
 * files inside the asar archive), while module resolution reports the path inside app.asar.
 */
export function unpackedPath(p: string): string {
  return p.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2')
}

/** Path of the ripgrep binary to spawn. */
export const rgPath = unpackedPath(rgModulePath)

export function resolvePath(cwd: string, p: string) {
  return resolveWorkspacePath(cwd, p)
}

export function rel(cwd: string, p: string) {
  const r = path.relative(cwd, p)
  return r.startsWith('..') ? p : r || '.'
}

export function runRg(args: string[], cwd: string, signal?: AbortSignal): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(rgPath, args, { cwd, signal })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 0, stdout, stderr }))
  })
}

/** BL-103b: one line-level edit operation (indexes into the old / new line arrays). */
export type LineOp = { op: '=' | '-' | '+'; a: number; b: number }

/** Above this many edits (D) Myers gives up and the middle is shown as one replaced block. */
export const DIFF_MAX_EDITS = 4000

/**
 * Line diff (Myers, O((N+M)·D) time, O(D²) memory) after trimming the common head and tail.
 * Runs of changes come out as all removals, then all additions (like git). Returns undefined when the
 * middle needs more than `maxEdits` edits (callers then show one block).
 */
export function lineOps(a: readonly string[], b: readonly string[], maxEdits = DIFF_MAX_EDITS): LineOp[] | undefined {
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++
  const n = a.length - pre - suf
  const m = b.length - pre - suf
  const mid: LineOp[] = []
  if (n === 0 || m === 0) {
    for (let i = 0; i < n; i++) mid.push({ op: '-', a: pre + i, b: pre })
    for (let j = 0; j < m; j++) mid.push({ op: '+', a: pre + n, b: pre + j })
  } else {
    const max = n + m
    if (Math.min(max, maxEdits) < Math.abs(n - m)) return undefined
    const off = max + 1
    const v = new Int32Array(2 * max + 3)
    const trace: Int32Array[] = []
    let found = -1
    for (let d = 0; d <= Math.min(max, maxEdits) && found < 0; d++) {
      trace.push(v.slice(off - d - 1, off + d + 2))
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1
        let y = x - k
        while (x < n && y < m && a[pre + x] === b[pre + y]) (x++, y++)
        v[off + k] = x
        if (x >= n && y >= m) {
          found = d
          break
        }
      }
    }
    if (found < 0) return undefined
    // walk back through the saved V arrays (trace[d] holds k in [-d-1, d+1] at index k + d + 1)
    const rev: LineOp[] = []
    let x = n
    let y = m
    for (let d = found; d > 0; d--) {
      const vd = trace[d]!
      const at = (k: number) => vd[k + d + 1]!
      const k = x - y
      const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
      const pk = down ? k + 1 : k - 1
      const px = at(pk)
      const py = px - pk
      while (x > px && y > py) rev.push({ op: '=', a: pre + --x, b: pre + --y })
      if (down) rev.push({ op: '+', a: pre + x, b: pre + --y })
      else rev.push({ op: '-', a: pre + --x, b: pre + y })
    }
    while (x > 0 && y > 0) rev.push({ op: '=', a: pre + --x, b: pre + --y })
    rev.reverse()
    // removals before additions inside each run of changes
    for (let i = 0; i < rev.length; ) {
      if (rev[i]!.op === '=') {
        mid.push(rev[i++]!)
        continue
      }
      let j = i
      while (j < rev.length && rev[j]!.op !== '=') j++
      const run = rev.slice(i, j)
      mid.push(...run.filter((o) => o.op === '-'), ...run.filter((o) => o.op === '+'))
      i = j
    }
  }
  const out: LineOp[] = []
  for (let i = 0; i < pre; i++) out.push({ op: '=', a: i, b: i })
  out.push(...mid)
  for (let i = 0; i < suf; i++) out.push({ op: '=', a: a.length - suf + i, b: b.length - suf + i })
  return out
}

/** The gap row between two hunks: `… 37 unchanged lines` (parsed by the client as a `…` row). */
export const unchangedGap = (n: number) => `… ${n} unchanged line${n === 1 ? '' : 's'}`

/**
 * Unified-style diff for permission previews and Edit/Write results: `${n.padStart(4)} ${sign} text`.
 * BL-103b: separate hunks with `context` unchanged lines around each change and a `… n unchanged lines`
 * row between hunks (hunks closer than 2·context + 1 lines merge). Removed rows carry the old line
 * number, added and unchanged rows the new one. Huge rewrites fall back to one replaced block.
 */
export function simpleDiff(oldText: string, newText: string, context = 2): string {
  // an empty file has no lines (not one empty line), so a new file shows only additions
  const lines0 = (t: string) => (t === '' ? [] : t.replace(/\n$/, '').split('\n'))
  const a = lines0(oldText)
  const b = lines0(newText)
  const row = (o: LineOp) => (o.op === '-' ? `${String(o.a + 1).padStart(4)} - ${a[o.a]}` : o.op === '+' ? `${String(o.b + 1).padStart(4)} + ${b[o.b]}` : `${String(o.b + 1).padStart(4)}   ${b[o.b]}`)
  const ops = lineOps(a, b) ?? blockOps(a, b)
  const changed = ops.map((o, i) => (o.op === '=' ? -1 : i)).filter((i) => i >= 0)
  if (!changed.length) return ''
  const lines: string[] = []
  let i = Math.max(0, changed[0]! - context)
  let c = 0
  while (c < changed.length) {
    // extend the hunk while the next change is within 2·context + 1 unchanged lines
    let end = changed[c]!
    while (c + 1 < changed.length && changed[c + 1]! - end <= 2 * context + 1) end = changed[++c]!
    const stop = Math.min(ops.length - 1, end + context)
    for (let k = i; k <= stop; k++) lines.push(row(ops[k]!))
    c++
    if (c < changed.length) {
      const next = changed[c]! - context
      lines.push(unchangedGap(next - stop - 1))
      i = next
    }
  }
  return lines.join('\n')
}

/** The old single-block shape: common head and tail kept, everything between replaced. */
function blockOps(a: readonly string[], b: readonly string[]): LineOp[] {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length - 1
  let endB = b.length - 1
  while (endA >= start && endB >= start && a[endA] === b[endB]) (endA--, endB--)
  const out: LineOp[] = []
  for (let i = 0; i < start; i++) out.push({ op: '=', a: i, b: i })
  for (let i = start; i <= endA; i++) out.push({ op: '-', a: i, b: start })
  for (let j = start; j <= endB; j++) out.push({ op: '+', a: endA + 1, b: j })
  for (let i = endA + 1, j = endB + 1; i < a.length; i++, j++) out.push({ op: '=', a: i, b: j })
  return out
}
