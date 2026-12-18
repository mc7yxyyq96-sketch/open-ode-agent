import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown, MessageCircle, ScanLine, Search } from 'lucide-react'
import type { AgentClient, ChatItem, ToolItem } from '@ode/client'
import type { SplitTaskState } from '@ode/core'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { parallelLimit } from '../lib/work-long'
import { useLocale } from '../i18n/react'
import type { AgentRow } from '../lib/agents'
import { canvasStatus, displayTarget } from '../lib/fold-canvas'
import { InspectFold, inspectMember, previewCalculation, restricted, storedSteps, type FoldSelection } from '../lib/fold-inspector'
import { recallEntries, recallMatches } from '../lib/fold-recall'
import { maskOutput, maskText } from '../lib/mask'
import { waveLabel, waveSources } from '../lib/split-waves'
import { Output, StepStatus, titles } from './FoldActivity'
import { PreviewTask } from './VisualReceipt'
import { FoldSprite } from './FoldSprite'
import { toolIcon } from './Tool'
import { Comparison } from './WorkInsight'
import { CouncilEntry } from './WorkCouncil'
import { TableResult } from './WorkTeam'
import './fold-inspector.css'

const tones = ['blue', 'green', 'orange', 'lilac'] as const
const index = (i: number) => String(i + 1).padStart(2, '0')
type Focus = NonNullable<ReturnType<typeof inspectMember>>
type Props = {
  sid: string; client: AgentClient; member: FoldSelection; rows: AgentRow[]; items: ChatItem[]
  onAgent(id: string): void; onBack(): void
}

function useSteps(client: AgentClient, sid: string, { agent, child, task }: Focus) {
  const [stored, setStored] = useState<{ calls?: ToolItem[] }>()
  const live = agent?.items
  const read = !!child && !live?.length && !agent?.startedAt && !['running', 'queued'].includes(task.status)
  useEffect(() => {
    if (!read || !child) return
    let disposed = false
    client.agentTranscript(sid, child).then(data => {
      if (!disposed) setStored({ calls: storedSteps(data, child, task.id) })
    }).catch(() => { if (!disposed) setStored({}) })
    return () => { disposed = true }
  }, [read, client, sid, child, task.id])
  return { calls: read ? stored?.calls ?? [] : live ?? [], loading: read && !stored, unavailable: read && stored && !stored.calls }
}

function Sample({ call }: { call: ToolItem }) {
  const zh = useLocale().locale === 'zh-CN'
  const table = useMemo(() => previewCalculation(call), [call])
  const browser = call.name === 'BrowserInspect' || call.name === 'BrowserOpen' || call.name === 'BrowserFollow'
  const canShow = browser || ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'LS', 'Bash', 'BashOutput', 'WebFetch', 'PageRead', 'PageFind'].includes(call.name)
  if (restricted(call)) return <p className="fi-empty">{call.status === 'awaiting'
    ? zh ? '请在对话中确认请求。' : 'Respond to the request in chat.'
    : zh ? '此步骤不显示预览。' : 'Preview hidden for this step.'}</p>
  return <div className="fc-details fi-preview" data-testid="fi-preview">
    {table && <TableResult table={table} expanded inCanvas />}
    {browser && table ? <details className="fi-source" data-testid="fi-source">
      <summary>{zh ? '页面原文' : 'Page text'}<ChevronDown size={13} aria-hidden /></summary>
      <Output call={call} />
    </details> : canShow && (!browser || canvasStatus(call) === 'done') ? <Output call={call} />
      : !table && <p className="fi-empty">{call.status === 'running' ? zh ? '等待结果…' : 'Waiting for results…'
        : zh ? '没有可预览的内容。' : 'No preview available.'}</p>}
  </div>
}

const focusSearch = (input: HTMLInputElement | null) => { input?.focus() }

