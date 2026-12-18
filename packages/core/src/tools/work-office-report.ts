import type { OfficePayload } from './work-office'
import { chartable, chartParts } from './work-office-chart'
import { type OfficeAttachment, lines, officePackage, officeRel, units, xml } from './work-office-xml'

const zhReport = (p: OfficePayload) => /\p{Script=Han}/u.test(p.title + p.summary)
const ink = '1B3040', muted = '546B76', teal = '11665D', tint = 'E7F3F1', stripe = 'F3F7F8'
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const fonts = '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei"/>'
function run(text: string, size: number, color: string, bold = false) {
  const spans = lines(text).map(s => `<w:t xml:space="preserve">${xml(s)}</w:t>`).join('<w:br/>')
  return `<w:r><w:rPr>${fonts}${bold ? '<w:b/>' : ''}<w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr>${spans}</w:r>`
}
function para(text: string, style: 'title' | 'heading' | 'body' | 'lead' | 'note' | 'label', keepNext?: boolean) {
  const [size, color, bold, before, after, level] = {
    title: [43, ink, true, 60, 200, 0],
    heading: [27, teal, true, 225, 88, 1],
    label: [18, teal, true, 80, 50, -1],
    body: [21, ink, false, 0, 90, -1],
    lead: [23, ink, false, 0, 150, -1],
    note: [18, muted, false, 0, 105, -1],
  }[style] as [number, string, boolean, number, number, number]
  const keep = (keepNext ?? bold) ? '<w:keepNext/>' : ''
  const outline = level >= 0 ? `<w:outlineLvl w:val="${level}"/>` : ''
  return `<w:p><w:pPr>${keep}<w:widowControl/><w:spacing w:before="${before}" w:after="${after}" w:line="305" w:lineRule="auto"/>${outline}</w:pPr>${run(text, size, color, bold)}</w:p>`
}

type Table = OfficePayload['tables'][number]
function numericColumns(t: Table) {
  return t.columns.map((_, i) => t.values.some(row => typeof row[i] === 'number') &&
    t.values.every(row => row[i] === null || typeof row[i] === 'number'))
}
function columnWidths(t: Table) {
  return t.columns.map((heading, i) => {
    let width = Math.max(13, units(heading) + 4)
    for (const row of t.values) width = Math.max(width, units(String(row[i] ?? '')) + 3)
    return Math.min(width, 46)
  })
}

/** Split wide tables into legible panels, keeping the row key in each. */
function wordTable(t: Table) {
  const panels: number[][] = [[0]]
  for (let i = 1; i < t.columns.length; i++) {
    if (panels.at(-1)!.length === 5) panels.push([0])
    panels.at(-1)!.push(i)
  }
  const preferred = columnWidths(t)
  const numbers = numericColumns(t)
  return panels.map((cols, n) => {
    const total = cols.reduce((sum, i) => sum + Math.min(preferred[i]!, 26), 0)
    const widths = cols.map(i => Math.floor(9600 * Math.min(preferred[i]!, 26) / total))
    const grid = widths.map(w => `<w:gridCol w:w="${w}"/>`).join('')
    const panel = [t.columns, ...t.values]
    const compact = t.values.length <= 5 && panel.every(r => cols.every(c => {
      const s = String(r[c] ?? '')
      return units(s) <= 36 && !/[\r\n]/.test(s)
    }))
    const rows = panel.map((r, i) => {
      // Keep a short comparison together while allowing long rows to flow.
      const keep = !i || (compact && i < panel.length - 1) ? '<w:keepNext/>' : ''
      const cells = cols.map((c, j) => {
        const v = r[c]
        const bg = i === 0 ? teal : i % 2 ? stripe : 'FFFFFF'
        const value = v === null ? '—' : String(v)
        const align = numbers[c] || typeof v === 'number' ? '<w:jc w:val="right"/>' : ''
        const content = run(value, 18, i ? ink : 'FFFFFF', !i)
        return `<w:tc><w:tcPr><w:tcW w:w="${widths[j]}" w:type="dxa"/><w:shd w:val="clear" w:fill="${bg}"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr>${keep}<w:spacing w:before="56" w:after="56" w:line="270" w:lineRule="auto"/>${align}</w:pPr>${content}</w:p></w:tc>`
      }).join('')
      return `<w:tr><w:trPr>${compact ? '<w:cantSplit/>' : ''}${i ? '' : '<w:tblHeader/>'}</w:trPr>${cells}</w:tr>`
    }).join('')
    const label = panels.length > 1 ? para(`${n + 1} / ${panels.length}`, 'label') : ''
    const margins = ['left', 'right'].map(side => `<w:${side} w:w="100" w:type="dxa"/>`).join('')
    return label + `<w:tbl><w:tblPr><w:tblW w:w="9600" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar>${margins}</w:tblCellMar></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows}</w:tbl>`
  }).join('')
}

