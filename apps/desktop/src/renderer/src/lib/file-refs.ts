// BL-106: find `path:line` references in tool output and answers so they can open the code peek panel.
// Pure helpers (no React); the panel lives in ui/FilePeek.tsx.
import { fuzzy } from './fuzzy'

export interface FileRef {
  /** workspace-relative (or absolute when outside the workspace), `/`-separated */
  path: string
  line?: number
  col?: number
  endLine?: number
}

export type Seg = { text: string; ref?: FileRef }

/** extensions that count as a file name even without a folder in front (`price.ts:12`, `README.md`) */
const KNOWN_EXT = new Set(
  'ts tsx mts cts js jsx mjs cjs json jsonc md mdx py pyi go rs java kt kts scala c h cc cpp cxx hpp hh cs rb php swift m mm css scss sass less html htm vue svelte astro yml yaml toml ini cfg conf sh bash zsh fish ps1 sql graphql gql proto txt lock xml csv tsv lua dart zig ex exs erl hrl clj cljs elm hs ml mli r jl nim tf hcl gradle cmake mk sol vy prisma'.split(' '),
)
// a path: optional ./ ../ or /, folders, then a name with an extension that starts with a letter
const PATH_SRC = String.raw`(?:\.{1,2}\/|\/)?(?:[\w@+\-][\w@+.\-]*\/)*[\w@+\-][\w@+.\-]*\.[A-Za-z][A-Za-z0-9]{0,9}`
const INLINE = new RegExp(String.raw`(?<![\w@+.\-\/])(${PATH_SRC})(?::(\d+)(?:(?::(\d+))|(?:-(\d+)))?)?(?![\w\/])`, 'g')
// compilers that write `src/a.ts(12,5): error …` (tsc, MSBuild)
const PAREN = new RegExp(String.raw`(?<![\w@+.\-\/])(${PATH_SRC})\((\d+)(?:,(\d+))?\)`, 'g')
const HEADER = new RegExp(String.raw`^\s*(${PATH_SRC})(\s+\(.*\))?\s*$`)
const URL_RE = /\b[a-z][\w+.-]*:\/\/\S+/gi

const extOf = (p: string) => p.slice(p.lastIndexOf('.') + 1).toLowerCase()
const plausible = (p: string, withLine: boolean) => p.includes('/') || KNOWN_EXT.has(extOf(p)) || (withLine && /^[A-Za-z]/.test(extOf(p)) && extOf(p).length <= 5)

/** absolute paths inside `cwd` become relative; `./x` → `x` */
export function normPath(p: string, cwd?: string): string {
  let s = p.replace(/\\/g, '/')
  if (cwd) {
    const c = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
    if (s === c) return '.'
    if (s.startsWith(c + '/')) s = s.slice(c.length + 1)
  }
  return s.replace(/^(?:\.\/)+/, '')
}

const num = (s?: string) => (s ? Number(s) : undefined)
const mk = (path: string, line?: number, col?: number, endLine?: number): FileRef => ({ path, ...(line ? { line } : {}), ...(col ? { col } : {}), ...(endLine && line && endLine > line ? { endLine } : {}) })

/** refs written inline: `src/a.ts:12`, `a.ts:12:4`, `src/a.ts:12-30`, `src/a.ts` */
function inlineRefs(line: string, cwd?: string): { at: number; len: number; ref: FileRef }[] {
  // URLs are masked so `https://x.dev/a.js` never links
  const masked = line.replace(URL_RE, (m) => ' '.repeat(m.length))
  const out: { at: number; len: number; ref: FileRef }[] = []
  for (const m of masked.matchAll(PAREN)) {
    if (!plausible(m[1]!, true)) continue
    out.push({ at: m.index!, len: m[0].length, ref: mk(normPath(m[1]!, cwd), num(m[2]), num(m[3])) })
  }
  for (const m of masked.matchAll(INLINE)) {
    const p = m[1]!
    const withLine = !!m[2]
    if (!plausible(p, withLine) || out.some((o) => m.index! < o.at + o.len && o.at < m.index! + m[0].length)) continue
    // a bare name with no line and no folder is too ambiguous inside prose ("Node.js")
    if (!withLine && !p.includes('/')) continue
    out.push({ at: m.index!, len: m[0].length, ref: mk(normPath(p, cwd), num(m[2]), num(m[3]), num(m[4])) })
  }
  return out.sort((a, b) => a.at - b.at)
}