function Steps({ calls }: { calls: ToolItem[] }) {
  const zh = useLocale().locale === 'zh-CN'
  const [pin, setPin] = useState<string>()
  const [limit, setLimit] = useState(40)
  const [query, search] = useState<string>()
  const searching = query !== undefined
  const entries = useMemo(() => searching ? recallEntries(calls) : [], [searching, calls])
  const filtering = !!query?.trim()
  const hits = useMemo(() => recallMatches(entries, query ?? ''), [entries, query])
  const findLabel = zh ? '查找依据' : 'Find evidence'
  const latest = calls.find(c => c.status === 'awaiting') ?? calls.findLast(c => c.status === 'running') ?? calls.at(-1)
  const selected = pin ?? latest?.id
  const visible = filtering ? hits.slice(-limit).map(hit => hit.call) : calls.slice(-limit)
  if (!filtering && selected && !visible.some(c => c.id === selected)) {
    const prior = calls.find(c => c.id === selected)
    if (prior) visible.unshift(prior)
  }
  const node = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (searching || pin !== undefined || !node.current) return
    const scroller = node.current.closest('.fi-body')
    const step = node.current.querySelector('[aria-expanded=true]')
    if (step && scroller && step.getBoundingClientRect().bottom > scroller.getBoundingClientRect().bottom - 75)
      step.scrollIntoView?.({ block: 'center', inline: 'nearest' })
  }, [pin, latest?.id, searching])
  return <div ref={node} className="fi-steps">
    <div className="fi-note">{zh ? '操作记录' : 'Activity'} · {calls.length}
      <button type="button" className="fc-link" aria-expanded={searching} data-testid="fi-find"
        onClick={() => search(searching ? undefined : '')}><Search size={14}/>{findLabel}</button>
      {pin !== undefined && !searching && <button type="button" className="fc-link" data-testid="fi-follow" onClick={() => setPin(undefined)}>
        <ScanLine size={14} />{zh ? '跟随最新' : 'Follow latest'}</button>}
    </div>
    {searching && <div className="fi-find">
      <input ref={focusSearch} aria-label={findLabel} value={query} maxLength={96}
        placeholder={zh ? '输入关键词或本页步骤号，如 #1' : 'Keyword or step here, e.g. #1'}
        onChange={e => search(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            search(undefined)
            node.current?.querySelector<HTMLButtonElement>('[data-testid="fi-find"]')?.focus()
          }
        }} />
      <span role="status">{filtering ? zh ? `找到 ${hits.length} 条依据` : `${hits.length} matching steps`
        : zh ? '仅查找这个成员已显示的读取结果和表格' : 'Search visible readings and tables for this member'}</span>
    </div>}
    {(filtering ? hits.length : calls.length) > visible.length && <button type="button" className="fc-link" onClick={() => setLimit(n => n + 40)}>
      {zh ? '展开更早的调用' : 'Show earlier calls'}</button>}
    {visible.map((call, i) => {
      const hit = filtering ? hits[hits.length - visible.length + i] : undefined
      const active = selected === call.id
      const target = restricted(call) || call.name === 'Bash' ? '' : displayTarget(call, [])
      const label = Object.hasOwn(titles, call.name) ? titles[call.name]![zh ? 0 : 1] : maskText(call.name)
      return <section className="fc-step" key={call.id + '-' + i} data-open={active} data-status={canvasStatus(call)}>
        <button type="button" className="fc-step-button" data-testid="fi-step" data-tool={call.name} aria-expanded={active}
          onClick={() => setPin(active ? '' : call.id)}>
          <span className="fc-stamp">{toolIcon(call.name, 15)}</span>
          <span className="fc-name"><b>{label}</b>{target && <bdi>{target}</bdi>}</span>
          <StepStatus call={call} /><ChevronDown size={13} className="fc-chevron" aria-hidden />
        </button>
        {hit && <p className="fi-snippet">#{hit.number} · <bdi>{hit.snippet}</bdi></p>}
        {active && <Sample call={call} />}
      </section>
    })}
  </div>
}

