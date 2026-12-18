import type { ChatItem, ToolItem } from '@ode/client'
import type { AgentRow } from './agents'
import { maskOutput, maskText } from './mask'
import { splitTasks, teamOutput } from './split-retries'
import { waveLabel } from './split-waves'

export type WorkFile = { path: string; format: 'docx' | 'xlsx' | 'pdf' | 'pptx' | 'png'; bytes: number; digest: string }
export type WorkSource = { detail?: string; label: string; ref: string; changed?: boolean; digest?: string }
export type WorkTable = { sheet?: string; detail?: string; path: string; rows: number; changed?: boolean; resultRows?: number; truncated?: boolean; columns: string[]; values: (string | number | null)[][]; summary: string }

// Keep references relative and display-safe. The server independently checks
// workspace containment, symlinks and read permissions before opening a file.
export function workPath(value: unknown) {
  if (typeof value !== 'string' || !value || value !== value.trim() || value.length > 500 ||
    /[:?#\p{Cc}\p{Cf}]/u.test(value) || maskText(value) !== value) return ''
  const parts = value.split(/[\\/]/)
  if (parts.some(part => !part || part === '..' || part === '.' || part === '~')) return ''
  return parts.join('/')
}

export function workUrl(ref: string) {
  if (!/^https:\/\//i.test(ref) || maskText(ref) !== ref) return
  try {
    const url = new URL(ref)
    if (url.username || url.password || url.port || url.hash || !url.hostname.includes('.') || /[\s\p{Cc}\p{Cf}\\]/u.test(ref)) return
    if ([...url.searchParams.keys()].some(key => /token|secret|pass(?:word|wd)?|auth|credential|signature|session|cookie|key|^sig$|^code$/i.test(key))) return
    const decoded = decodeURIComponent(url.href)
    if (!/[\p{Cc}\p{Cf}]/u.test(decoded) && maskText(decoded) === decoded) return url
  } catch { /* malformed reference */ }
}

// The page ID and navigation links are only for the worker. Keep the
// retrieved excerpt as plain text, even if it contains markup or URLs.
export function workBrowserText(item: ToolItem) {
  if (item.status !== 'done' || !['BrowserOpen', 'BrowserFollow', 'BrowserInspect'].includes(item.name)) return
  if (item.permission?.draft || item.permission?.sensitive || item.permission?.decision?.startsWith('deny') || item.isError) return ''
  const data = teamOutput(item.output)
  const url = item.name === 'BrowserInspect' ? undefined : data?.url
  if (!Array.isArray(data?.lines) || (item.name !== 'BrowserInspect' && (typeof url !== 'string' || !workUrl(url)))) return ''
  const lines = data.lines.slice(0, 200).filter((line: unknown) => typeof line === 'string')
  const body = maskOutput(maskText(lines.join('\n').slice(0, 12200)))
  return [waveLabel(data.title), url, body, data.truncated ? '…' : ''].filter(Boolean).join('\n')
}

export function workFile(f: unknown): f is WorkFile {
  const file = f as WorkFile | undefined
  return !!file && (file.format === 'docx' || file.format === 'xlsx' || file.format === 'pdf' || file.format === 'pptx' || file.format === 'png') && Number.isSafeInteger(file.bytes) && file.bytes > 0 &&
    typeof file.digest === 'string' && /^[\da-f]{64}$/i.test(file.digest) && workPath(file.path).endsWith('.' + file.format)
}

export function workTable(t: unknown): t is WorkTable {
  const table = t as WorkTable | undefined
  if (!table || typeof table.path !== 'string' || (!workPath(table.path) && !workUrl(table.path)) || !Number.isSafeInteger(table.rows) || table.rows < 0 ||
    !Array.isArray(table.columns) || !table.columns.length || !table.columns.every(c => typeof c === 'string')) return false
  return Array.isArray(table.values) && table.values.every(row => Array.isArray(row) && row.length === table.columns.length &&
    row.every(v => v === null || typeof v === 'string' || Number.isFinite(v)))
}

function workSource(s: unknown): s is WorkSource {
  const source = s as WorkSource | undefined
  return !!source && typeof source.ref === 'string' && !!(workPath(source.ref) || workUrl(source.ref))
}

function rows<T>(value: unknown, check: (entry: unknown) => entry is T) {
  return Array.isArray(value) ? value.filter(check) : []
}

export function workReceipt(item: ToolItem) {
  if (item.name !== 'WorkTeam' || !item.output || item.status === 'running' || item.status === 'awaiting' || item.status === 'denied') return
  const data = teamOutput(item.output)
  if (!data || !Array.isArray(data.tasks)) return
  const done = item.status === 'done' && !item.isError && data.status === 'done' && !data.error
  // A PDF step can fail after earlier exports were written. Never promote a
  // stale interrupted worker snapshot or a mismatched receipt to an artifact.
  const partial = data.status === 'blocked' && data.workId === item.id && data.tasks.length > 0 &&
    data.tasks.every((task: { id?: string; status?: string; workKind?: string; superseded?: boolean }, index: number) =>
      task?.status === 'done' || (task?.status === 'failed' && task.superseded === true && task.workKind === 'table' && !!task.id &&
        data.tasks.slice(index + 1).some((retry: { status?: string; workKind?: string; recoveredFrom?: string }) =>
          retry?.status === 'done' && retry.workKind === 'table' && retry.recoveredFrom === task.id)))
  return {
    mode: data.workId === item.id && (data.mode === 'quick' || data.mode === 'council') ? data.mode : undefined,
    done, title: waveLabel(data.title), summary: waveLabel(data.summary), error: waveLabel(data.error).replace(/^\[BLOCKED\]\s*/i, ''),
    canTeach: done && data.workId === item.id && !data.privateWork && !data.lessonsOff,
    hasSamples: Array.isArray(data.samples) && data.samples.length > 0,
    insights: data.workId === item.id && Array.isArray(data.insights) ? data.insights as unknown[] : [],
    lessons: data.lessons, planningRetries: data.planningRetries,
    files: done || partial ? rows(data.files, workFile) : [], sources: rows(data.sources, workSource), tables: rows(data.tables, workTable),
  }
}

// A streamed assistant token can rerender the transcript while all receipts
// stay identical. Cache the call IDs per immutable WorkTeam snapshot.
type WorkChildren = { ids: Set<string>; replaced: Map<string, string> }
const cachedIds = new WeakMap<ToolItem, WorkChildren>()
function workChildren(it: ToolItem) {
  const saved = cachedIds.get(it)
  if (saved) return saved
  const tasks = splitTasks(it)
  const replaced = new Map<string, string>()
  for (const t of tasks) {
    if (t.superseded && t.status === 'failed' && t.error && tasks.some(c => c.recoveredFrom === t.id && c.status === 'done'))
      replaced.set(t.id, t.error)
  }
  const children = { ids: new Set(tasks.map(t => t.id)), replaced }
  cachedIds.set(it, children)
  return children
}

// Work children receive the coordinator's entire evidence bundle in their
// first user message. That internal request is not the user-facing brief.
export function isWorkChild(items: ChatItem[], toolCallId?: string) {
  return !!toolCallId && items.some(it => it.kind === 'tool' && it.name === 'WorkTeam' && workChildren(it).ids.has(toolCallId))
}

export function calculationLabel(summary: string, zh: boolean, source?: string, compact?: boolean) {
  const clean = typeof summary === 'string' && source && summary.startsWith(source + ' · ') ? summary.slice(source.length + 3) : summary
  const parts = waveLabel(clean).split(' · ')
  if (parts[0] === 'XLSX' && parts.length >= 3) parts.splice(0, 2)
  const operations: Record<string, string> = { sum: compact ? '合计' : '求和', mean: '均值', count: '计数', min: '最小值', max: '最大值' }
  const ops: Record<string, string> = { eq: '=', ne: '≠', lt: '<', gt: '>', lte: '≤', gte: '≥', contains: zh ? '包含' : 'contains' }
  const titles = parts.map((part, i) => {
    if (i === 0 && zh) return part.replace(/^(sum|mean|count|min|max)\((.+)\)$/u, (_, op, column) => column + operations[op])
    return part.replace(/ (eq|ne|lt|gt|lte|gte|contains) /u, (_, op) => ' ' + ops[op] + ' ')
  })
  const filter = parts.findIndex(part => / (eq|ne|lt|gt|lte|gte|contains) /u.test(part))
  return { detail: (compact && parts[0] !== titles[0] ? titles.slice(1) : titles).join(' · '),
    hint: filter > 0 ? titles[filter] : titles[0], raw: parts[0], title: titles[0] }
}

// The same failure can arrive on the child, the work receipt and the
// final error event. Collapse only an exact duplicate inside this turn.
export function repeatedWorkError(items: ChatItem[], event: Extract<ChatItem, { kind: 'error' | 'notice' }>) {
  for (let i = items.indexOf(event) - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'user' || item.kind === 'auto-continue' || item.kind === 'assistant') return false
    if (item.kind === 'tool' && item.name === 'WorkTeam') {
      if (event.kind === 'notice') return event.text === 'Stopped by you.' && !!teamOutput(item.output)?.checkpoint
      return item.status === 'error' && !!workReceipt(item)?.error && teamOutput(item.output)?.error === event.text
    }
  }
  return false
}

// Keep the complete task/approval card if its child cannot be opened, is
// requesting permission or needs attention. Group only a matching call from
// the same turn, never a future or unrelated Task with a reused identifier.
export function workMemberIds(items: ChatItem[], agents?: AgentRow[]) {
  const members = new Set<string>()
  if (!agents?.length || !items.some(it => it.kind === 'tool' && it.name === 'WorkTeam')) return members
  let tasks: WorkChildren | undefined
  let failure: unknown
  let interrupted: Set<string> | undefined
  for (const it of items) {
    if (it.kind === 'user' && !it.steered || it.kind === 'auto-continue') tasks = undefined
    if (it.kind !== 'tool') continue
    if (it.name === 'WorkTeam') {
      const result = it.status === 'error' || it.isError ? teamOutput(it.output) : undefined
      failure = result?.error
      interrupted = result?.checkpoint ? new Set(splitTasks(it).filter(t => t.status === 'interrupted').map(t => t.id)) : undefined
      tasks = it.status === 'denied' || it.status === 'awaiting' ? undefined : workChildren(it)
    } else if (it.name === 'Task' && tasks?.ids.has(it.id) && !it.agent?.items.some(call => call.status === 'awaiting')) {
      // A recovered column mismatch remains accessible on the replaced row.
      // Do not collapse any other error, pending approval or later follow-up.
      const duplicate = it.status === 'error' && !!it.output && (it.output === failure || it.output === tasks.replaced.get(it.id))
      const normal = !it.isError && (it.status === 'running' || it.status === 'done')
      if (interrupted?.has(it.id) && it.status !== 'awaiting' && agents.some(agent => agent.toolCallId === it.id && !agent.followUps && agent.state === 'interrupted')) {
        members.add(it.id)
        continue
      }
      if ((normal || duplicate) && agents.some(agent => agent.toolCallId === it.id && !agent.followUps &&
        (agent.state === 'done' || agent.state === 'running' || duplicate && agent.state === 'failed'))) members.add(it.id)
    }
  }
  return members
}

export function workVerb(item: ToolItem, zh: boolean) {
  const phase = item.status === 'awaiting' ? 0 : item.status === 'running' ? 1 : item.status === 'denied' ? 2 :
    item.status === 'error' || item.isError ? 3 : item.output == null ? 4 : 5
  if (item.name === 'BrowserOpen' || item.name === 'BrowserFollow') return (zh ?
    [item.name === 'BrowserOpen' ? '请求访问网页' : '请求访问下一页', '正在打开网页', '已拒绝访问', '网页访问未完成', '浏览网页', '已读取网页'] :
    [item.name === 'BrowserOpen' ? 'Open this page' : 'Follow link', 'Opening page', 'Page access denied', 'Page unavailable', 'Browse page', 'Read page'])[phase]
  if (item.name === 'OfficeGraphic') return (zh ?
    ['请求导出图表', '正在绘制图表', '已拒绝导出', '图表未生成', '绘制图表', '已导出图表'] :
    ['Export chart', 'Rendering chart', 'Export denied', 'Chart incomplete', 'Render chart', 'Exported chart'])[phase]
  if (item.name === 'OfficeSlides') return (zh ?
    ['请求导出幻灯片', '正在制作幻灯片', '已拒绝导出', '幻灯片未生成', '制作幻灯片', '已导出幻灯片'] :
    ['Export presentation', 'Creating presentation', 'Export denied', 'Presentation incomplete', 'Create presentation', 'Exported presentation'])[phase]
  if (item.name === 'BrowserInspect') return (zh ?
    ['请求浏览器检查', '正在检查网页', '已拒绝检查', '检查未完成', '浏览器检查', '已检查网页'] :
    ['Inspect local page', 'Inspecting page', 'Inspection denied', 'Inspection incomplete', 'Browser inspection', 'Inspected page'])[phase]
  if (item.name === 'OfficePDF' && workPath(item.input?.file_path).endsWith('.xlsx')) return (zh ?
    ['请求将工作簿转为 PDF', '正在转换工作簿', '已拒绝转换', '工作簿转换未完成', '工作簿转 PDF', '已将工作簿转为 PDF'] :
    ['Convert workbook to PDF', 'Converting workbook', 'Conversion denied', 'Conversion incomplete', 'Workbook to PDF', 'Converted workbook to PDF'])[phase]
  if (item.name === 'OfficePDF' && item.input?.name) return (zh ?
    ['请求导出 PDF', '正在导出 PDF', '已拒绝导出', '导出未完成', '导出 PDF', '已导出 PDF'] :
    ['Export a PDF', 'Exporting PDF', 'Export denied', 'Export incomplete', 'PDF export', 'Exported PDF'])[phase]
  if (item.name === 'OfficePDF') return (zh ?
    ['请求转换 PDF', '正在转换 PDF', '已拒绝转换', '转换未完成', '转换 PDF', '已转换 PDF'] :
    ['Convert to PDF', 'Converting to PDF', 'Conversion denied', 'Conversion incomplete', 'PDF conversion', 'Converted to PDF'])[phase]
  if (item.name === 'PageFind') return (zh ?
    ['请求页内查找', '正在页内查找', '已拒绝查找', '查找未完成', '页内查找', '已在页内查找'] :
    ['Search this page', 'Finding text', 'Search denied', 'Search incomplete', 'Find on page', 'Searched page'])[phase]
  if (item.name === 'PageRead') return (zh ?
    ['请求重读缓存', '正在重读网页', '已拒绝重读', '重读未完成', '重读网页', '已重读网页'] :
    ['Read cached page', 'Reading cached page', 'Read denied', 'Read incomplete', 'Cached page', 'Read cached page'])[phase]
  if (item.name === 'WorkTeam') return (zh ?
    ['请求综合协作', '综合协作中', '已拒绝协作', '协作未完成', '综合任务', '综合任务已完成'] :
    ['Start general task', 'Working together', 'Task denied', 'Task incomplete', 'General task', 'Task completed'])[phase]
  if (item.name === 'OfficeExport') return (zh ?
    ['请求导出', '正在导出', '已拒绝导出', '导出未完成', '导出文件', '已导出'] :
    ['Export files', 'Exporting', 'Export denied', 'Export incomplete', 'Office export', 'Exported'])[phase]
  if (item.name === 'AnalyzeTable') return (zh ?
    ['请求核算数据', '正在核算', '已拒绝核算', '核算未完成', '数据核算', '已核算'] :
    ['Analyze table', 'Analyzing table', 'Analysis denied', 'Analysis incomplete', 'Table analysis', 'Analyzed table'])[phase]
}

export function workApproval(item: ToolItem, zh: boolean) {
  if (item.name === 'BrowserOpen' || item.name === 'BrowserFollow') {
    const preview = item.preview || (item.name === 'BrowserOpen' && item.input?.url)
    const [url, ...steps] = typeof preview === 'string' ? preview.split('\n') : []
    const target = url && workUrl(url) ? [maskText(url), ...steps.map(maskText)].join('\n') : ''
    return [target || (zh ? '网址不可用，请拒绝本次访问。' : 'URL unavailable. Deny this request.'),
      zh ? '只读取此页，在隔离的浏览器中查看副本。打开其他页面需要再次确认。'
        : 'Read only this page in an isolated browser. Opening another page requires separate approval.'].join('\n\n')
  }
  if (item.name === 'OfficeGraphic') {
    const preview = item.preview?.split('\n').map(line => waveLabel(line)).join('\n')
    const stem = workPath(item.input?.name)
    return [preview || (stem ? stem + '.png' : ''), zh ? '使用本机 Inkscape 绘制图表，在当前文件夹新建 PNG，保留同名文件。'
      : 'Render with local Inkscape. Create a PNG in the current folder and keep existing files.'].join('\n\n')
  }
  if (item.name === 'OfficeSlides') {
    const preview = item.preview?.split('\n').map(line => waveLabel(line)).join('\n')
    const stem = workPath(item.input?.name)
    return [preview || (stem ? stem + '.pptx' : ''), zh ? '使用本机 LibreOffice 验证幻灯片，保留同名文件。'
      : 'Validate with local LibreOffice. Existing files are kept.'].join('\n\n')
  }
  if (item.name === 'BrowserInspect' || item.name === 'OfficePDF') {
    const direct = item.name === 'OfficePDF' && workPath(item.input?.name)
    const preview = item.preview?.split('\n').map(line => waveLabel(line)).join('\n') || (direct ? direct + '.pdf' : workPath(item.input?.file_path))
    return [preview, item.name === 'BrowserInspect'
      ? zh ? '仅检查本地副本，不提交表单。' : 'Only inspect the local copy. Forms will not be submitted.'
      : direct ? zh ? '仅保留 PDF，已有文件不会被覆盖。' : 'Keep only the PDF. Existing files are kept.'
      : zh ? '新建 PDF，保留原文件。' : 'Create a PDF and keep the original.'].join('\n\n')
  }
  if (item.name === 'WebSearch' && item.preview?.startsWith('DuckDuckGo · html.duckduckgo.com\n')) {
    return [zh ? '将以下搜索词发送到 DuckDuckGo' : 'Send this search to DuckDuckGo', item.preview, zh ? '打开搜索结果前会再次询问。' : 'Opening a result requires separate approval.'].join('\n\n')
  }
  if (item.name === 'WorkTeam') {
    const labels: string[] = Array.isArray(item.input?.tasks) ? item.input.tasks.map((task: { description?: unknown }) => waveLabel(task?.description)).filter(Boolean) : []
    return [zh ? '分配给子智能体的任务' : 'Assignments for the team', ...labels.map((s, i) => (i + 1) + '. ' + s)].join('\n')
  }
  if (item.name === 'OfficeExport') {
    const preview = item.preview?.split('\n').map(line => waveLabel(line)).join('\n')
    const fmt = item.input?.format
    const formats = fmt === 'both' ? ['docx', 'xlsx'] : fmt === 'docx' || fmt === 'xlsx' ? [fmt] : []
    const files = formats.map(ext => workPath(item.input?.name) + '.' + ext)
    return [preview || files.join('\n'), zh ? '新建到当前文件夹，保留已有文件。' : 'Create in the current folder. Existing files are kept.'].join('\n\n')
  }
}
