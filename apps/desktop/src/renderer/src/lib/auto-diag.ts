// BL-259: the problems part of core's auto-diagnostics note ("[Diagnostics after this edit …]" + per-file rows) as
// data, so the edit card can show a foldable problem list whose rows jump to the line, and mark those lines in the diff.
// Pure (no React). Core's text format (packages/core/src/tools/lsp.ts diagnosticsAfterEdit):
//   src/cart.ts
//     9:63  error TS2345  Argument of type …
//          9│ const base = …
//     … 3 more errors (run Diagnostics)
// Anything else in the text → undefined, and the card keeps showing the plain text.

export type DiagSeverity = 'error' | 'warning'

export interface DiagProblem {
  line: number
  col: number
  sev: DiagSeverity
  code?: string
  message: string
  /** the source line core quoted under the problem */
  src?: string
}

export interface DiagFile {
  path: string
  problems: DiagProblem[]
  /** "… 3 more errors (run Diagnostics)": problems core did not list */
  moreErrors: number
  moreWarnings: number
}

const PROBLEM = /^\s+(\d+):(\d+)\s\s(error|warning)(?: (\S+))?\s\s(.*)$/
const SRC = /^\s+(\d+)│ ?(.*)$/
const MORE = /^\s+… (\d+) more (errors?|warnings?)\b.*$/

export function parseAutoDiag(text: string | undefined): DiagFile[] | undefined {
  if (!text?.trim()) return undefined
  const files: DiagFile[] = []
  let cur: DiagFile | undefined
  for (const raw of text.replace(/\s+$/, '').split('\n')) {
    if (!raw.trim()) continue
    let m: RegExpExecArray | null
    if (!/^\s/.test(raw)) {
      cur = { path: raw.trim(), problems: [], moreErrors: 0, moreWarnings: 0 }
      files.push(cur)
    } else if (!cur) return undefined
    else if ((m = PROBLEM.exec(raw))) cur.problems.push({ line: +m[1]!, col: +m[2]!, sev: m[3] as DiagSeverity, ...(m[4] ? { code: m[4] } : {}), message: m[5]! })
    else if ((m = SRC.exec(raw))) {
      const last = cur.problems[cur.problems.length - 1]
      if (!last || last.line !== +m[1]!) return undefined
      last.src = m[2]!
    } else if ((m = MORE.exec(raw))) {
      if (m[2]!.startsWith('error')) cur.moreErrors += +m[1]!
      else cur.moreWarnings += +m[1]!
    } else return undefined
  }
  return files.length && files.every((f) => f.problems.length || f.moreErrors || f.moreWarnings) ? files : undefined
}

/** errors / warnings in a file, the unlisted ones included */
export function fileCounts(f: DiagFile): { errors: number; warnings: number } {
  return {
    errors: f.problems.filter((p) => p.sev === 'error').length + f.moreErrors,
    warnings: f.problems.filter((p) => p.sev === 'warning').length + f.moreWarnings,
  }
}

/** the distinct problem lines of a file, in order (the peek steps through them) */
export const problemLines = (f: DiagFile) => [...new Set(f.problems.map((p) => p.line))].sort((a, b) => a - b)

/** which group is the edited file: core writes paths relative to the session folder; the card may hold either form */
export function sameFile(diagPath: string, filePath: string | undefined, cwd?: string): boolean {
  if (!filePath) return false
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '')
  const a = norm(diagPath)
  let b = norm(filePath)
  const root = cwd ? norm(cwd).replace(/\/+$/, '') + '/' : undefined
  // inside the session folder both are relative to it: they must be equal; otherwise only the tail can be compared
  if (root && b.startsWith(root)) return a === b.slice(root.length) || a === b
  return a === b || (!a.startsWith('/') && b.endsWith('/' + a))
}

export interface LineProblems {
  sev: DiagSeverity
  problems: DiagProblem[]
}

/** the edited file's problems by line (errors win over warnings for the line's colour) */
export function problemsByLine(f: DiagFile | undefined): Map<number, LineProblems> {
  const out = new Map<number, LineProblems>()
  for (const p of f?.problems ?? []) {
    const cur = out.get(p.line)
    out.set(p.line, { sev: cur?.sev === 'error' || p.sev === 'error' ? 'error' : 'warning', problems: [...(cur?.problems ?? []), p] })
  }
  return out
}

/** '+' and context rows of a diff are numbered in the new file, so a problem at line N belongs to the row numbered N that is not a removed line */
export function diffRowProblems(l: { sign: string; n?: string | number }, byLine: ReadonlyMap<number, LineProblems>): LineProblems | undefined {
  if (l.sign === '-' || l.sign === '…' || !l.n) return undefined
  return byLine.get(Number(l.n))
}

/** where the squiggle goes in the quoted source line: the word (or quoted string) starting at the column, else to the end */
export function squiggle(src: string, col: number): { before: string; mark: string; after: string } {
  const at = Math.max(0, Math.min(src.length, col - 1))
  const rest = src.slice(at)
  const m = /^(?:[A-Za-z_$][\w$]*|'[^']*'|"[^"]*"|`[^`]*`|\d[\w.]*)/.exec(rest)
  const len = m ? m[0].length : rest.trimEnd().length
  return { before: src.slice(0, at), mark: src.slice(at, at + Math.max(len, rest.length ? 1 : 0)), after: src.slice(at + Math.max(len, rest.length ? 1 : 0)) }
}

/** more than this many files → only the first starts open */
export const OPEN_FILES = 3
export const startsOpen = (files: DiagFile[]) => new Set(files.slice(0, files.length > OPEN_FILES ? 1 : files.length).map((f) => f.path))
