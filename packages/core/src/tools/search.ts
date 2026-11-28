import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { rgPath } from './util'
import { PermissionEngine, isSecretFile, type PermissionRules } from '../permission/engine'

/** BL-106d: options of a workspace text search (the desktop "Search in files" panel) */
export interface SearchFilesOptions {
  query: string
  regex?: boolean
  caseSensitive?: boolean
  wholeWord?: boolean
  /** comma-separated globs, e.g. "src/**, *.ts" (only files matching one of them) */
  include?: string
  /** comma-separated globs to leave out, e.g. "test/**" */
  exclude?: string
  /** Read deny rules from settings (denied files are left out and counted) */
  rules?: PermissionRules
  /** stop after this many matching lines in all (default 2000) */
  maxMatches?: number
  /** lines kept per file (default 100; the file's `count` still says how many there were) */
  maxPerFile?: number
  /** BL-106e: lines of context before and after each kept match (ripgrep -C, 0..5; default 0) */
  context?: number
  signal?: AbortSignal
}

/** BL-106e: a line around a match (only with `context`) */
export interface SearchContextLine {
  line: number
  /** leading whitespace removed (see `indent`), long lines cut to the first 240 chars */
  text: string
  /** leading whitespace width in columns (tab = 4), for relative indentation in the results */
  indent: number
}

export interface SearchLine {
  /** 1-based */
  line: number
  /** line text (long lines are cut around the first match; `pre` says how many chars were dropped in front) */
  text: string
  pre: number
  /** [start, end) character ranges inside `text` */
  ranges: [number, number][]
  /** BL-106e (only with `context`): leading whitespace width of the line (tab = 4) */
  indent?: number
  before?: SearchContextLine[]
  after?: SearchContextLine[]
}

export interface SearchFile {
  /** workspace-relative, `/`-separated */
  path: string
  /** matching lines found in this file */
  count: number
  lines: SearchLine[]
}

export interface SearchFilesResult {
  files: SearchFile[]
  /** matching lines in all */
  total: number
  /** the search stopped at `maxMatches` */
  truncated: boolean
  /** files with matches that were not shown: secret-looking names, Read deny rules */
  skipped: { secret: number; denied: number }
  /** bad pattern / glob (no results) */
  error?: string
  ms: number
}

const MAX_LINE = 240

export function splitGlobs(s?: string): string[] {
  return (s ?? '')
    .split(',')
    .map((g) => g.trim())
    .filter(Boolean)
}

export const MAX_SEARCH_CONTEXT = 5

/** leading whitespace width in columns (tab = 4) */
export function indentWidth(text: string): number {
  let n = 0
  for (const c of text) {
    if (c === ' ') n++
    else if (c === '\t') n += 4 - (n % 4)
    else break
  }
  return n
}

function toContext(lineNo: number, raw: string): SearchContextLine {
  const text = raw.replace(/\r?\n$/, '')
  const body = text.trimStart()
  return { line: lineNo, text: body.length > MAX_LINE ? body.slice(0, MAX_LINE) : body, indent: indentWidth(text) }
}

/** a match line as UTF-16 text with UTF-16 ranges (ripgrep reports byte offsets) */
function toLine(lineNo: number, raw: string, subs: { start: number; end: number }[]): SearchLine {
  const buf = Buffer.from(raw, 'utf8')
  const ch = (b: number) => buf.subarray(0, b).toString('utf8').length
  let text = raw.replace(/\r?\n$/, '')
  let ranges: [number, number][] = subs.map((s) => [ch(s.start), ch(s.end)] as [number, number]).filter(([a, b]) => b > a && a < text.length)
  ranges = ranges.map(([a, b]) => [a, Math.min(b, text.length)])
  let pre = 0
  if (text.length > MAX_LINE) {
    const first = ranges[0]?.[0] ?? 0
    pre = Math.max(0, Math.min(first - 40, text.length - MAX_LINE))
    text = text.slice(pre, pre + MAX_LINE)
    ranges = ranges.map(([a, b]) => [a - pre, b - pre] as [number, number]).filter(([a, b]) => a >= 0 && b <= MAX_LINE && b > a)
  }
  // leading indentation is noise in a results list; keep the offsets right
  const lead = text.length - text.trimStart().length
  if (lead) {
    text = text.slice(lead)
    pre += lead
    ranges = ranges.map(([a, b]) => [Math.max(0, a - lead), b - lead] as [number, number]).filter(([, b]) => b > 0)
  }
  return { line: lineNo, text, pre, ranges }
}

/**
 * Search the text of a workspace with ripgrep (.gitignore respected, dotfiles included except `.git/`),
 * applying the same limits as the code peek: secret-looking files and Read deny rules are never shown.
 * Literal by default; never throws (errors come back in `error`).
 */
