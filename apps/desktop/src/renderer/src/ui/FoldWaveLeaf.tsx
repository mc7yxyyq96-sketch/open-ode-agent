import { useContext, useState } from 'react'
import { PreviewFold } from '../lib/visual-folds'
import { InspectFold, SelectedFold } from '../lib/fold-inspector'
import { ArrowUpRight, ChevronLeft, ChevronRight, GitFork, Layers3, Pause, TimerReset } from 'lucide-react'
import type { ChatItem } from '@ode/client'
import type { SplitTaskState } from '@ode/core'
import { useLocale } from '../i18n/react'
import type { AgentRow } from '../lib/agents'
import { councilTone, decision, decisions } from '../lib/work-council'
import { activityCounts, roster } from '../lib/work-long'
import { type activeWave, waveLabel, waveLinks } from '../lib/split-waves'
import { useSplitRetries } from './SplitRetryContext'
import { FoldWorker, type FoldWorkerPose } from './FoldWorker'
import { FoldSprite } from './FoldSprite'
import './fold-wave.css'

type Team = NonNullable<ReturnType<typeof activeWave>>
const tones = ['blue', 'green', 'orange', 'lilac'] as const

function activity(task: SplitTaskState, awaiting: boolean, paused: boolean, tool?: string): [FoldWorkerPose, string, string] {
  if (task.status === 'interrupted') return ['paused', '已中断', 'Stopped']
  const verdict = decision(task)
  if (verdict) return [verdict === 'block' ? 'failed' : verdict === 'revise' || verdict === 'object' ? 'waiting' : 'done', ...decisions[verdict]]
  if (task.superseded) return ['done', '已替换', 'Superseded']
  if (task.status === 'failed') return ['failed', '执行失败', 'Failed']
  if (task.status === 'done' && task.reused) return ['done', '已沿用', 'Reused']
  if (task.status === 'done' && task.rechecked) return ['done', '已重查', 'Rechecked']
  if (task.status === 'done') return task.tests === 'failed' ? ['failed', '自测未过', 'Test failed'] : ['done', '已回报', 'Reported']
  if (awaiting) return ['waiting', '等待授权', 'Needs approval']
  if (paused) return ['paused', '暂停中', 'Paused']
  if (task.status === 'queued') return ['waiting', task.long ? '排队中' : '等待分配', 'Queued']
  if (tool === 'BrowserOpen') return ['reading', '浏览网页', 'Opening page']
  if (tool === 'BrowserFollow') return ['reading', '查阅同站链接', 'Following link']
  if (tool === 'BrowserInspect') return ['reading', '检查网页', 'Inspecting page']
  if (task.repair) return ['checking', '正在纠错', 'Correcting']
  if (tool === 'WebSearch') return ['searching', '检索网页', 'Searching online']
  if (tool === 'PageFind') return ['searching', '页内查找', 'Finding text']
  if (tool === 'PageRead') return ['reading', '重读网页', 'Rereading']
  if (tool === 'WebFetch') return ['reading', '查阅网页', 'Reading online']
  if (tool === 'AnalyzeTable') return ['checking', '核算数据', 'Checking data']
  if (tool === 'Read') return ['reading', '读取文件', 'Reading']
  if (tool === 'Grep' || tool === 'Glob') return ['searching', '检索中', 'Searching']
  if (tool === 'Write' || tool === 'Edit') return ['writing', '编写代码', 'Writing']
  if (tool === 'Bash') return ['checking', '运行命令', 'Running command']
  if (task.council === 'propose') return ['thinking', '独立提案', 'Proposing']
  if (task.council === 'challenge') return ['checking', '查找反例', 'Challenging']
  if (task.council === 'resolve') return ['reading', '回查异议', 'Rechecking']
  if (task.council === 'audit') return ['checking', '审核草案', 'Auditing draft']
  if (task.workKind === 'review') return ['checking', '交叉复核', 'Cross-checking']
  return ['thinking', '执行中', 'Working']
}

/** Curves use the real dependency edges. The compact upper row keeps earlier
 * workers available without letting them crowd out the current round. */
