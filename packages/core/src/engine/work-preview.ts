import { decodePng, encodePng } from '../context/image-resize'
import { documentText } from '../tools/work-document'
import { excelSheet } from '../tools/work-document-sheet'
import { readText } from '../tools/work-read'

export type WorkPreviewRequest = { reference: string; path: string; digest: string; page?: number; sheet?: string }
type PreviewContent =
  | { kind: 'text'; text: string; page: number; pages: number; truncated: boolean }
  | { kind: 'image'; data: string; width: number; height: number }
  | { kind: 'table'; sheet: string; names: string[]; columns?: string[]; rows: string[][]; page: number; pages: number; offset: number; total: number; truncated: boolean }

export type WorkFilePreview =
  | { state: 'same'; digest: string; path: string; content: PreviewContent }
  | { state: 'changed' | 'unavailable' | 'unsupported' }

// Never put a file URL, the source document, a rendered HTML fragment, or
// model-supplied markup in a preview. Reopen on every sheet/page change.
export async function renderPreview(bytes: Buffer, request: WorkPreviewRequest, signal?: AbortSignal): Promise<PreviewContent | undefined> {
  const { path, sheet, page = 1 } = request
  if (!Number.isInteger(page) || page < 1 || (sheet !== undefined && !path.endsWith('.xlsx'))) return
  if (path.endsWith('.png')) {
    if (page !== 1 || bytes.length < 33 || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 12_000_000) return
    const decoded = decodePng(bytes)
    if (!decoded || decoded.width > 8192 || decoded.height > 8192 ||
      decoded.width !== bytes.readUInt32BE(16) || decoded.height !== bytes.readUInt32BE(20)) return
    // Strip all ancillary chunks. Return only a fresh encoding of RGB(A) pixels.
    const pixels = encodePng(decoded)
    if (pixels.length > 2 * 1024 * 1024) return
    return { kind: 'image', data: pixels.toString('base64'), width: decoded.width, height: decoded.height }
  }
  if (path.endsWith('.xlsx')) {
    const result = excelSheet(bytes, sheet)
    const { rows, names } = result
    // Screen the whole worksheet with the same limits and redaction checks
    // as Read. Slice only afterwards, never preview a hidden/formula sheet.
    readText(Buffer.from(rows.map(row => row.map(s => s.replace(/[\r\n\t]/g, ' ')).join('\t')).join('\n')), path)
    const width = rows[0]!.length
    const size = Math.min(48, Math.max(8, Math.floor(512 / width)))
    const offset = (page - 1) * size
    if (offset >= rows.length) return
    const cellLimit = width === 1 ? 2800 : Math.ceil(160_000 / (width * size))
    let truncated = false
    const project = (row: string[]) => row.map(cell => {
      if (cell.length <= cellLimit) return cell
      truncated = true
      return cell.slice(0, cellLimit) + '…'
    })
    const view = rows.slice(offset, offset + size).map(project)
    const columns = offset && width > 1 ? project(rows[0]) : undefined
    return { kind: 'table', names, sheet: result.sheet, columns, rows: view, offset, total: rows.length, page, pages: Math.ceil(rows.length / size), truncated }
  }
  if (!/\.(docx|pptx|pdf)$/.test(path)) return
  const doc = await documentText(path, bytes, undefined, undefined, signal)
  readText(Buffer.from(doc.text), path)
  const pages = 'pages' in doc ? doc.pages : [doc.text]
  const text = pages[page - 1]
  if (text === undefined) return
  return { kind: 'text', page, pages: pages.length, text: text.slice(0, 96_000), truncated: text.length > 96_000 }
}