export function searchFiles(cwd: string, o: SearchFilesOptions): Promise<SearchFilesResult> {
  const t0 = Date.now()
  const root = path.resolve(cwd)
  const maxMatches = o.maxMatches ?? 2000
  const maxPerFile = o.maxPerFile ?? 100
  const out: SearchFilesResult = { files: [], total: 0, truncated: false, skipped: { secret: 0, denied: 0 }, ms: 0 }
  const done = () => ((out.ms = Date.now() - t0), out)
  if (!o.query) return Promise.resolve(done())
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    out.error = `Folder not found: ${root}`
    return Promise.resolve(done())
  }
  const ctx = Math.max(0, Math.min(MAX_SEARCH_CONTEXT, Math.floor(o.context ?? 0) || 0))
  const args = ['--json', '--hidden', '--no-require-git', '--glob', '!.git/', '--sort', 'path', '--max-columns', '4000', '--max-count', String(maxPerFile * 5)]
  if (!o.regex) args.push('--fixed-strings')
  if (!o.caseSensitive) args.push('--ignore-case')
  if (o.wholeWord) args.push('--word-regexp')
  if (ctx) args.push('--context', String(ctx))
  for (const g of splitGlobs(o.include)) args.push('--glob', g)
  for (const g of splitGlobs(o.exclude)) args.push('--glob', g.startsWith('!') ? g : `!${g}`)
  args.push('--', o.query, '.')
  const engine = new PermissionEngine({ rules: o.rules, cwd: root })
  const verdict = new Map<string, 'ok' | 'secret' | 'denied'>()
  const check = (rel: string) => {
    let v = verdict.get(rel)
    if (v) return v
    const abs = path.join(root, rel)
    v = isSecretFile(abs) ? 'secret' : engine.denyReason({ tool: 'Read', kind: 'read', paths: [abs] }) ? 'denied' : 'ok'
    verdict.set(rel, v)
    if (v !== 'ok') out.skipped[v]++
    return v
  }
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(rgPath, args, { cwd: root, signal: o.signal })
    } catch (e) {
      out.error = (e as Error).message
      return resolve(done())
    }
    let buf = ''
    let stderr = ''
    let stopped = false
    let cur: SearchFile | undefined
    // BL-106e: context lines arrive as separate events around the matches, in line order
    let pending: SearchContextLine[] = []
    let last: SearchLine | undefined
    let ctxPath = ''
    const sameFile = (rel: string) => {
      if (ctxPath !== rel) ((ctxPath = rel), (pending = []), (last = undefined))
    }
    const onContext = (rel: string, n: number, text: string) => {
      sameFile(rel)
      if (last && n - last.line <= ctx && (last.after?.length ?? 0) < ctx) (last.after ??= []).push(toContext(n, text))
      else pending = [...pending, toContext(n, text)].slice(-ctx)
    }
    const onLine = (l: string) => {
      if (stopped || !l) return
      let ev: any
      try {
        ev = JSON.parse(l)
      } catch {
        return
      }
      if (ev.type !== 'match' && !(ctx && ev.type === 'context')) return
      const p = ev.data?.path?.text
      const text = ev.data?.lines?.text
      if (typeof p !== 'string' || typeof text !== 'string') return
      const rel = p.replace(/\\/g, '/').replace(/^\.\//, '')
      if (check(rel) !== 'ok') return
      const n = ev.data.line_number ?? 0
      if (ev.type === 'context') return onContext(rel, n, text)
      sameFile(rel)
      if (!cur || cur.path !== rel) out.files.push((cur = { path: rel, count: 0, lines: [] }))
      cur.count++
      out.total++
      if (cur.lines.length < maxPerFile) {
        const l = toLine(n, text, (ev.data.submatches ?? []).map((s: any) => ({ start: s.start, end: s.end })))
        if (ctx) {
          l.indent = indentWidth(text)
          const before = pending.filter((c) => c.line < n && c.line >= n - ctx)
          if (before.length) l.before = before
        }
        cur.lines.push(l)
        last = l
      } else last = undefined
      pending = []
      if (out.total >= maxMatches) {
        stopped = true
        out.truncated = true
        child.kill()
      }
    }
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (d: string) => {
      buf += d
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        onLine(buf.slice(0, i))
        buf = buf.slice(i + 1)
      }
    })
    child.stderr!.on('data', (d) => (stderr += d))
    child.on('error', (e) => {
      if (!stopped) out.error = e.message
      resolve(done())
    })
    child.on('close', (code) => {
      if (!stopped) onLine(buf)
      if (!stopped && code !== null && code > 1) {
        const msg = stderr.trim().split('\n').filter((x) => !/^rg: .*(permission denied|No such file)/i.test(x))
        if (!out.total && msg.length) out.error = msg.join('\n').replace(/^rg: /, '').slice(0, 400)
      }
      resolve(done())
    })
  })
}