function Details({ focus, sid, client, pick }: { focus: Focus; sid: string; client: AgentClient; pick(task: SplitTaskState): void }) {
  const zh = useLocale().locale === 'zh-CN'
  const { task, tasks, guarded } = focus
  const { calls, loading, unavailable } = useSteps(client, sid, focus)
  const pending = calls.some(c => c.status === 'awaiting')
  const slots = task.long && parallelLimit(task)
  const running = task.status === 'running'
  const source = waveSources(task)
  const before = tasks.filter(t => source.includes(t.id))
  const after = tasks.filter(t => waveSources(t).includes(task.id))
  const report = guarded || typeof task.report !== 'string' ? '' : maskOutput(task.report)
  const note = waveLabel(task.reviewNote).replace(/^\[RECHECK\]\s*/i, '')
  const status = task.superseded ? zh ? '已替换' : 'Superseded' : task.reused ? zh ? '已沿用' : 'Reused'
    : pending ? zh ? '等待授权' : 'Needs approval'
    : { queued: zh ? '等待分配' : 'Queued', running: zh ? '执行中' : 'Working', done: zh ? '已完成' : 'Completed',
      failed: zh ? '未成功' : 'Failed', interrupted: zh ? '已中断' : 'Stopped' }[task.status]
  const sentence = loading ? zh ? '正在读取记录…' : 'Loading activity…'
    : unavailable ? zh ? '原始操作记录已不可用。' : 'The original activity is unavailable.'
    : task.reused ? zh ? '已重新核对来源并沿用先前结果。' : 'Sources checked. Previous result reused.'
    : running ? zh ? '正在处理任务，工具调用会出现在这里。' : 'Working. Tool activity will appear here.'
    : task.status === 'queued' ? zh ? '等待成员开始执行。' : 'Waiting for the worker.'
    : zh ? '没有可展示的工具记录。' : 'No tool activity to display.'
  const links = (group: SplitTaskState[], label: string) => group.length > 0 &&
    <div className="fi-route"><span>{label}</span>{group.map(t => <button key={t.id} type="button" onClick={() => pick(t)}>
      <small>{index(tasks.indexOf(t))}</small><bdi>{waveLabel(t.description)}</bdi><ArrowRight size={12} aria-hidden />
    </button>)}</div>
  return <div className="fi-body">
    <header className="fi-head">
      <div>{!!task.wave && <span>{zh ? '第 ' + task.wave + ' 轮' : 'Round ' + task.wave}</span>}
        <span role="status" data-state={task.superseded ? 'superseded' : pending ? 'awaiting' : task.status}>{status}</span>
      </div>
      <h3><bdi>{waveLabel(task.description)}</bdi></h3>
      {slots && <div className="fi-run">
        <span data-testid="fi-concurrency">{zh ? '本轮并行上限 ' + slots + ' 人' : 'Up to ' + slots + ' at once this round'}</span>
        {Number.isSafeInteger(task.transientRetries) && !!task.transientRetries && task.transientRetries > 0 &&
          <span data-testid="fi-transient-retries">{zh ? '连接重试 ' + task.transientRetries + ' 次' : 'Connection retries × ' + task.transientRetries}</span>}
      </div>}
    </header>
    {task.superseded && <p className="fi-caution">{zh ? '此结果已被替换，不计入最终交付。' : 'Replaced. Excluded from the final delivery.'}</p>}
    {task.recoveredFrom && links(tasks.filter(t => t.id === task.recoveredFrom), zh ? '修正列名重算' : 'Column retry of')}
    {links(before, zh ? '接收自' : 'From')}
    {!guarded && task.council && <CouncilEntry task={task} tasks={tasks} index={tasks.indexOf(task)} status={status} inspector />}
    {!guarded && !task.superseded && task.insight && <Comparison value={task.insight} running={running} inCanvas />}
    {calls.length ? <Steps calls={calls} /> : !task.insight && (loading || unavailable || !report || task.reused) && <p className="fi-empty">{sentence}</p>}
    {!guarded && typeof task.diff === 'string' && !!task.diff && <details className="fi-diff">
      <summary>{zh ? '查看代码变更' : 'View code changes'}</summary><pre tabIndex={0}>{maskOutput(task.diff)}</pre>
    </details>}
    {report && <section className="fi-report" data-testid="fi-report">
      <h4>{task.superseded ? zh ? '原结论' : 'Original finding' : zh ? '成员结论' : 'Finding'}</h4>
      <p>{report}</p>
    </section>}
    {!guarded && !calls.some(restricted) && waveLabel(task.error) && <p className="fi-caution">{waveLabel(task.error)}</p>}
    {note && note !== report && !guarded && <section className="fi-report"><h4>{zh ? '复核意见' : 'Review'}</h4><p>{note}</p></section>}
    {links(tasks.filter(t => t.recoveredFrom === task.id), zh ? '重算记录' : 'Column retry')}
    {links(after, zh ? '交给' : 'To')}
  </div>
}

