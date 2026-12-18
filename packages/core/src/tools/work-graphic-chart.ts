import { DesktopError } from './work-desktop'
import { checkOfficePayload, type OfficePayload } from './work-office'
import { chartable } from './work-office-chart'
import { units, xml } from './work-office-xml'

type Table = OfficePayload['tables'][number]
type Row = { label: string; old: string | null; value: string | null; delta: string | null }
const invalid = () => new DesktopError('请选择完整的分组汇总或基线对照表，缩短过长的标签或数字。', 'Choose a complete grouped summary or baseline comparison with short labels and numbers.')
const ink = '#193333', muted = '#54686B', teal = '#007B6A', gray = '#90A3AD', rule = '#DDE5E4'

function clean(label: string, max: number) {
  if (!label.trim() || units(label) > max || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\uFFFE\uFFFF]/u.test(label)) throw invalid()
  return label
}

function numeric(v: string | number | null) {
  if (v === null) return null
  const s = String(v)
  if (s.length > 20 || !/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(s) || !Number.isFinite(Number(s))) throw invalid()
  return s
}

function chartData(table: Table) {
  const comparison = table.comparison === true
  if (table.columns.length !== (comparison ? 4 : 2) || !table.values.length || table.values.length > 40) throw invalid()
  const group = clean(table.columns[0], 42)
  const measure = comparison ? table.measure ?? '' : table.columns[1]
  if (measure) clean(measure, 66)
  const rows: Row[] = table.values.map(([label, a, b, c]) => {
    if (typeof label !== 'string') throw invalid()
    const old = comparison ? numeric(a) : null
    const value = numeric(comparison ? b : a)
    const delta = comparison ? numeric(c) : null
    // A missing group is not zero. Nor can it have an arithmetic difference.
    if ((old === null && value === null) || (old !== null && value !== null) !== (delta !== null)) throw invalid()
    return { label: clean(label, 42), old, value, delta }
  })
  if (new Set(rows.map(r => r.label)).size !== rows.length) throw invalid()
  return { comparison, group, measure, rows }
}

function metric(label: string, zh: boolean) {
  if (!zh) return label
  const names: Record<string, string> = { mean: '均值', sum: '合计', max: '最大值', min: '最小值', count: '计数' }
  const m = /^(sum|mean|max|min|count)\((.+)\)$/.exec(label)
  return m ? label === 'count(*)' ? '记录数' : m[2] + names[m[1]] : label
}

// Deliberately conservative advances for Latin and full-width labels. Keep
// group identities intact rather than truncating similar names to an ellipsis.
function wrap(s: string, max: number) {
  const lines = ['']
  let used = 0
  const width = (c: string) => /[a-z0-9.,_ -]/.test(c) ? 0.68 : 1.06
  for (const token of s.match(/[A-Za-z0-9_-]+|./gu) ?? []) {
    const advance = Array.from(token).reduce((n, c) => n + width(c), 0)
    if (used + advance > max && advance <= max) { lines.push(''); used = 0 }
    for (const char of token) {
      if (used + width(char) > max) { lines.push(''); used = 0 }
      lines[lines.length - 1] += char
      used += width(char)
    }
  }
  return lines.map(line => line.trim()).filter(Boolean)
}

/** Passive SVG from a verified table only. The renderer accepts no user XML,
 * URLs, CSS, destination names or executable arguments. Strings occur only
 * in escaped text nodes. Numeric coordinates are bounded by the page. */
