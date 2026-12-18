import type { ChatItem, ToolItem } from '@ode/client'
import type { WireEvent } from '@ode/server'
import type { FoldSource } from './fold-sources'
import { maskCommand, maskOutput, maskText } from './mask'
import { getLocale, t } from '../i18n'
import { workBrowserText, workFile, workPath, workTable } from './work-team'
import { splitTasks, teamOutput } from './split-retries'
import { waveLabel } from './split-waves'

export type CanvasPage = 'activity' | 'files' | 'images' | 'live'
export type CanvasTurn = { id: string; label: string; calls: ToolItem[] }

/** A steer is part of the same turn. Child tools stay inside their parent, never
 * interpreted as the parent session's own files or pending permissions. */
export function canvasTurns(items: ChatItem[]): CanvasTurn[] {
  const turns: CanvasTurn[] = []
  for (const item of items) {
    if ((item.kind === 'user' && !item.steered && !item.blocked) || (item.kind === 'auto-continue' && !item.skipped)) {
      turns.push({ id: item.id, label: item.kind === 'user' ? item.text : '', calls: [] })
    } else if (item.kind === 'tool') {
      if (!turns.length) turns.push({ id: 'history', label: '', calls: [] })
      turns[turns.length - 1]!.calls.push(item)
    }
  }
  return turns
}

export function canvasStatus(call: ToolItem) {
  if (call.status === 'denied' || call.status === 'awaiting') return call.status
  if (call.isError || call.status === 'error' || call.agent?.status === 'failed' || call.agent?.status === 'interrupted') return 'error'
  if (call.status === 'running' || call.agent?.status === 'running') return 'running'
  return call.output !== undefined || call.isError === false ? 'done' : 'unknown'
}

export function imageCall(call: ToolItem) {
  return canvasStatus(call) === 'done' && !!call.images?.length
}

export function canvasTarget(call: ToolItem, files: FoldSource[]): { page: CanvasPage; file?: FoldSource } | undefined {
  if (canvasStatus(call) !== 'done') return
  if (imageCall(call)) return { page: 'images' }
  if (call.name !== 'Edit' && call.name !== 'Write') return
  const file = files.find(f => f.action === 'edit' && f.toolId === call.id && !f.agentId)
  return file ? { page: 'files', file } : undefined
}

export const isShell = (name: string) => name === 'Bash' || name === 'BashOutput' || name === 'ExternalAgent'
export function displayCommand(call: ToolItem) {
  const command = call.input?.command
  return call.name === 'Bash' && typeof command === 'string' ? maskOutput(maskCommand(command)) : ''
}

/** No speculative reconstruction of arguments or success. Exclude input to
 * external connectors and never surface a denied call's draft or tool output. */
