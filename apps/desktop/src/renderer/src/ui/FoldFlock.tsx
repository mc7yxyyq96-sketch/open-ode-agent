import type { AgentClient, ChatItem } from '@ode/client'
import { ArrowUpRight, Check, ChevronDown, ChevronUp, CornerDownRight, Pause, Play, Square, X } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useLocale } from '../i18n/react'
import type { AgentRow } from '../lib/agents'
import { foldFlocks, type Flight, type Flock } from '../lib/fold-flock'
import { readersOf, type FoldSource } from '../lib/fold-sources'
import { maskText } from '../lib/mask'
import type { PickerProvider } from '../lib/model-picker'
import { modelText } from '../lib/role-models'
import { FoldWorker, type FoldWorkerPose } from './FoldWorker'
import './fold-flock.css'

const hues = ['blue', 'green', 'orange', 'lilac'] as const
type Context = {
  sid?: string
  client?: AgentClient
  providers?: PickerProvider[]
  mainPaused?: boolean
  readers?: string[]
  rows: AgentRow[]
  busy: boolean
  sources: FoldSource[]
  onOpen(id: string): void
}

function pose(member: Flight, review = false): FoldWorkerPose {
  switch (member.state) {
    case 'waiting': case 'done': case 'paused': return member.state
    case 'running': case 'requested':
      if (member.tool === 'Read') return 'reading'
      if (member.tool === 'Grep' || member.tool === 'Glob') return 'searching'
      return review ? 'checking' : member.call.agent?.items.length ? 'writing' : 'thinking'
    default: return 'failed'
  }
}

function activity(m: Flight, zh: boolean, review = false) {
  if (m.state === 'requested') return zh ? '暂停中' : 'Pausing'
  if (m.state === 'skipped') return zh ? '已跳过' : 'Skipped'
  if (m.state === 'interrupted') return zh ? '已中断' : 'Interrupted'
  const label = {
    waiting: ['等待分派', 'Waiting'], done: [review ? '已复核' : '已回报', review ? 'Reviewed' : 'Reported'],
    paused: ['已暂停', 'Paused'], failed: ['未完成', 'Failed'], thinking: ['分析中', 'Analyzing'],
    reading: ['阅读材料', 'Reading'], searching: ['检索中', 'Searching'], writing: ['整理证据', 'Working'],
    checking: ['核对证据', 'Checking'],
  }[pose(m, review)]
  return label[zh ? 0 : 1]
}

function ReportPaths({ members }: { members: Flight[] }) {
  return <svg className="flock-paths" viewBox="0 0 600 44" preserveAspectRatio="none" aria-hidden="true">
    {members.map((m, i) => {
      const start = (i + .5) * 600 / members.length
      const path = 'M' + start + ' 1 C' + start + ' 31,300 12,300 43'
      return <g key={m.call.id} data-tone={hues[i]}>
        <path d={path} data-state={m.state} vectorEffect="non-scaling-stroke" />
        {m.state === 'done' && <path className="flock-arrival" pathLength={1} d={path} />}
      </g>
    })}
  </svg>
}

type Command = Parameters<AgentClient['controlAgent']>[2]