function Delivery({ previous, current, planning, active }: {
  previous: SplitTaskState[]; current: SplitTaskState[]; planning: boolean; active: boolean
}) {
  const position = (i: number, count: number) => (i + 0.5) * 300 / count
  return <svg className="fc-flow" viewBox="0 0 300 40" preserveAspectRatio="none" aria-hidden>
    {previous.flatMap((prior, i) => {
      const start = position(i, previous.length)
      return (planning ? [null] : current).map((task, j) => {
        if (task && !waveLinks(task).includes(prior.id)) return null
        const end = planning ? 150 : position(j, current.length)
        return <path key={prior.id + '-' + j} data-lit={active && (!task || task.status === 'running')}
          d={'M' + start + ' 0 C' + start + ' 28 ' + end + ' 12 ' + end + ' 40'} />
      })
    })}
  </svg>
}

export function FoldWaveLeaf({ team, rows, items, paused, onOpen }: {
  team: Team; rows: AgentRow[]; items: ChatItem[]; paused?: boolean; onOpen(id: string): void
}) {
  const inspect = useContext(InspectFold)
  const previews = useContext(PreviewFold)
  const selected = useContext(SelectedFold)
  const hub = useSplitRetries()
  const zh = useLocale().locale === 'zh-CN'
  const { toolId, wave, tasks, current, prior, planning } = team
  const leaf = previews?.viewing && previews.selected
  const picked = leaf && 'taskId' in leaf && leaf.toolCallId === toolId ? leaf.taskId : selected?.team === toolId ? selected.task : undefined
  const lead = current[0]!
  const working = current.some(t => t.status === 'running' || t.status === 'queued')
  const previous = planning ? tasks : prior
  const stats = team.extended && roster(current, rows, paused)
  // Anchor pages at the newest handoff. A selection in the inspector can
  // also jump back to an archived member without changing the live wave.
  const pages = team.extended ? Math.ceil(previous.length / 4) : 1
  const [archive, setArchive] = useState<{ key: string; page: number }>()
  const key = JSON.stringify([toolId, wave, planning, picked])
  const position = previous.findIndex(task => task.id === picked)
  const suggested = position < 0 ? 0 : Math.floor((previous.length - 1 - position) / 4)
  const page = pages > 1 ? Math.min(pages - 1, archive?.key === key ? archive.page : suggested) : 0
  const end = previous.length - page * 4
  const visible = pages > 1 ? previous.slice(Math.max(0, end - 4), end) : previous
  const rowFor = (task: SplitTaskState) => rows.find(r => r.toolCallId === task.id)
  const locate = (task: SplitTaskState) => hub?.goToTask({ sessionId: hub.sid, toolCallId: toolId, taskId: task.id })
  const open = (task: SplitTaskState) => {
    if (!team.work && task.branch && previews?.viewing)
      return previews.open({ team: toolId, source: { toolCallId: toolId, taskId: task.id } })
    if (inspect) return inspect({ team: toolId, task: task.id })
    const row = rowFor(task)
    if (row) onOpen(row.id)
    else locate(task)
  }
  const progress = team.blocked ? zh ? '查看原因' : 'Review issue'
    : team.office === 'awaiting' ? zh ? '等待导出授权' : 'Approve export'
    : team.office === 'running' ? zh ? '正在导出' : 'Exporting'
    : team.office === 'denied' || team.office === 'error' ? zh ? '导出未完成' : 'Export stopped'
    : working && lead.recoveredFrom ? zh ? '核对表头重算' : 'Retrying calculation'
    : working && lead.repair ? zh ? '正在纠错' : 'Correcting'
    : working && lead.council === 'resolve' ? zh ? '复查异议' : 'Rechecking'
    : working && lead.council === 'audit' ? zh ? '验收草案' : 'Auditing'
    : working && lead.council ? zh ? '独立会审' : 'Council'
    : decision(lead) === 'revise' ? zh ? '修订草案' : 'Revising'
    : planning ? zh ? '评估下一步' : 'Reviewing results'
    : lead.review === 'blocked' ? zh ? '调度中断' : 'Planning stopped'
      : working ? zh ? current.length + ' 项任务' : current.length + (current.length === 1 ? ' task' : ' tasks')
        : zh ? '查看成果' : 'Review work'
  const summary = (zh ? '第 ' + wave + ' 轮' : 'Round ' + wave) + ' · ' + progress
  const title = waveLabel(planning ? undefined : lead.reviewNote || lead.decision)
  return <section className="fold-retry sw-team" data-testid="fold-wave" data-round={wave} aria-label={team.work ? zh ? '综合任务' : 'General task' : zh ? '自主开发' : 'Autonomous development'}>
    <div className="sw-stage" key={wave + '-' + planning}>
      {stats && <div className="sw-roster" data-testid="fold-roster" role="status" data-round={wave}
        data-concurrency={stats.concurrency} data-running={stats.running} data-queued={stats.queued}
        data-finished={stats.finished} data-awaiting={stats.awaiting}>
        <TimerReset size={14} aria-hidden />
        <span>{activityCounts(stats, zh) || (zh ? '持续执行' : 'Extended run')}</span>
      </div>}
      {!!previous.length && <>
        {pages > 1 && <div className="sw-pages">
          <button type="button" data-testid="fold-earlier" disabled={page + 1 === pages} aria-label={zh ? '查看较早折页' : 'Earlier members'}
            onClick={() => setArchive({ key, page: page + 1 })}><ChevronLeft size={15} aria-hidden /></button>
          <span>{zh ? '此前任务' : 'Earlier tasks'} · {end - visible.length + 1}–{end} / {previous.length}</span>
          <button type="button" data-testid="fold-later" disabled={page === 0} aria-label={zh ? '查看较新折页' : 'More recent members'}
            onClick={() => setArchive({ key, page: page - 1 })}><ChevronRight size={15} aria-hidden /></button>
        </div>}
        <div className="sw-archive" data-count={visible.length}>
          {visible.map(task => {
            const label = waveLabel(task.description)
            const number = tasks.indexOf(task)
            const relevant = planning || current.some(c => waveLinks(c).includes(task.id))
            const verdict = decision(task)
            const title = label + (verdict ? ' · ' + decisions[verdict][zh ? 0 : 1] : task.superseded ? zh ? ' · 已替换' : ' · Superseded' : task.reused ? zh ? ' · 已沿用' : ' · Reused' : '')
            const passive = !!team.work && !inspect && !rowFor(task)
            return <button className="fr-member" key={task.id} type="button" title={title} aria-current={picked === task.id} data-linked={relevant} data-member={String(number + 1).padStart(2, '0')} data-superseded={task.superseded} disabled={passive}
              aria-label={(zh ? '上轮任务' : 'Earlier task') + ' · ' + title} onClick={() => open(task)}>
              <FoldSprite color={councilTone(task) ?? tones[number % tones.length]} size={49} />
              <bdi className="sw-label">{label}</bdi>
              {visible.length > 3 && <bdi className="sw-index" aria-hidden>{String(number + 1).padStart(2, '0')}</bdi>}
            </button>
          })}
        </div>
        <Delivery previous={visible} current={current} planning={planning} active={!paused} />
      </>}
      {planning ? <button type="button" className="fr-member sw-lead" onClick={() => locate(lead)}>
        <span className="fr-art"><FoldWorker pose={paused ? 'paused' : 'thinking'} tone="lilac" index={0} /></span>
        <bdi>{zh ? '主智能体' : 'Coordinator'}</bdi>
        <small>{paused ? zh ? '暂停中' : 'Paused' : zh ? '正在评估各项成果' : 'Reviewing each result'}</small>
      </button> :
        <div className="sw-current" data-count={current.length}>
          {current.map((task, i) => {
            const row = rowFor(task)
            const worker = items.find(it => it.kind === 'tool' && it.id === task.id && it.name === 'Task')
            const tool = worker?.kind === 'tool' ? worker.agent?.items.findLast(t => t.status === 'running')?.name : undefined
            const waiting = row?.state === 'awaiting'
            const [pose, cn, en] = activity(task, waiting, !!paused, tool)
            const status = zh ? cn : en
            const label = waveLabel(task.description)
            const number = prior.length + i
            return <button key={task.id} className="fr-member" type="button" data-member={String(number + 1).padStart(2, '0')} aria-current={picked === task.id} data-verdict={decision(task)} data-state={waiting ? 'awaiting' : pose === 'failed' ? 'failed' : task.status}
              disabled={!!team.work && !inspect && !row} title={label + ' · ' + status} onClick={() => open(task)}>
              <span className="fr-art"><FoldWorker index={number} tone={councilTone(task) ?? tones[number % tones.length]!} pose={pose} /></span>
              <bdi>{label}</bdi>
              <small>{pose === 'paused' && <Pause size={12} />}<span>{status}</span>{waiting && <ArrowUpRight size={12} />}</small>
            </button>
          })}
        </div>}
      {title && <p className="sw-note" title={title}>{title}</p>}
    </div>
    <button className="fr-open" type="button" onClick={() => locate(lead)}>
      {team.work ? <Layers3 size={14} aria-hidden /> : <GitFork size={14} aria-hidden />}<span role="status">{summary}</span><ChevronRight size={14} aria-hidden />
    </button>
  </section>
}
