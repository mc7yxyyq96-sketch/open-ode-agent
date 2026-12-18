import { redactAs } from '../secrets/redact-kinds'
import { DocumentError, officeParts, requireDoc, type XmlReader } from './work-document-package'

const bad = 'Invalid Excel workbook. Use a plain .xlsx worksheet with a header.'
const limits = 'The Excel worksheet exceeds safe table limits. Reduce the rows, columns or cell sizes.'

function column(ref: string, row: number) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref)
  requireDoc(match && Number(match[2]) === row, bad)
  const index = [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
  requireDoc(index < 64, limits)
  return index
}

const decode = (s: string) => s.replace(/_x([0-9a-f]{4})_/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))

/** Only stored scalar cells. No recalculation, cached formula values, links, styles
 * or formatting conversions. Retain decimal literals for integer-based analysis. */
function worksheet(strings: string[], read: (reader: XmlReader) => void) {
  const rows: string[][] = []
  let data = false, value = false, phonetic = false, type = '', raw = ''
  let row: string[] | undefined
  let col = -1, number = 0, chars = 0, width = 0, cells = 0
  read({
    open(local, a) {
      if (local === 'sheetData') data = true
      if (!data) return
      if (local === 'f') throw new DocumentError('Excel formulas are unsupported. Paste the calculated values into a new worksheet.')
      if (local === 'row') {
        const n = a.r === undefined ? number + 1 : Number(a.r)
        requireDoc(!row && Number.isInteger(n) && n > number && n <= 1048576, bad)
        number = n
        row = []
      } else if (local === 'c') {
        requireDoc(row && col < 0 && ++cells <= 500_000, limits)
        col = a.r === undefined ? row.length : column(a.r, number)
        requireDoc(col >= row.length && col < 64, bad)
        type = a.t ?? 'n'
        requireDoc(['n', 's', 'str', 'inlineStr', 'b', 'd'].includes(type), 'Unsupported or invalid Excel cell value.')
        raw = ''
      } else if (local === 'rPh') phonetic = true
      else if (local === 'v' || (local === 't' && type === 'inlineStr' && !phonetic)) value = true
    },
    text(s) { if (value && col >= 0) raw += s },
    close(local) {
      if (local === 'sheetData') data = false
      if (!data) return
      if (local === 'v' || local === 't') value = false
      else if (local === 'rPh') phonetic = false
      else if (local === 'c') {
        requireDoc(row && col >= 0, bad)
        let text = raw
        if (type === 's') {
          requireDoc(/^\d+$/.test(raw) && Number(raw) < strings.length, bad)
          text = strings[Number(raw)]
        } else if (type === 'b') {
          requireDoc(raw === '0' || raw === '1', bad)
          text = raw === '1' ? 'TRUE' : 'FALSE'
        } else if (type === 'n' && raw) {
          requireDoc(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(raw), bad)
        }
        chars += text.length
        requireDoc(text.length <= 32_767 && chars <= 4_000_000, limits)
        while (row.length < col) row.push('')
        row.push(decode(text))
        col = -1
      } else if (local === 'row') {
        requireDoc(row && col === -1, bad)
        if (row.some(c => c.trim())) {
          while (!row.at(-1)) row.pop()
          width = Math.max(width, row.length)
          requireDoc(rows.length <= 50_000 && (rows.length + 1) * width <= 500_000, limits)
          rows.push(row)
        }
        row = undefined
      }
    },
  })
  requireDoc(rows.length, 'The selected Excel worksheet is empty.')
  for (const row of rows) while (row.length < width) row.push('')
  return rows
}

export function excelSheet(bytes: Buffer, requested?: string) {
  const main = 'xl/workbook.xml'
  const parts = officeParts(bytes, main)
  const sheets = new Map<string, string>()
  parts.read(main, 'workbook', {
    open(n, a) {
      if (n !== 'sheet' || (a.state && a.state !== 'visible')) return
      const name = a.name
      const id = Object.keys(a).find(k => k.endsWith(':id'))
      requireDoc(id && name && !sheets.has(name) && sheets.size < 128 && name.length <= 64 &&
        !/[\p{Cc}\p{Cf}]/u.test(name) && redactAs(redactAs(name, 'command'), 'output') === name, bad)
      const target = parts.target(a[id])
      if (/^xl\/worksheets\/[^/]+\.xml$/.test(target)) sheets.set(name, target)
    },
  })
  const names = [...sheets.keys()]
  const sheet = requested ?? names[0]
  requireDoc(names.length, 'No visible Excel worksheets.')
  const target = sheets.get(sheet)
  requireDoc(target, 'Choose a visible worksheet. Available names: ' + JSON.stringify(names.slice(0, 12)))
  const strings: string[] = []
  if (parts.has('xl/sharedStrings.xml')) {
    let item = '', capture = false, phonetic = false
    parts.read('xl/sharedStrings.xml', 'sst', {
      open(n) {
        if (n === 'si') item = ''
        if (n === 'rPh') phonetic = true
        if (n === 't' && !phonetic) capture = true
      },
      text(s) { if (capture) item += s },
      close(n) {
        if (n === 't') capture = false
        if (n === 'rPh') phonetic = false
        if (n === 'si') {
          requireDoc(strings.length < 150_000 && item.length <= 32_767, limits)
          strings.push(item)
        }
      },
    })
  }
  const rows = worksheet(strings, reader => parts.read(target, 'worksheet', reader))
  return { rows, sheet, names, detail: 'XLSX · ' + sheet }
}