export function graphicChart(report: OfficePayload, zh: boolean) {
  checkOfficePayload(report)
  const table = report.tables.find(t => t.comparison) ?? report.tables.find(chartable)
  if (!table) throw invalid()
  const { comparison, group, measure, rows } = chartData(table)
  const title = clean(report.title.trim(), 240)
  const tr = (cn: string, en: string) => zh ? cn : en
  const values = rows.flatMap(({ old, value }) => [Number(old), Number(value)])
  const low = Math.min(0, ...values), high = Math.max(0, ...values)
  if (!Number.isFinite(high - low)) throw invalid()

  const width = 1536, left = 72, right = width - left
  const longName = rows.some(r => units(r.label) > 16) || units(group) > 16
  const start = longName ? 430 : 326, end = comparison ? 802 : 1164
  const x = (n: number) => start + ((n - low) / (high - low || 1)) * (end - start)
  const x0 = x(0)
  const lines = wrap(title, 28)
  if (lines.length > 3) throw invalid()
  const top = 245 + (lines.length - 1) * 60
  const pitch = rows.length > 9 ? 90 : 108
  const bottom = top + pitch * rows.length, height = bottom + 102
  const body: string[] = []
  const text = (x: number, y: number, s: string, size: number, color = ink, anchor = 'start', weight = 400) =>
    body.push('<text x="' + x + '" y="' + y + '" fill="' + color + '" font-size="' + size + '" font-weight="' + weight +
      '" text-anchor="' + anchor + '" xml:space="preserve">' + xml(s) + '</text>')
  const rect = (x: number, y: number, w: number, h: number, color: string, r = 0) => body.push(
    '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + color + '" rx="' + r + '"/>')
  const label = (s: string, y: number, size: number, color: string) => {
    const parts = wrap(s, (start - left - 32) / size)
    if (parts.length > 3) throw invalid()
    parts.forEach((part, i) => text(left, y + (i - (parts.length - 1) / 2) * (size + 3), part, size, color))
  }
  const number = (n: string | null, x: number, y: number, color: string, bold = false) =>
    text(x, y, n ?? '—', n ? Math.min(30, Math.floor(255 / n.length)) : 25, n ? color : gray, 'end', bold ? 700 : 400)
  rect(0, 0, width, height, '#FFFFFF')
  rect(left, 55, 40, 5, teal, 2)
  text(128, 65, comparison ? tr('基线对照', 'Baseline comparison') : tr('分组汇总', 'Grouped summary'), 23, teal, 'start', 700)
  text(right, 65, metric(measure, zh), units(measure) > 50 ? 17 : 23, muted, 'end')
  lines.forEach((line, i) => text(left, 140 + i * 60, line, 47, ink, 'start', 700))
  const header = top - 28
  label(group, header, longName ? 18 : 22, muted)
  if (comparison) {
    rect(start, header - 12, 34, 10, gray, 5)
    text(start + 46, header, tr('基线', 'Baseline'), 22, muted)
    rect(start + 166, header - 12, 34, 10, teal, 5)
    text(start + 212, header, tr('本次', 'Current'), 22, muted)
    text(1000, header, tr('基线', 'Baseline'), 22, muted, 'end')
    text(1216, header, tr('本次', 'Current'), 22, muted, 'end')
    text(1380, header, tr('变化', 'Change'), 22, muted, 'middle')
  } else text(right, header, tr('汇总值', 'Value'), 22, muted, 'end')
  rect(left, top, right - left, 2, rule)
  rect(x0 - 1, top + 2, 2, bottom - top - 2, rule)
  rows.forEach(({ label: name, old, value, delta }, i) => {
    const y = top + (i + 0.5) * pitch
    rect(left, y + pitch / 2, right - left, 1, rule)
    label(name, y + 8, units(name) >= 24 ? 20 : 26, ink)
    const bar = (v: string | null, dy: number, h: number, color: string) => {
      if (v === null) return
      const px = x(Number(v))
      if (px !== x0) rect(Math.min(px, x0), y + dy - h / 2, Math.abs(px - x0), h, color, 5)
      else rect(x0 - 2, y + dy - 4, 4, 8, color, 2)
    }
    if (comparison) {
      bar(old, -11, 15, gray)
      bar(value, 11, 15, teal)
      number(old, 1000, y + 9, muted)
      number(value, 1216, y + 9, ink, true)
      const change = delta === null ? old === null ? tr('新增', 'Added') : tr('本次缺失', 'Absent')
        : Number(delta) > 0 && !delta.startsWith('+') ? '+' + delta : delta
      const [fg, bg] = delta === null ? ['#875017', '#FFF3E1'] : Number(delta) > 0 ? ['#07695E', '#E1F5EF']
        : Number(delta) < 0 ? ['#574698', '#F0EDFD'] : [muted, '#F1F4F4']
      rect(1296, y - 24, 168, 48, bg, 12)
      text(1380, y + 8, change, Math.min(25, Math.floor(221 / change.length)), fg, 'middle', 700)
    } else {
      bar(value, 0, 25, teal)
      number(value, right, y + 9, ink, true)
    }
  })
  const source = clean(table.path, 1024)
  const short = units(source) > 72 ? '…' + Array.from(source).slice(-34).join('') : source
  text(left, bottom + 62, tr('来源  ', 'Source  ') + short, 20, muted)
  text(right, bottom + 62, comparison ? tr('变化 = 本次 − 基线', 'Change = Current − Baseline')
    : rows.length + tr(' 个分组', ' groups'), 20, muted, 'end')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
    '" font-family="Inter, Noto Sans CJK SC, PingFang SC, Microsoft YaHei, sans-serif">' + body.join('') + '</svg>'
  const preview = [title, table.path, ...(comparison && measure ? [metric(measure, zh)] : []), table.columns.join('    '),
    ...table.values.map(row => row.map(v => v ?? '—').join('    '))]
  return { svg, width, height, preview }
}