export function FoldInspector({ sid, client, member, items, rows, onAgent, onBack }: Props) {
  const zh = useLocale().locale === 'zh-CN'
  const inspect = useContext(InspectFold)
  const focus = useMemo(() => inspectMember(items, rows, member, sid), [items, rows, member, sid])
  const current = useRef<HTMLButtonElement>(null)
  const pick = (t: SplitTaskState) => inspect?.({ team: member.team, task: t.id })
  useLayoutEffect(() => {
    current.current?.focus({ preventScroll: true })
    current.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [member])
  return <section className="fold-canvas fi-panel" data-testid="fold-inspector" aria-label={zh ? '成员画布' : 'Member canvas'}>
    <div className="fi-bar">
      <button type="button" data-testid="fi-back" className="fc-link" onClick={onBack}>
        <ArrowLeft size={14} />{zh ? '全部操作' : 'All activity'}</button>
      {focus?.child && <button type="button" data-testid="fi-chat" className="fc-link" onClick={() => onAgent(focus.child!)}>
        <MessageCircle size={13} />{zh ? '子对话' : 'Open chat'}<ArrowUpRight size={13} /></button>}
    </div>
    {!focus ? <p className="fc-empty">{zh ? '这份任务记录已不可用。' : 'This task is unavailable.'}</p> : <>
      {!focus.guarded && <PreviewTask team={member.team} task={focus.task} />}
      <nav className="fi-strip" aria-label={zh ? '选择折页成员' : 'Select a member'}>
        {focus.tasks.map((t, i) => {
          const title = index(i) + ' · ' + waveLabel(t.description) + (t.long && t.wave ? zh ? ' · 第 ' + t.wave + ' 轮' : ' · Round ' + t.wave : '')
          return <button type="button" aria-label={title} title={title} data-testid="fi-member" ref={t.id === member.task ? current : undefined}
            key={t.id} data-state={t.superseded ? 'superseded' : t.status} aria-pressed={t.id === member.task} onClick={() => pick(t)}
            onKeyDown={e => {
              const last = focus.tasks.length - 1
              const k = e.key === 'Home' ? 0 : e.key === 'End' ? last :
                e.key === 'ArrowRight' ? i === last ? 0 : i + 1 : e.key === 'ArrowLeft' ? i ? i - 1 : last : undefined
              if (k === undefined) return
              e.preventDefault()
              pick(focus.tasks[k]!)
            }}>
            <FoldSprite size={37} active={t.status === 'running'} color={tones[i % tones.length]} />
            <small>{index(i)}</small>
          </button>
        })}
      </nav>
      <Details key={JSON.stringify([sid, member.team, member.task, focus.child])} focus={focus} client={client} sid={sid} pick={pick} />
    </>}
  </section>
}
