import { checkOfficePayload, type OfficePayload } from './work-office'
import { xml } from './work-office-xml'
import { slidePackage } from './work-slides-package'

export class SlideSizeError extends Error {}
const ink = '143731', green = '087761', mint = 'B8E3CC', grey = '556B65', paper = 'FAF9F5'
const u = (points: number) => Math.round(points * 12700)
const fill = (c: string) => '<a:solidFill><a:srgbClr val="' + c + '"/></a:solidFill>'
const at = (x: number, y: number, w: number, h: number) =>
  '<a:off x="' + u(x) + '" y="' + u(y) + '"/><a:ext cx="' + u(w) + '" cy="' + u(h) + '"/>'
const n = (i: number) => String(i).padStart(2, '0')
const limit = () => { throw new SlideSizeError() }

// Conservative point budgets for proportional Latin and full-width scripts.
// Explicit breaks make pagination stable if another Office viewer substitutes fonts.
function wrap(text: string, width: number, size: number) {
  const result: string[] = []
  const capacity = width / size * .93
  const cost = (c: string) => /[il!., '|]/.test(c) ? .32 : /[mwW]/.test(c) ? 1 :
    /[a-z0-9]/.test(c) ? .59 : /[A-Z]/.test(c) ? .82 : 1.04
  // No 60-page report can fit >1,000 lines in a single box.
  if (text.length > 160_000) limit()
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (result.length > 1000) limit()
    let line = '', length = 0
    for (const word of paragraph.replace(/\t/g, ' ').match(/[A-Za-z0-9.,%+-]+|./gu) ?? []) {
      const w = Array.from(word).reduce((a, b) => a + cost(b), 0)
      if (line && length + w > capacity && w <= capacity) {
        result.push(line.trimEnd())
        line = ''
        length = 0
      }
      for (const ch of word) {
        if (length + cost(ch) > capacity) {
          result.push(line.trimEnd())
          line = ''
          length = 0
        }
        if (!line && ch === ' ') continue
        length += cost(ch)
        line += ch
      }
    }
    result.push(line)
  }
  return result
}

function paras(lines: string[], size: number, color: string, bold: boolean, right = false) {
  const font = '<a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/>'
  const style = '<a:rPr lang="en-US" altLang="zh-CN" sz="' + Math.round(size * 100) +
    '" b="' + Number(bold) + '">' + fill(color) + font + '</a:rPr>'
  const align = '<a:pPr algn="' + (right ? 'r' : 'l') + '"><a:lnSpc><a:spcPts val="' + Math.round(size * 144) + '"/></a:lnSpc><a:buNone/></a:pPr>'
  return lines.map(line => '<a:p>' + align + '<a:r>' + style + '<a:t>' + xml(line) + '</a:t></a:r></a:p>').join('')
}

function page(background: string) {
  let id = 1
  const shapes: string[] = []
  const shape = (name: string, x: number, y: number, w: number, h: number, color: string, body = '') => {
    shapes.push('<p:sp><p:nvSpPr><p:cNvPr id="' + ++id + '" name="' + name + ' ' + id + '"/><p:cNvSpPr' +
      (body ? ' txBox="1"' : '') + '/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm>' + at(x, y, w, h) +
      '</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' + (color ? fill(color) : '<a:noFill/>') +
      '<a:ln><a:noFill/></a:ln></p:spPr>' + body + '</p:sp>')
  }
  return {
    finish: () => ({ background, body: shapes.join('') }),
    rule: (y: number, color: string) => shape('Rule', 56, y, 848, .85, color),
    text(text: string | string[], size: number, x: number, y: number, w: number, color: string, bold = false, right = false) {
      const lines = typeof text === 'string' ? [text] : text
      const height = Math.ceil(size * 1.44 * lines.length + 2)
      if (y + height > 540) limit()
      shape('Text', x, y, w, height, '', '<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:noAutofit/></a:bodyPr>' +
        '<a:lstStyle/>' + paras(lines, size, color, bold, right) + '</p:txBody>')
      return y + height
    },
    table(rows: Row[], widths: number[], right: boolean[], y: number, size: number) {
      const h = rows.reduce((sum, r) => sum + r.height, 0)
      const grid = widths.map(w => '<a:gridCol w="' + u(w) + '"/>').join('')
      const contents = rows.map((row, i) => '<a:tr h="' + u(row.height) + '">' + row.cells.map((cell, j) => {
        const lines = ['L', 'R', 'T', 'B'].map(s => '<a:ln' + s + '><a:noFill/></a:ln' + s + '>').join('')
        return '<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>' + paras(cell, size, i ? ink : 'FFFFFF', !i || right[j], right[j]) +
          '</a:txBody><a:tcPr marL="152400" marR="152400" marT="0" marB="0" anchor="ctr">' + lines +
          fill(!i ? ink : i % 2 ? 'E6F1E9' : 'F1F5F2') + '</a:tcPr></a:tc>'
      }).join('') + '</a:tr>').join('')
      shapes.push('<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="' + ++id + '" name="Table ' + id + '"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>' +
        '<p:xfrm>' + at(56, y, 848, h) + '</p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">' +
        '<a:tbl><a:tblPr/><a:tblGrid>' + grid + '</a:tblGrid>' + contents + '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>')
    },
  }
}