function Details({ member: m, ctx, zh, onClose }: { member: Flight; ctx: Context; zh: boolean; onClose(): void }) {
  const [mode, setMode] = useState<'note' | 'stop'>()
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [feedback, setFeedback] = useState<'sent' | 'error' | 'stopping'>()
  const agent = m.call.agent
  const { client, sid } = ctx
  const row = ctx.rows.find((r) => r.id === agent?.id)
  const stats = agent?.toolCalls ?? row?.toolCalls ?? agent?.items.length
  const model = modelText(ctx.providers ?? [], agent?.model || row?.model)
  const paused = m.state === 'paused' || m.state === 'requested'
  const live = !!(ctx.busy && sid && client && agent?.control && agent.status === 'running' && m.call.status === 'running')
  const files = agent ? ctx.sources.filter((f) => readersOf(f).includes(agent.id)) : []
  const report = m.state === 'done' ? agent?.summary : m.state !== 'waiting' && !live ? m.call.output : undefined
  const disabled = sending || feedback === 'stopping'
  async function send(cmd: Command) {
    if (!live || !agent || !client || !sid || disabled) return
    setSending(true)
    setFeedback(undefined)
    try {
      const res = await client.controlAgent(sid, agent.id, cmd)
      if (cmd.action === 'redirect') {
        setDraft('')
        setFeedback('sent')
      } else if (res.control === 'stopping') setFeedback('stopping')
      setMode(undefined)
    } catch {
      setFeedback('error')
    } finally { setSending(false) }
  }
  const close = zh ? '关闭详情' : 'Close details'
  return <div className="flock-detail">
    <div className="flock-detail-head">
      <strong>{maskText(String(m.call.input.description))}</strong>
      {model && <bdi>{maskText(model)}</bdi>}
      {stats != null && <span>{zh ? '工具调用 ' + stats + ' 次' : 'Tool calls ' + stats}</span>}
      <button type="button" onClick={onClose} aria-label={close}><X size={14} /></button>
    </div>
    {files.length > 0 && <div className="flock-files">{zh ? '已读　' : 'Read　'}{files.map((f) => f.path).join(' · ')}</div>}
    {report && <div className="flock-report">{maskText(report)}</div>}
    <div className="flock-controls">
      {live && <>
        <button type="button" className="flock-pause" disabled={disabled} onClick={() => void send({ action: paused ? 'resume' : 'pause' })}>
          {paused ? <Play size={13} /> : <Pause size={13} />}
          {m.state === 'requested' ? (zh ? '撤回暂停' : 'Undo pause') : paused ? (zh ? '继续' : 'Resume') : (zh ? '暂停' : 'Pause')}
        </button>
        <button type="button" className="flock-redirect" disabled={disabled} aria-expanded={mode === 'note'} onClick={() => setMode(mode === 'note' ? undefined : 'note')}>
          <CornerDownRight size={14} />{zh ? '补充指令' : 'Add instruction'}
        </button>
        <button type="button" disabled={disabled} aria-expanded={mode === 'stop'} onClick={() => setMode(mode === 'stop' ? undefined : 'stop')}>
          <Square size={12} />{zh ? '停止' : 'Stop'}
        </button>
      </>}
      {agent && <button type="button" className="flock-inspect" onClick={() => ctx.onOpen(agent.id)}>{zh ? '查看记录' : 'Transcript'}<ArrowUpRight size={14} /></button>}
    </div>
    {live && mode === 'note' && <div className="flock-instruction">
      <textarea rows={2} maxLength={8000} value={draft} disabled={disabled} onChange={(e) => setDraft(e.target.value)}
        aria-label={zh ? '补充指令' : 'Instruction'} placeholder={zh ? '只发给这个折页…' : 'Only for this member…'} />
      <button type="button" className="flock-apply" disabled={disabled || !draft.trim()} onClick={() => void send({ action: 'redirect', text: draft.trim() })}>{zh ? '发送' : 'Send'}</button>
    </div>}
    {live && mode === 'stop' && <div className="flock-confirm">
      <span>{zh ? '停止这个折页会让报告不完整，其他折页仍会继续。' : 'This report will be missing. Other members will continue.'}</span>
      <button type="button" disabled={disabled} onClick={() => void send({ action: 'stop' })}>{zh ? '确认停止' : 'Confirm stop'}</button>
      <button type="button" disabled={disabled} onClick={() => setMode(undefined)}>{zh ? '取消' : 'Cancel'}</button>
    </div>}
    {live && <div role="status">
      {feedback === 'error' ? (zh ? '操作未生效，请检查运行记录后重试。' : 'Could not apply this change. Check the transcript and retry.')
        : feedback === 'sent' ? (paused ? (zh ? '指令已排队，继续后生效。' : 'Queued until resumed.') : (zh ? '指令已排队。' : 'Instruction queued.'))
          : feedback === 'stopping' ? (zh ? '正在停止…' : 'Stopping…')
            : m.state === 'requested' ? (zh ? '当前步骤结束后暂停。' : 'Pausing after this step.') : null}
    </div>}
  </div>
}