export function reportDocx(p: OfficePayload) {
  const zh = zhReport(p)
  const body = [para(zh ? '工作简报' : 'BRIEFING', 'label'), para(p.title, 'title'), para(p.summary, 'lead')]
  for (const s of p.sections) body.push(para(s.heading, 'heading'), ...s.body.split(/\r?\n\r?\n/).map(t => para(t, 'body')))
  for (const [index, t] of p.tables.entries()) {
    body.push(para((zh ? '数据表 ' : 'Table ') + (index + 1) + '   ·   ' + t.path, 'heading'))
    if (t.summary) body.push(para(t.summary, 'note', true))
    body.push(wordTable(t))
  }
  if (p.sources.length) {
    body.push(para(zh ? '来源与核对' : 'Sources and checks', 'heading'))
    for (const [index, s] of p.sources.entries()) {
      const details = [s.ref === s.label ? '' : s.ref, s.digest ? 'SHA-256   ' + s.digest : ''].filter(Boolean)
      body.push(para(`${index + 1}.  ${s.label}`, 'label', !!details.length))
      if (details.length) body.push(para(details.join('\n'), 'note'))
    }
  }
  const footer = `<w:ftr xmlns:w="${word}"><w:p><w:pPr><w:jc w:val="right"/></w:pPr>${run('Open Ode     /     ', 17, muted)}<w:fldSimple w:instr="PAGE"/>${run('    /    ', 17, muted)}<w:fldSimple w:instr="NUMPAGES"/></w:p></w:ftr>`
  const settings = '<w:sectPr><w:footerReference w:type="default" r:id="rId1"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1050" w:right="1153" w:bottom="1100" w:left="1153" w:header="550" w:footer="550" w:gutter="0"/></w:sectPr>'
  const document = `<w:document xmlns:w="${word}" xmlns:r="${officeRel}"><w:body>${body.join('')}${settings}</w:body></w:document>`
  return officePackage('word', document, [['footer', 'footer1.xml', footer]])
}

