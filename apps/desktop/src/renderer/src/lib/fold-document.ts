import { REDACTED, SECRET_ENV_NAME } from '@ode/core/redact'
import { maskOutput } from './mask'

const ROW_LIMIT = 200
const COLUMN_LIMIT = 40
const TEXT_LIMIT = 120_000
const LINE_LIMIT = 1800

export type FoldGrid = {
  headers: string[]
  rows: string[][]
  measures: number[]
  label: number
}

export type FoldPage = {
  text: string
  partial: boolean
  masked: boolean
  markdown: boolean
  grid?: FoldGrid
}

// A bounded RFC 4180 reader. Never invent a closing quote or pad an uneven
// record. An invalid table falls back to the source view.
function records(input: string, delim: string) {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let closed = false
  for (let i = 0; i <= input.length; i++) {
    const c = input[i]
    if (quoted) {
      if (c === undefined) return
      if (c !== '"') field += c
      else if (input[i + 1] === '"') {
        field += '"'
        i++
      } else {
        closed = true
        quoted = false
      }
    } else if (c === delim || c === '\n' || c === undefined) {
      if (!row.length && !field && !closed && c !== delim) continue
      if (row.length >= COLUMN_LIMIT) return
      row.push(field)
      field = ''
      closed = false
      if (c !== delim) {
        if (rows.length && row.length !== rows[0].length) return
        rows.push(row)
        if (rows.length === ROW_LIMIT + 2) break
        row = []
      }
    } else if (closed) return
    else if (c === '"') {
      if (field) return
      quoted = true
    } else field += c
  }
  return rows
}

const numeric = (s: string) => {
  const raw = s.trim()
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)
    && Number.isFinite(Number(raw)) && Math.abs(Number(raw)) <= Number.MAX_SAFE_INTEGER
}

const privateField = (name: string) =>
  SECRET_ENV_NAME.test(name.trim().replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[\s.-]/g, '_')) ||
  /cookie|authorization|passphrase|bearer|密码|密钥|令牌/i.test(name)

// The source pane and all derived views must share the same redaction.
export function foldPage(path: string, raw: string, truncated: boolean): FoldPage {
  const safe = maskOutput(raw).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = safe.slice(0, TEXT_LIMIT).split('\n', LINE_LIMIT + 1)
  const cut = lines.slice(0, LINE_LIMIT).join('\n')
  const partial = truncated || cut.length !== safe.length
  const text = lines.length <= LINE_LIMIT && cut.length < safe.length && cut.includes('\n') ? cut.slice(0, cut.lastIndexOf('\n')) : cut
  const base: FoldPage = {
    text,
    partial,
    masked: safe.includes(REDACTED),
    // Avoid rendering huge sparse GFM tables or degenerate nesting from auto-opened files.
    markdown: /\.(?:md|markdown|mdx)$/i.test(path) && text.length <= 48_000
      && !lines.some(line => line.split('|', 65).length > 64 || /^(?:\s*>){50}/.test(line)),
  }
  if (!/\.[ct]sv$/i.test(path) || !text) return base
  const delim = /\.tsv$/i.test(path) ? '\t' : ','
  const parsed = records(text, delim)
  if (!parsed?.length) {
    if (privateField(text.split('\n', 1)[0].replaceAll(delim, '_').replaceAll('"', '')))
      return { ...base, text: REDACTED, masked: true }
    return base
  }
  const first = parsed[0]
  const secret = first.map(privateField)
  const hasHeader = secret.some(Boolean) || !first.some(numeric)
  const headers = hasHeader ? first : first.map((_, i) => '#' + (i + 1))
  const data = parsed.slice(hasHeader ? 1 : 0)
  const rows = data.slice(0, ROW_LIMIT)
  const limited = data.length > rows.length
  if (secret.some(Boolean)) {
    for (const row of rows) {
      for (let i = 0; i < row.length; i++) if (secret[i]) row[i] = REDACTED
    }
    base.masked = true
  }
  if (base.masked || limited) {
    const escape = (s: string) => s.includes(delim) || /["\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s
    base.text = (hasHeader ? [first, ...rows] : rows).map(row => row.map(escape).join(delim)).join('\n')
    base.partial ||= limited
  }
  if (rows.length) {
    const measures = headers.map((_, i) => i).filter(i => rows.every(r => numeric(r[i])))
    const label = headers.findIndex((_, i) => !secret[i] && !measures.includes(i))
    base.grid = { headers, rows, measures, label }
  }
  return base
}

/** All bars share one scale through zero, including mixed-sign data. */
export function foldBars(grid: FoldGrid, index: number) {
  if (!grid.measures.includes(index)) return []
  const values = grid.rows.map(row => Number(row[index]))
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  const range = high - low || 1
  return values.map((value, i) => ({
    label: grid.rows[i][grid.label]?.trim() || String(i + 1),
    text: grid.rows[i][index].trim(),
    negative: value < 0,
    zero: (-low / range) * 100,
    left: ((Math.min(0, value) - low) / range) * 100,
    width: (Math.abs(value) / range) * 100,
  }))
}