/** a line that is only a path (a group header in Diagnostics / FindReferences / RepoMap / Glob output) */
export function headerRef(line: string, cwd?: string): { at: number; len: number; ref: FileRef } | undefined {
  const m = HEADER.exec(line)
  if (!m || !plausible(m[1]!, false)) return undefined
  return { at: line.indexOf(m[1]!), len: m[1]!.length, ref: { path: normPath(m[1]!, cwd) } }
}

// rows that belong to the file above: "  12│ code", "  12:5  │ code", "  12-30│ decl", "  3:7  error TS2322 …", Read's "    12\tcode"
const ROW = /^(\s*)(\d+)(?::(\d+))?(?:-(\d+))?(\s*│)/
const DIAG = /^(\s+)(\d+):(\d+)(\s\s(?:error|warning|info|hint)\b)/
const READ_ROW = /^(\s*)(\d+)(\t)/

/**
 * Split tool output into lines of text and file references.
 * `file`: the file the output is about when it does not name it (Read, CodeOutline).
 */
export function linkOutput(text: string, o: { cwd?: string; file?: string } = {}): Seg[][] {
  let current = o.file ? normPath(o.file, o.cwd) : undefined
  return text.split('\n').map((line) => {
    const head = headerRef(line, o.cwd)
    if (head) {
      current = head.ref.path
      return cut(line, [head])
    }
    if (current) {
      const r = DIAG.exec(line) ?? ROW.exec(line) ?? READ_ROW.exec(line)
      if (r) {
        const at = r[1]!.length
        const isDiag = r[4]?.startsWith('  ')
        const n = Number(r[2])
        const label = isDiag ? `${r[2]}:${r[3]}` : r[0].slice(at, r[0].length - (r[r.length - 1]!.length))
        const ref = mk(current, n, isDiag || !r[4] ? num(r[3]) : undefined, !isDiag ? num(r[4]) : undefined)
        // a row can also mention other files (CodeCalls "Possible calls" rows): keep those links too
        const rest = inlineRefs(line.slice(at + label.length), o.cwd).map((x) => ({ ...x, at: x.at + at + label.length }))
        return cut(line, [{ at, len: label.length, ref }, ...rest])
      }
    }
    const refs = inlineRefs(line, o.cwd)
    if (refs.length) current = refs[refs.length - 1]!.ref.path
    return cut(line, refs)
  })
}

function cut(line: string, refs: { at: number; len: number; ref: FileRef }[]): Seg[] {
  if (!refs.length) return [{ text: line }]
  const segs: Seg[] = []
  let i = 0
  for (const r of refs.sort((a, b) => a.at - b.at)) {
    if (r.at < i) continue
    if (r.at > i) segs.push({ text: line.slice(i, r.at) })
    segs.push({ text: line.slice(r.at, r.at + r.len), ref: r.ref })
    i = r.at + r.len
  }
  if (i < line.length) segs.push({ text: line.slice(i) })
  return segs
}

/** every line referenced in `path` by this output, sorted, unique (the panel's previous/next stops) */
export function marksFor(lines: Seg[][], path: string): number[] {
  const set = new Set<number>()
  for (const l of lines) for (const s of l) if (s.ref?.path === path && s.ref.line) set.add(s.ref.line)
  return [...set].sort((a, b) => a - b)
}

/**
 * Inline code in an answer that names a file: `src/a.ts:12`, `src/a.ts#L12`, `src/a.ts (line 12)`, `src/a.ts`.
 * A bare file name needs a line or a known extension plus a folder, so `foo.bar` stays code.
 */