type Row = { cells: string[][]; height: number }
export function reportPptx(report: OfficePayload) {
  checkOfficePayload(report)
  const zh = /\p{Script=Han}/u.test(report.title + report.summary)
  const pages: ReturnType<typeof page>[] = []
  const start = (label: string, cover = false) => {
    if (pages.length >= 60) limit()
    const p = page(cover ? ink : paper)
    pages.push(p)
    const tint = cover ? mint : green
    p.text(label, 14, 56, 26, 740, tint, true)
    p.text(n(pages.length), 14, 822, 26, 82, tint, true, true)
    p.rule(65, cover ? '518374' : 'C6D6CD')
    return p
  }
  function prose(heading: string, body: string, lead: boolean) {
    let size = lead ? 48 : 32
    let title = wrap(heading, 848, size)
    while (title.length > 3 && size > 20) title = wrap(heading, 848, size -= 2)
    if (title.length > 4) limit()
    const lines = wrap(body, 848, 21)
    let continuation = false
    do {
      const cover = lead && !continuation
      const label = lead ? zh ? '摘要' : 'Overview' : zh ? '分析' : 'Analysis'
      const p = start(label + (continuation ? zh ? ' · 续' : ' · Continued' : ''), cover)
      const y = p.text(title, size, 56, cover && lines.length < 6 && title.length <= 2 ? 140 : 93, 848, cover ? 'FFFFFF' : ink, true) + 25
      const count = Math.floor((488 - y) / 31)
      if (count < 1) limit()
      p.text(lines.splice(0, count), 21, 56, y, 848, cover ? mint : grey)
      continuation = true
    } while (lines.length)
  }
  prose(report.title, report.summary, true)
  for (const s of report.sections) prose(s.heading, s.body, false)
  for (const [index, table] of report.tables.entries()) {
    const count = table.columns.length
    if (count > 8) limit()
    const size = count <= 4 ? 18 : 14
    const widths = table.columns.map(() => 848 / count)
    const right = table.columns.map((_, j) => table.values.some(r => typeof r[j] === 'number') &&
      table.values.every(r => r[j] == null || typeof r[j] === 'number'))
    const row = (values: (string | number | null)[]): Row => {
      const cells = values.map((value, i) => wrap(String(value ?? ''), widths[i] - 24, size))
      const height = Math.ceil(Math.max(...cells.map(lines => lines.length)) * size * 1.44 + 19)
      return { cells, height }
    }
    const header = row(table.columns)
    const subtitle = wrap(table.summary, 848, 14)
    const title = wrap(table.path, 848, 23)
    if (title.length > 2 || subtitle.length > 3) limit()
    let j = 0
    do {
      const p = start((zh ? '数据核算  ' : 'Calculation  ') + n(index + 1))
      const y = p.text(title, 23, 56, 88, 848, ink, true) + 5
      const top = p.text(subtitle, 14, 56, y, 848, grey) + 20
      const rows = [header]
      let bottom = top + header.height
      while (j < table.values.length) {
        const next = row(table.values[j]!)
        if (bottom + next.height > 489) break
        rows.push(next)
        j++
        bottom += next.height
      }
      if (bottom > 489 || (rows.length === 1 && table.values.length)) limit()
      p.table(rows, widths, right, top, size)
    } while (j < table.values.length)
  }
  let y = 0
  let list: ReturnType<typeof page> | undefined
  for (const [index, s] of report.sources.entries()) {
    const lines = wrap(s.label && s.label !== s.ref ? s.label + '  ·  ' + s.ref : s.ref, 762, 16)
    const height = Math.ceil(23.04 * lines.length) + 36
    if (height > 395) limit()
    if (!list || y + height > 501) {
      list = start(zh ? '来源记录' : 'Sources')
      y = 100
    }
    list.text(n(index + 1), 14, 56, y + 2, 54, green, true)
    list.text(lines, 16, 122, y, 762, ink, true)
    if (s.digest && /^[a-f0-9]{64}$/i.test(s.digest)) list.text('SHA-256    ' + s.digest, 11, 122, y + height - 31, 762, grey)
    y += height + 12
  }
  return slidePackage(pages.map(p => p.finish()))
}
