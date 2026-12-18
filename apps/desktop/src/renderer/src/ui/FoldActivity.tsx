import { parseDiff, type ToolItem } from '@ode/client'
import { ArrowUpRight, Check, ChevronDown, CircleAlert, CircleDashed, CircleSlash, Clock3, LoaderCircle, ShieldQuestion } from 'lucide-react'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { InspectFold, restricted } from '../lib/fold-inspector'
import { splitTasks } from '../lib/split-retries'
import { getLocale } from '../i18n'
import { splitAutoDiagnostics } from '../lib/code-tools'
import { canvasStatus, displayCommand, displayResult, displayTarget, isShell } from '../lib/fold-canvas'
import type { FoldSource } from '../lib/fold-sources'
import { maskText } from '../lib/mask'
import { PENDING_CARD } from '../lib/pending-strip'
import { Diff } from './Diff'
import { jumpToToolCard, toolIcon } from './Tool'

export const titles: Record<string, [string, string]> = {
  Read: ['读取文件', 'Read file'], Write: ['写入文件', 'Write file'], Edit: ['修改文件', 'Edit file'],
  Grep: ['查找内容', 'Find text'], Glob: ['匹配文件', 'Match files'], LS: ['浏览目录', 'List folder'],
  Bash: ['终端', 'Terminal'], BashOutput: ['后台输出', 'Job output'], ExternalAgent: ['外部智能体', 'External agent'],
  WorkTeam: ['综合任务', 'General task'], BrowserInspect: ['浏览器检查', 'Browser inspection'], OfficePDF: ['转换 PDF', 'PDF conversion'],
  BrowserOpen: ['浏览网页', 'Open page'], BrowserFollow: ['访问同站链接', 'Follow link'], OfficeSlides: ['导出幻灯片', 'Export presentation'],
  OfficeGraphic: ['绘制 PNG 图表', 'Render PNG chart'], AnalyzeTable: ['数据核算', 'Table analysis'], OfficeExport: ['导出文件', 'Office export'],
  Task: ['委派任务', 'Delegate'], WebSearch: ['搜索网页', 'Web search'], WebFetch: ['读取网页', 'Fetch page'],
  AskUserQuestion: ['向你提问', 'Question'], TodoWrite: ['更新计划', 'Update plan'], generate_image: ['生成图像', 'Generate image'],
}
function elapsed(ms: number, zh: boolean) {
  if (ms < 1000) return Math.round(ms) + (zh ? ' 毫秒' : ' ms')
  return (ms / 1000).toFixed(1) + (zh ? ' 秒' : ' s')
}

export function StepStatus({ call }: { call: ToolItem }) {
  const zh = getLocale() === 'zh-CN'
  const status = canvasStatus(call)
  const label = {
    running: zh ? '执行中' : 'Running', denied: zh ? '已拒绝' : 'Denied',
    awaiting: call.question ? (zh ? '等待回答' : 'Question') : (zh ? '等待授权' : 'Approval'),
    done: zh ? '完成' : 'Complete', error: zh ? '未成功' : 'Failed', unknown: zh ? '缺少结果' : 'No result',
  }[status]
  const Icon = { running: LoaderCircle, awaiting: ShieldQuestion, done: Check, denied: CircleSlash, unknown: CircleDashed, error: CircleAlert }[status]
  return <span className="fc-status" title={label}>
    <Icon size={14} aria-hidden />{status === 'done' && call.durationMs != null ? <><span className="sr-only">{label}</span>{elapsed(call.durationMs, zh)}</> : label}
  </span>
}

export function Output({ call }: { call: ToolItem }) {
  const zh = getLocale() === 'zh-CN'
  const shell = isShell(call.name)
  const running = call.status === 'running'
  const raw = useMemo(() => displayResult(call), [call])
  const diff = useMemo(() => {
    if (call.name !== 'Edit' && call.name !== 'Write') return
    const content = splitAutoDiagnostics(raw).body
    if (content && /^\s{0,3}\d+ [+-] /m.test(content)) return parseDiff(content.replace(/^Edited /, '')).lines
  }, [raw, call.name])
  const pre = useRef<HTMLPreElement>(null)
  const stick = useRef(true)
  useEffect(() => {
    if (shell && stick.current && pre.current) pre.current.scrollTop = pre.current.scrollHeight
  }, [raw, shell])
  if (call.status === 'awaiting') return <button type="button" className="fc-link" onClick={() => {
    const view = document.querySelector('.main .transcript')
    const card = view?.querySelector<HTMLElement>(PENDING_CARD[call.question ? 'question' : 'approval'])
    if (card) card.scrollIntoView({ block: 'center' })
    else jumpToToolCard(call.id)
  }}>
    {zh ? '在对话中查看请求' : 'View request in chat'} <ArrowUpRight size={14} /></button>
  if (restricted(call)) return null
  if (diff?.length) return <Diff lines={diff} mode="unified" max={500} />
  const command = displayCommand(call)
  const limit = 16000
  const clipped = raw.length > limit || (running && call.live?.clipped)
  const text = shell ? raw.slice(-limit) : raw.slice(0, limit)
  const hint = !text && running ? (zh ? '等待输出…' : 'Waiting for output…') : ''
  if (!command && !text && !hint) return null
  return <div className={shell ? 'fc-terminal' : 'fc-output'}>
    {command && <code dir="ltr">$ {command.slice(0, 4096)}{command.length > 4096 && '…'}</code>}
    {clipped && <small>{zh ? (shell ? '显示最近输出' : '仅显示开头部分') : (shell ? 'Latest output only' : 'First part only')}</small>}
    <pre ref={pre} onScroll={e => {
      const el = e.currentTarget
      stick.current = el.scrollHeight - el.clientHeight - el.scrollTop < 14
    }} tabIndex={0}>{text || hint}</pre>
  </div>
}