export function displayResult(call: ToolItem) {
  if (call.status === 'denied' || call.status === 'awaiting' || call.permission?.sensitive || call.permission?.draft || call.permission?.decision?.startsWith('deny')) return ''
  const browser = workBrowserText(call)
  if (browser !== undefined) return browser
  if ((call.name === 'OfficeExport' || call.name === 'OfficePDF' || call.name === 'OfficeSlides' || call.name === 'OfficeGraphic') && call.status === 'done') {
    const files = teamOutput(call.output)?.files
    return Array.isArray(files) ? files.filter(workFile).map(file => file.path).join('\n') : ''
  }
  if (call.name === 'AnalyzeTable' && call.status === 'done') {
    const table = teamOutput(call.output)
    return workTable(table) ? waveLabel(table.summary) : ''
  }
  if (call.name === 'WorkTeam' || call.name === 'Split') {
    // A team receipt also carries the retained prompts and checkout paths.
    // The activity inspector only needs the compact round log.
    return splitTasks(call).map((task, index) => {
      const label = waveLabel(task.description)
      const status = t(({ queued: 'Queued', running: 'Running', done: 'Done', failed: 'Failed', interrupted: 'Stopped' })[task.status])
      return [String(index + 1).padStart(2, '0'), label, status].join(' · ')
    }).join('\n')
  }
  const text = call.status === 'running' ? call.live?.text : call.output
  if (!text) return ''
  return maskOutput(isShell(call.name) ? maskCommand(text) : text)
}
export function displayTarget(call: ToolItem, files: FoldSource[]) {
  const path = files.find(file => file.toolId === call.id && !file.agentId)?.path
  if (path) return path
  if (call.name === 'OfficeExport') return waveLabel(call.input?.name)
  if (call.name === 'OfficeGraphic' && workPath(call.input?.name)) return workPath(call.input?.name) + '.png'
  if (call.name === 'OfficeSlides' && workPath(call.input?.name)) return workPath(call.input?.name) + '.pptx'
  if (call.name === 'OfficePDF' && workPath(call.input?.name)) return workPath(call.input?.name) + '.pdf'
  if (['AnalyzeTable', 'OfficePDF', 'BrowserInspect'].includes(call.name)) return workPath(call.input?.path ?? call.input?.file_path).split('/').pop() ?? ''
  if (call.name === 'WorkTeam') {
    const n = Math.max(Array.isArray(call.input?.tasks) ? call.input.tasks.length : 0, splitTasks(call).length)
    return getLocale() === 'zh-CN' ? '综合任务 · ' + n + ' 项任务' : 'General task · ' + n + (n === 1 ? ' task' : ' tasks')
  }
  if (call.name === 'Split' && Array.isArray(call.input?.tasks)) {
    if (call.input.adaptive === true) {
      const n = Math.max(call.input.tasks.length, splitTasks(call).length)
      return getLocale() === 'zh-CN' ? '自主开发 · ' + n + ' 项任务' : 'Autonomous development · ' + n + ' tasks'
    }
    return t('Parallel coding · {n} tasks', { n: call.input.tasks.length })
  }
  if (call.name === 'Bash') return displayCommand(call).split('\n', 1)[0] ?? ''
  if (call.name === 'WebSearch') return waveLabel(call.input?.query)
  if (call.name === 'BrowserFollow') {
    const url = call.preview?.split('\n', 1)[0] ?? teamOutput(call.output)?.url
    if (typeof url === 'string') try { return maskText(new URL(url).hostname) } catch { return '' }
    return ''
  }
  if (['WebFetch', 'PageFind', 'PageRead', 'BrowserOpen'].includes(call.name) && typeof call.input?.url === 'string') {
    try {
      const url = new URL(call.input.url)
      if (url.protocol === 'https:' || url.protocol === 'http:') return maskText(url.hostname)
    } catch { /* no target in the summary */ }
  }
  if (['Write', 'Edit', 'Read', 'CodeOutline', 'Diagnostics'].includes(call.name) && typeof call.input?.file_path === 'string')
    return maskText(call.input.file_path.split(/[\\/]/).pop() ?? '')
  return ''
}

export type StageSignal = { sid: string; turn: number; done?: number; delivery?: { seq: number; id: string } }
/** Scoped to one guarded session subscription. Ignore initial history and
 * reconnect replays for transient effects, even though the reducer needs them. */
export function watchCanvas(sid: string, emit: (s: StageSignal) => void) {
  let seen = -1
  let turn: StageSignal | undefined
  return (e: WireEvent) => {
    if (e.type === 'hello') {
      seen = Math.max(seen, e.seq)
      if (!e.busy) turn = undefined
      return
    }
    if (e.seq <= seen) return
    seen = e.seq
    if (e.type === 'turn.start') {
      turn = { sid, turn: e.seq }
      emit(turn)
    } else if (e.type === 'tool.result' && !e.agent && !e.isError && turn &&
      (e.name === 'Write' || e.name === 'Edit' || e.images?.length)) {
      turn = { ...turn, delivery: { seq: e.seq, id: e.toolCallId } }
      emit(turn)
    } else if (e.type === 'done' && turn) {
      if (e.reason === 'stop') emit({ ...turn, done: e.seq })
      turn = undefined
    }
  }
}
