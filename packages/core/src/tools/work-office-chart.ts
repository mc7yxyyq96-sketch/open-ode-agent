import type { OfficePayload } from './work-office'
import { type OfficeAttachment, officeRel, relationships, units, xml } from './work-office-xml'

type Table = OfficePayload['tables'][number]
type Groups = Omit<Table, 'values'> & { values: [string, number][] }

// Only the analyzer emits numeric cells. Raw previews stay text, even when
// they look numeric. Null groups and partial results could mislead a reader.
export function chartable(t: Table): t is Groups {
  if (t.columns.length !== 2 || t.values.length < 2 || t.values.length > 20 ||
      /(?:结果已截断|Truncated) \d+\/\d+$/.test(t.summary)) return false
  const label = (v: unknown) => typeof v === 'string' && !!v.trim() && units(v) <= 42 && !/[\p{Cc}\p{Cf}]/u.test(v)
  return t.columns.every(label) && t.values.every(row =>
    row.length === 2 && label(row[0]) && typeof row[1] === 'number' && Number.isFinite(row[1])) &&
    new Set(t.values.map(row => row[0])).size === t.values.length
}

const draw = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const xdr = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
const chart = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
const shape = (color: string) => '<a:solidFill><a:srgbClr val="' + color + '"/></a:solidFill>'
const line = '<a:ln><a:noFill/></a:ln>'
const axis = '<c:spPr>' + line + '</c:spPr>'
const ticks = '<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/>'
function font(size: number, bold = false) {
  return '<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="' + size + '" b="' + (bold ? 1 : 0) + '">' +
    shape(bold ? '143F39' : '445F64') + '</a:defRPr></a:pPr><a:endParaRPr/></a:p></c:txPr>'
}

function chartXml(data: Groups, sheet: string, horizontal: boolean) {
  // Sheet names come only from the host. Never splice table headers, group
  // labels, filenames or other user input into a reference or relationship.
  const ref = (range: string) => "<c:f>'" + sheet + "'!" + range + '</c:f>'
  const n = data.values.length
  const points = (cells: (string | number)[]) => '<c:ptCount val="' + cells.length + '"/>' +
    cells.map((v, i) => '<c:pt idx="' + i + '"><c:v>' + xml(String(v)) + '</c:v></c:pt>').join('')
  const strings = (range: string, cells: string[]) => '<c:strRef>' + ref(range) +
    '<c:strCache>' + points(cells) + '</c:strCache></c:strRef>'
  const name = '<c:tx>' + strings('$B$1', [data.columns[1]]) + '</c:tx>'
  const categories = '<c:cat>' + strings('$A$2:$A$' + (n + 1), data.values.map(row => row[0])) + '</c:cat>'
  const values = '<c:val><c:numRef>' + ref('$B$2:$B$' + (n + 1)) +
    '<c:numCache><c:formatCode>General</c:formatCode>' + points(data.values.map(row => row[1])) + '</c:numCache></c:numRef></c:val>'
  const labels = '<c:dLbls>' + font(1000, true) + '<c:dLblPos val="outEnd"/><c:showLegendKey val="0"/><c:showVal val="1"/>' +
    '<c:showCatName val="0"/><c:showSerName val="0"/></c:dLbls>'
  const series = '<c:ser><c:idx val="0"/><c:order val="0"/>' + name +
    '<c:spPr>' + shape('187467') + line + '</c:spPr><c:invertIfNegative val="0"/>' + categories + values + '</c:ser>'
  const bars = '<c:barChart><c:barDir val="' + (horizontal ? 'bar' : 'col') +
    '"/><c:grouping val="clustered"/><c:varyColors val="0"/>' + series + labels +
    '<c:gapWidth val="' + (n < 5 ? 140 : 72) + '"/><c:axId val="1"/><c:axId val="2"/></c:barChart>'
  const categoriesAxis = '<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="' + (horizontal ? 'maxMin' : 'minMax') +
    '"/></c:scaling><c:delete val="0"/><c:axPos val="' + (horizontal ? 'l' : 'b') + '"/>' + ticks + axis + font(1000) +
    '<c:crossAx val="2"/><c:crosses val="autoZero"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/></c:catAx>'
  // Calc may otherwise auto-crop the scale to a small range of close bids.
  const baseline = data.values.every(([, v]) => v >= 0) ? '<c:min val="0"/>'
    : data.values.every(([, v]) => v <= 0) ? '<c:max val="0"/>' : ''
  const valueAxis = '<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/>' + baseline + '</c:scaling><c:delete val="0"/>' +
    '<c:axPos val="' + (horizontal ? 'b' : 'l') + '"/><c:majorGridlines><c:spPr><a:ln w="6350">' +
    shape('DBE9E6') + '</a:ln></c:spPr></c:majorGridlines>' + ticks + axis + font(900) +
    '<c:crossAx val="1"/><c:crosses val="' + (horizontal ? 'max' : 'autoZero') + '"/><c:crossBetween val="between"/></c:valAx>'
  return '<c:chartSpace xmlns:c="' + chart + '" xmlns:a="' + draw + '"><c:roundedCorners val="0"/><c:chart>' +
    '<c:title>' + name + '<c:overlay val="0"/>' + font(1250, true) + '</c:title><c:plotArea><c:layout/>' +
    bars + categoriesAxis + valueAxis + '</c:plotArea><c:plotVisOnly val="1"/></c:chart>' +
    '<c:spPr>' + shape('F7FAF9') + line + '</c:spPr></c:chartSpace>'
}

function drawing(start: number, height: number) {
  const corner = (tag: string, col: number, row: number) => '<xdr:' + tag + '><xdr:col>' + col +
    '</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>' + row + '</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:' + tag + '>'
  return '<xdr:wsDr xmlns:xdr="' + xdr + '" xmlns:a="' + draw + '" xmlns:r="' + officeRel + '">' +
    '<xdr:twoCellAnchor editAs="oneCell">' + corner('from', 0, start) + corner('to', 2, start + height) +
    '<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/>' +
    '</xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>' +
    '<a:graphic><a:graphicData uri="' + chart + '"><c:chart xmlns:c="' + chart + '" r:id="rId1"/></a:graphicData></a:graphic>' +
    '</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>'
}

export function chartParts(data: Groups, index: number, zh: boolean): OfficeAttachment[] {
  if (!Number.isSafeInteger(index) || index < 1) throw new Error('Invalid data sheet.')
  const sheet = (zh ? '数据表 ' : 'Data ') + index
  const horizontal = data.values.length > 6 || data.values.some(([label]) => units(label) > 12)
  const height = horizontal ? Math.max(16, 5 + Math.ceil(data.values.length * 1.4)) : 17
  const drawingName = 'drawing' + index + '.xml'
  const chartName = 'chart' + index + '.xml'
  return [
    { file: 'worksheets/_rels/sheet' + (index + 1) + '.xml.rels', body: relationships([['drawing', '../drawings/' + drawingName]]) },
    { file: 'drawings/' + drawingName, type: 'drawing', body: drawing(data.values.length + 2, height) },
    { file: 'drawings/_rels/' + drawingName + '.rels', body: relationships([['chart', '../charts/' + chartName]]) },
    { file: 'charts/' + chartName, type: 'drawingml.chart', body: chartXml(data, sheet, horizontal) },
  ]
}