type ActivityProps = {
  calls: ToolItem[]
  files: FoldSource[]
  follow: boolean
  onFile(path: string): void
  onImages(tool: string): void
  onAgent(id: string): void
}

export function FoldActivity({ calls, files, follow, onFile, onImages, onAgent }: ActivityProps) {
  const zh = getLocale() === 'zh-CN'
  const inspect = useContext(InspectFold)
  const [limit, setLimit] = useState(60)
  const [selection, setSelection] = useState<{ id: string; last?: ToolItem['id'] }>()
  const current = calls.find(t => t.status === 'awaiting') ?? calls.findLast(t => t.status === 'running') ?? calls.at(-1)
  const selected = selection && (!follow || selection.last === current?.id) ? selection.id : current?.id
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!list.current || !follow || !current) return
    const node = list.current.querySelector<HTMLElement>('.fc-step[data-open="true"]')
    if (node) list.current.scrollTop = Math.max(0, node.offsetTop - 86)
  }, [current?.id, follow])
  const visible = calls.slice(-limit)
  if (current?.status === 'awaiting' && !visible.includes(current)) visible.unshift(current)
  return <div className="fc-log" ref={list}>
    {calls.length > visible.length && <button type="button" className="fc-link" onClick={() => setLimit(n => n + 60)}>
      {zh ? '显示更早的调用' : 'Show earlier calls'}</button>}
    {visible.map((call, i) => {
      const status = canvasStatus(call)
      const open = selected === call.id
      const target = displayTarget(call, files)
      const members = open && inspect && !restricted(call) ? splitTasks(call) : []
      const member = members.find(t => t.status === 'running') ?? members.at(-1)
      const source = files.find(f => !f.agentId && f.toolId === call.id)
      const title = titles[call.name]?.[zh ? 0 : 1] ?? maskText(call.name)
      return <section className="fc-step" key={call.id + ':' + i} data-open={open} data-status={status}>
        <button type="button" className="fc-step-button" aria-expanded={open}
          onClick={() => setSelection({ id: open ? '' : call.id, last: current?.id })}>
          <span className="fc-stamp">{toolIcon(call.name, 16)}</span>
          <span className="fc-name"><b>{title}</b>{target && !(open && isShell(call.name)) && <bdi>{target}</bdi>}</span>
          <StepStatus call={call} />
          <ChevronDown className="fc-chevron" size={13} aria-hidden />
        </button>
        {open && <div className="fc-details">
          <Output call={call} />
          <div className="fc-links">
            {inspect && member && <button type="button" className="fc-link" onClick={() => inspect({ team: call.id, task: member.id })}>
              {zh ? '查看成员' : 'Inspect members'} <ArrowUpRight size={13} /></button>}
            {source && <button type="button" className="fc-link" onClick={() => onFile(source.path)}>
              {zh ? '查看文件' : 'View file'} <ArrowUpRight size={13} /></button>}
            {status === 'done' && !!call.images?.length && <button type="button" className="fc-link" onClick={() => onImages(call.id)}>
              {zh ? '查看画面' : 'View images'} <ArrowUpRight size={13} /></button>}
            {call.agent && <button type="button" className="fc-link" onClick={() => onAgent(call.agent!.id)}>
              {zh ? '查看子任务' : 'Open subtask'} <ArrowUpRight size={13} /></button>}
            <details><summary>{zh ? '调用信息' : 'Call info'}</summary>
              <code>{maskText(call.name)} · {maskText(call.id)}</code>
              {call.durationMs != null && <span><Clock3 size={11} /> {elapsed(call.durationMs, zh)}</span>}
            </details>
          </div>
        </div>}
      </section>
    })}
    {!calls.length && <div className="fc-empty">{zh ? '本轮还没有工具调用。' : 'No tools used this turn.'}</div>}
  </div>
}