function Stage({ group, ctx, compact }: { group: Flock; ctx: Context; compact?: boolean }) {
  const zh = useLocale().locale === 'zh-CN'
  const [expanded, expand] = useState<boolean>()
  const [selected, select] = useState<string>()
  const { readers, reviewer, latest, reports, incomplete } = group
  const open = compact || (expanded ?? latest)
  const picked = [...readers, reviewer].find((m) => m.call.id === selected)
  const pick = (m: Flight) => {
    if (compact) {
      if (m.call.agent) ctx.onOpen(m.call.agent.id)
      return
    }
    select(selected === m.call.id ? undefined : m.call.id)
  }
  const count = reports + ' / ' + readers.length
  const received = zh ? '已收到 ' + count + ' 份报告' : count + ' reports received'
  const lit = (m: Flight) => !!m.call.agent && ctx.readers?.includes(m.call.agent.id)
  const title = incomplete ? (zh ? '报告不完整' : 'Incomplete reports')
    : reviewer.state === 'done' && latest && ctx.busy && ctx.mainPaused ? (zh ? '主折页已暂停' : 'Synthesis paused')
      : reviewer.state === 'done' ? (latest && ctx.busy ? (zh ? '主折页正在汇总' : 'Synthesizing') : (zh ? '交叉复核完成' : 'Review complete'))
      : reviewer.state === 'waiting' ? (zh ? readers.length + ' 个折页并行分工' : readers.length + ' parallel tasks') : (zh ? '交叉复核中' : 'Cross-checking')
  return <section className="flock-stage" aria-label={zh ? '智能分工' : 'Auto split'} data-incomplete={incomplete}>
    {compact ? <div className="flock-title" role="status"><strong>{title}</strong></div> : <button type="button" className="flock-title" aria-expanded={open} onClick={() => expand(!open)}>
      <strong>{title}</strong><span>{open ? (zh ? '收起' : 'Collapse') : received}</span>{open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
    </button>}
    {open && <>
      <div className="flock-members">
        {readers.map((m, i) => {
          const label = maskText(String(m.call.input.description))
          const n = m.call.agent ? ctx.sources.filter((f) => readersOf(f).includes(m.call.agent!.id)).length : 0
          return <div key={m.call.id} className="flock-worker" data-highlight={lit(m)} data-tone={hues[i]} data-state={m.state}>
            <button type="button" className="flock-person" onClick={() => pick(m)} disabled={compact && !m.call.agent} aria-expanded={compact ? undefined : m === picked} title={label}>
              <span className="flock-art"><FoldWorker index={i} pose={pose(m)} tone={hues[i]!} /></span>
              <strong>{label}</strong>
              <span className="flock-status">{m.state === 'done' && <Check size={13} />}{activity(m, zh)}
                {n > 0 && <span className="flock-evidence">{zh ? '· 已读 ' + n + ' 份' : '· ' + n + (n === 1 ? ' file' : ' files')}</span>}
              </span>
            </button>
          </div>
        })}
      </div>
      <ReportPaths members={readers} />
      <button type="button" className="flock-checkpoint" data-highlight={lit(reviewer)} data-tone="lilac" data-state={reviewer.state} onClick={() => pick(reviewer)} disabled={compact && !reviewer.call.agent} aria-expanded={compact ? undefined : reviewer === picked}>
        <span className="flock-art"><FoldWorker index={3} pose={pose(reviewer, true)} tone="lilac" /></span>
        <strong>{zh ? '交叉复核' : 'Review'}</strong>
        <span className="flock-status">{reviewer.state === 'waiting' ? received : activity(reviewer, zh, true)}</span>
      </button>
      {picked && <Details key={picked.call.id} ctx={ctx} member={picked} zh={zh} onClose={() => select(undefined)} />}
    </>}
    {!compact && incomplete && <div role="status" className="flock-warning">{zh ? '有成员未完成任务，请检查记录后再使用结论。' : 'A report is missing. Check the records before using the conclusion.'}</div>}
  </section>
}

export function FlockPocket({ group, busy, onOpen }: { group: Flock; busy: boolean; onOpen(id: string): void }) {
  return <div className="flock-pocket">
    <Stage group={group} ctx={{ busy, rows: [], sources: [], onOpen }} compact />
  </div>
}

export function useFoldFlock({ fold, items, structKey, ...ctx }: Context & { fold: boolean; items: ChatItem[]; structKey: string }) {
  const groups = useMemo(() => fold ? foldFlocks(items, ctx.busy) : [], [fold, structKey, ctx.busy, ctx.sid])
  const [hover, highlight] = useState<string>()
  const source = hover && ctx.sources.find((f) => f.path === hover)
  const active = source ? { ...ctx, readers: readersOf(source) } : ctx
  const substitutions = new Map<string, ReactNode>()
  for (const group of groups) {
    const first = group.readers[0]!.call.id
    substitutions.set(first, <Stage key={ctx.sid + '/' + first} group={group} ctx={active} />)
    for (const m of [...group.readers.slice(1), group.reviewer]) substitutions.set(m.call.id, null)
  }
  return { substitutions, highlight, current: groups.findLast((g) => g.latest) }
}