export function parseRefText(s: string, cwd?: string): FileRef | undefined {
  const t = s.trim()
  if (!t || t.length > 300 || /\s/.test(t.replace(/ \(lines? \d+(?:-\d+)?\)$/, ''))) return undefined
  const m = new RegExp(String.raw`^(${PATH_SRC})(?:(?::(\d+)(?::(\d+)|-(\d+))?)|(?:#L(\d+)(?:-L?(\d+))?)|(?: \(lines? (\d+)(?:-(\d+))?\)))?$`).exec(t)
  if (!m) return undefined
  const line = num(m[2] ?? m[5] ?? m[7])
  const p = m[1]!
  if (/^[a-z]+:\/\//i.test(t)) return undefined
  if (!line && !(p.includes('/') && plausible(p, false))) return undefined
  if (line && !plausible(p, true)) return undefined
  return mk(normPath(p, cwd), line, num(m[3]), num(m[4] ?? m[6] ?? m[8]))
}

/** `src/a.ts:12` for copying */
export const refLabel = (r: FileRef) => `${r.path}${r.line ? `:${r.line}${r.col ? `:${r.col}` : ''}` : ''}`

/* ---------------------------------------------------------------- go to file */

/** "cart:7" → { q: 'cart', line: 7 } */
export function splitQuery(q: string): { q: string; line?: number } {
  const m = /^(.*?)(?::(\d+))?\s*$/.exec(q.trim())!
  return { q: m[1]!.trim(), ...(m[2] ? { line: Number(m[2]) } : {}) }
}

/** rank workspace files for Go to file: the file name counts more than the folders; recent files first when empty */
export function rankFiles(files: string[], q: string, recent: string[] = [], limit = 50): { path: string; hits: number[] }[] {
  const query = q.trim()
  if (!query) {
    const rec = recent.filter((r) => files.includes(r))
    const rest = files.filter((f) => !rec.includes(f))
    return [...rec, ...rest].slice(0, limit).map((path) => ({ path, hits: [] }))
  }
  const scored: { path: string; hits: number[]; score: number }[] = []
  for (const f of files) {
    const base = f.slice(f.lastIndexOf('/') + 1)
    const off = f.length - base.length
    const b = fuzzy(query, base)
    const whole = fuzzy(query, f)
    if (!b && !whole) continue
    const useBase = b && (!whole || b.score + 8 >= whole.score)
    const hits = useBase ? b!.hits.map((h) => h + off) : whole!.hits
    const score = (useBase ? b!.score + 8 : whole!.score) + (recent.includes(f) ? 3 : 0) - f.split('/').length * 0.3
    scored.push({ path: f, hits, score })
  }
  return scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length).slice(0, limit).map(({ path, hits }) => ({ path, hits }))
}

/* ---------------------------------------------------------------- history */

export interface PeekTarget extends FileRef {
  /** lines to step through with previous/next (refs from the same card) */
  marks?: number[]
  /** what the marks are ("reference", "problem", "match") */
  markLabel?: string
  /** bump to re-centre the same target */
  nonce?: number
  /** BL-106c: where the peek was opened from, so its head can offer a way back */
  from?: PeekFrom
  /** BL-106c: a caveat shown above the code (e.g. staged line numbers that moved in the working tree) */
  note?: string
  /** BL-106d: open the find bar with this query (a result from Search in files) */
  find?: { q: string; opts: { caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean } }
}

/** BL-106c: the Git panel, or the review dialog at a scope/turn/file */
export type PeekFrom = { kind: 'git' } | { kind: 'search' } | { kind: 'review'; scope: 'turn' | 'session' | 'tree'; index?: number; path?: string }

export interface PeekHistory {
  stack: PeekTarget[]
  at: number
}

/** push a target; opening the same file+line again only re-centres it */
export function pushPeek(h: PeekHistory, t: PeekTarget, max = 30): PeekHistory {
  const cur = h.stack[h.at]
  if (cur && cur.path === t.path && cur.line === t.line) return { stack: h.stack.map((x, i) => (i === h.at ? { ...t, nonce: (cur.nonce ?? 0) + 1 } : x)), at: h.at }
  const stack = [...h.stack.slice(0, h.at + 1), t].slice(-max)
  return { stack, at: stack.length - 1 }
}

/** step the current target to the next/previous mark (wraps around) */
export function stepMark(t: PeekTarget, dir: 1 | -1): PeekTarget {
  const marks = t.marks ?? []
  if (!marks.length) return t
  const cur = t.line ?? 0
  const next = dir === 1 ? (marks.find((m) => m > cur) ?? marks[0]!) : ([...marks].reverse().find((m) => m < cur) ?? marks[marks.length - 1]!)
  return { ...t, line: next, col: undefined, endLine: undefined }
}

/** which word the marks are, from the tool that produced them */
export function markLabelFor(tool?: string): string {
  if (tool === 'FindReferences') return 'reference'
  if (tool === 'GoToDefinition') return 'definition'
  if (tool === 'Diagnostics') return 'problem'
  if (tool === 'Grep') return 'match'
  if (tool === 'CodeCalls') return 'call'
  if (tool === 'CodeOutline' || tool === 'RepoMap' || tool === 'Symbols') return 'declaration'
  return 'location'
}

/** chunk lines so the panel can skip painting what is off screen (content-visibility per chunk) */
export function chunkLines(n: number, size = 200): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = []
  for (let i = 0; i < n; i += size) out.push({ from: i, to: Math.min(n, i + size) })
  return out
}

/** "1.3 KB" */
export function fmtSize(b: number): string {
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10 * 1024 ? 1 : 0)} KB`
  return `${(b / 1024 / 1024).toFixed(1)} MB`
}
