import { execFile } from 'node:child_process'
import { constants, accessSync } from 'node:fs'
import path from 'node:path'
import { DocumentError, officeParts, requireDoc, type XmlReader } from './work-document-package'
import { excelSheet } from './work-document-sheet'

export const binaryDocument = (ref: string) => /\.(docx|xlsx|pptx|pdf)$/i.test(ref)

export function pdfExtractor() {
  const paths = process.platform === 'win32'
    ? ['C:\\Program Files\\poppler\\Library\\bin\\pdftotext.exe', 'C:\\Program Files\\poppler\\bin\\pdftotext.exe']
    : ['/usr/bin/pdftotext', '/opt/homebrew/bin/pdftotext', '/usr/local/bin/pdftotext']
  return paths.find(file => {
    try { accessSync(file, constants.X_OK); return true } catch { return false }
  })
}

async function pdfText(bytes: Buffer, page?: number, signal?: AbortSignal) {
  const executable = pdfExtractor()
  requireDoc(executable, 'Text PDFs require Poppler pdftotext installed in a standard system location.')
  requireDoc(bytes.subarray(0, 5).toString('ascii') === '%PDF-', 'Invalid PDF header.')
  const args = ['-enc', 'UTF-8', '-layout', '-eol', 'unix', '-f', String(page ?? 1), '-l', String(page ?? 201), '-', '-']
  // Supply the validated snapshot through stdin. No PATH lookup, shell, project
  // directory, file arguments, output files or inherited model credentials.
  const body = await new Promise<string>((resolve, reject) => {
    const child = execFile(executable, args, {
      signal, encoding: 'utf8', cwd: path.dirname(executable), shell: false, windowsHide: true,
      env: process.platform === 'win32' ? { SystemRoot: 'C:\\Windows' } : { LANG: 'C' },
      timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024,
    }, (error, out, err) => {
      if (error || /(?:syntax|command line|internal) error:/i.test(err)) {
        reject(new DocumentError('Cannot read this PDF or page. Check the page number, encryption and document size.'))
      } else resolve(out)
    })
    child.stdin?.on('error', () => { /* An early decoder exit is handled by the callback. */ })
    child.stdin?.end(bytes)
  })
  const pages = body.replace(/\f$/, '').split('\f')
  requireDoc(pages.length <= 200, 'PDF exceeds 200 pages. Request a single page.')
  requireDoc(pages.some(s => s.trim()), 'No selectable PDF text found. Supply an OCR text copy.')
  const text = page ? pages[0].trim() : pages.map((s, i) => '[PDF · 第 ' + (i + 1) + ' 页]\n' + s.trim()).join('\n\n')
  return { text, pages, detail: 'PDF · ' + (page ? '第 ' + page + ' 页' : '共 ' + pages.length + ' 页') }
}

function pageText(read: (reader: XmlReader) => void) {
  let text = '', inText = false, removed = 0
  read({
    open(local) {
      if (local === 'del' || local === 'moveFrom') removed++
      if (removed) return
      if (local === 't') inText = true
      if (local === 'br' || local === 'cr') text += '\n'
      if (local === 'tab') text += '\t'
    },
    text(s) { if (inText && !removed) text += s },
    close(local) {
      if (local === 'del' || local === 'moveFrom') removed--
      if (removed) return
      if (local === 't') inText = false
      if (local === 'p') text += '\n'
      if (local === 'tc') text += '\t'
      if (local === 'tr') text += '\n'
    },
  })
  return text.replace(/\n\t/g, '\t').replace(/\t+$/gm, '').trim()
}

function slides(bytes: Buffer, page?: number) {
  const parts = officeParts(bytes, 'ppt/presentation.xml')
  const order: string[] = []
  parts.read('ppt/presentation.xml', 'presentation', {
    open(n, a) {
      if (n !== 'sldId') return
      const id = Object.keys(a).find(k => k.endsWith(':id'))
      requireDoc(id && order.length < 500)
      const target = parts.target(a[id])
      requireDoc(/^ppt\/slides\/[^/]+\.xml$/.test(target))
      order.push(target)
    },
  })
  requireDoc(order.length && (!page || page <= order.length), 'Slide number out of range.')
  const pages = (page ? [order[page - 1]] : order).map(target => pageText(reader => parts.read(target, 'sld', reader)))
  const slides = pages.map((text, i) => {
    return text && !page ? '[PPTX · 第 ' + (i + 1) + ' 张]\n' + text : text
  })
  requireDoc(slides.some(Boolean), 'The selected presentation has no slide text.')
  return { pages, text: slides.filter(Boolean).join('\n\n'), detail: 'PPTX · ' + (page ? '第 ' + page + ' 张' : '共 ' + order.length + ' 张') }
}

export async function documentText(ref: string, bytes: Buffer, page?: number, sheet?: string, signal?: AbortSignal) {
  requireDoc(page === undefined || /\.(pdf|pptx)$/i.test(ref), 'page is for PDF pages or PPTX slides only.')
  requireDoc(sheet === undefined || /\.xlsx$/i.test(ref), 'sheet is for Excel files only.')
  if (/\.pdf$/i.test(ref)) return pdfText(bytes, page, signal)
  if (/\.pptx$/i.test(ref)) return slides(bytes, page)
  if (/\.xlsx$/i.test(ref)) {
    const data = excelSheet(bytes, sheet)
    const text = data.rows.map(row => row.map(cell => cell.replace(/[\r\n\t]/g, ' ')).join('\t')).join('\n')
    return { text, detail: data.detail, available: data.names.slice(0, 12) }
  }
  const main = 'word/document.xml'
  const parts = officeParts(bytes, main)
  const text = pageText(reader => parts.read(main, 'document', reader))
  requireDoc(text, 'No readable Word body text found.')
  return { text, detail: 'DOCX · 正文' }
}