const excel = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const excelFont = (size: number, color: string, bold = false) => `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="FF${color}"/><name val="Calibri"/></font>`
const excelFill = (color: string) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`
function styles() {
  const fonts = [excelFont(11, ink), excelFont(18, ink, true), excelFont(11, teal, true), excelFont(11, 'FFFFFF', true), excelFont(10, muted)]
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>', ...[teal, tint, stripe].map(excelFill)]
  const cellFormats = [[0, 0], [1, 0], [2, 3], [3, 2], [4, 0], [0, 4], [3, 2, 1]].map(([font, fill, right]) =>
    `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"${right ? ' horizontal="right"' : ''} wrapText="1"/></xf>`)
  return `<styleSheet xmlns="${excel}"><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${cellFormats.length}">${cellFormats.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
}
function column(index: number) {
  let label = ''
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + (n - 1) % 26) + label
  return label
}

type SheetRow = { values: (string | number | null)[]; style: number }
function sheet(rows: SheetRow[], widths: number[], data?: Table, chart = false) {
  const numbers = data && numericColumns(data)
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')
  const body = rows.map(({ values, style }, i) => {
    let h = style === 1 ? 44 : style === 3 ? 30 : 25
    const cells = values.map((v, j) => {
      const ref = `r="${column(j)}${i + 1}" s="${!i && numbers?.[j] ? 6 : style}"`
      if (v === null) return `<c ${ref}/>`
      if (typeof v === 'number') return `<c ${ref} t="n"><v>${v}</v></c>`
      if (v.length > 32767) throw new Error('Text is too long for an Excel cell.')
      const count = lines(v).reduce((sum, l) => sum + Math.max(1, Math.ceil(units(l) / ((widths[j]! - 2) * (style === 1 ? 0.55 : 0.9)))), 0)
      h = Math.max(h, count * (style === 1 ? 27 : 17) + 10)
      // Inline strings stay literal even if they start with =, +, -, @ or a tab.
      const safe = xml(v).replace(/_x[0-9a-f]{4}_/gi, m => '_x005F_' + m.slice(1))
      return `<c ${ref} t="inlineStr"><is><t xml:space="preserve">${safe}</t></is></c>`
    }).join('')
    return `<row r="${i + 1}" ht="${Math.min(400, h)}" customHeight="1">${cells}</row>`
  }).join('')
  const freeze = widths.length > 5 ? 'xSplit="1" topLeftCell="B2" activePane="bottomRight"' : 'topLeftCell="A2" activePane="bottomLeft"'
  const pane = data ? `<pane ySplit="1" ${freeze} state="frozen"/>` : ''
  const filter = data && rows.length > 1 ? `<autoFilter ref="A1:${column(widths.length - 1)}${rows.length}"/>` : ''
  const width = widths.reduce((total, w) => total + w, 0)
  const paper = data && width > 95 ? 'landscape' : 'portrait'
  const setup = `<pageSetup paperSize="9" orientation="${paper}" fitToWidth="${Math.ceil(width / 145)}" fitToHeight="${chart ? 1 : 0}"/>`
  const footer = '<headerFooter><oddFooter>&amp;L&amp;A&amp;R&amp;P / &amp;N</oddFooter></headerFooter>'
  const drawing = chart ? '<drawing xmlns:r="' + officeRel + '" r:id="rId1"/>' : ''
  return `<worksheet xmlns="${excel}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0" workbookViewId="0">${pane}</sheetView></sheetViews><cols>${cols}</cols><sheetData>${body}</sheetData>${filter}<pageMargins left="0.4" right="0.4" top="0.6" bottom="0.6" header="0.2" footer="0.2"/>${setup}${footer}${drawing}</worksheet>`
}

export function reportXlsx(p: OfficePayload) {
  const zh = zhReport(p)
  const reports: SheetRow[] = []
  const note = (value: string, style: number) => {
    // Keep long narratives inside Excel's maximum row height on opening.
    let part = ''
    for (const line of lines(value)) {
      if (part) { reports.push({ values: [part], style }); part = '' }
      for (const char of line) {
        part += char
        if (part.length >= 650) { reports.push({ values: [part], style }); part = '' }
      }
    }
    if (part) reports.push({ values: [part], style })
  }
  note(p.title, 1)
  note(p.summary, 0)
  for (const section of p.sections) { note(section.heading, 2); note(section.body, 0) }
  const names = [zh ? '简报' : 'Summary']
  for (const [i, t] of p.tables.entries()) {
    const name = (zh ? '数据表 ' : 'Data ') + (i + 1)
    names.push(name)
    note(name + '   ·   ' + t.path, 2)
    note(t.summary, 0)
  }
  if (p.sources.length) note(zh ? '来源与核对' : 'Sources and checks', 3)
  for (const [i, s] of p.sources.entries()) {
    note(`${i + 1}.  ${s.label}`, 5)
    if (s.ref !== s.label) note(s.ref, 0)
    if (s.digest) note('SHA-256   ' + s.digest, 4)
  }
  const attachments: OfficeAttachment[] = []
  const worksheets = [sheet(reports, [94]), ...p.tables.map((t, index) => {
    const chart = p.chart && chartable(t)
    if (chart) attachments.push(...chartParts(t, index + 1, zh))
    return sheet([
      { values: t.columns, style: 3 },
      ...t.values.map((values, i) => ({ values, style: i % 2 ? 0 : 5 })),
    ], chart ? [48, 46] : columnWidths(t), t, chart)
  })]
  if (p.chart && !attachments.length) throw new Error('No data for Excel charts.')
  const tabs = names.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
  // Print titles only contain generated sheet names. No user text enters a formula.
  const repeats = names.slice(1).map((name, i) =>
    `<definedName name="_xlnm.Print_Titles" localSheetId="${i + 1}">'${name}'!$1:$1,'${name}'!$A:$A</definedName>`).join('')
  const titles = repeats ? `<definedNames>${repeats}</definedNames>` : ''
  const workbook = `<workbook xmlns="${excel}" xmlns:r="${officeRel}"><bookViews><workbookView/></bookViews><sheets>${tabs}</sheets>${titles}</workbook>`
  const parts: [string, string, string][] = worksheets.map((body, i) => ['worksheet', `worksheets/sheet${i + 1}.xml`, body])
  parts.push(['styles', 'styles.xml', styles()])
  return officePackage('xl', workbook, parts, attachments)
}
