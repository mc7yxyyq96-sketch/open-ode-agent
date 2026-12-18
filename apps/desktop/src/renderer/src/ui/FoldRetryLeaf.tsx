import type { ChatItem } from '@ode/client'
import type { SplitRetry } from '@ode/server'
import { ArrowUpRight, ChevronRight, RotateCcw } from 'lucide-react'
import { useLocale } from '../i18n/react'
import type { AgentRow } from '../lib/agents'
import { maskText } from '../lib/mask'
import { activeRetry, splitTasks } from '../lib/split-retries'
import { FoldWorker, type FoldWorkerPose } from './FoldWorker'
import { useSplitRetries } from './SplitRetryContext'
import './fold-retry-leaf.css'

const tones = ['blue', 'green', 'orange'] as const
type WorkerState = SplitRetry['status'] | 'offline' | 'test-failure'
const poses: Record<WorkerState, FoldWorkerPose> = {
  queued: 'waiting', running: 'writing', awaiting: 'waiting', stopping: 'paused',
  interrupted: 'paused', failed: 'failed', done: 'done',
  offline: 'paused', 'test-failure': 'failed',
}

// A retry belongs to a specific Split invocation, not to the most recent agent
// with the same role. Never carry a previous turn's workers into a new request.
export function useRetryTeam(sid: string | undefined, items: ChatItem[] | undefined, blocked: boolean) {
  const ctx = useSplitRetries()
  if (blocked || !sid || !items || !ctx?.records.length) return
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if ((item.kind === 'user' && !item.steered && !item.blocked) || (item.kind === 'auto-continue' && !item.skipped)) break
    if (item.kind !== 'tool' || item.name !== 'Split') continue
    if (item.status !== 'done' && item.status !== 'error') return
    const tasks = splitTasks(item)
    const attempts = new Map<string, SplitRetry>()
    for (const record of ctx.records) {
      if (record.sessionId !== sid || record.toolCallId !== item.id || !tasks.some(task => task.id === record.taskId)) continue
      const seen = attempts.get(record.taskId)
      if (!seen || (!activeRetry(seen) && activeRetry(record))) attempts.set(record.taskId, record)
    }
    const retries = [...attempts.values()]
    const live = retries.find(activeRetry)
    const focus = retries.find(retry => retry.status === 'awaiting') ?? live ?? retries[0]
    if (!focus) return
    return { ctx, attempts, tasks, live, focus }
  }
}

type Props = {
  team: NonNullable<ReturnType<typeof useRetryTeam>>
  rows: AgentRow[]
  onOpen(id: string): void
}

function taskStatus(state: WorkerState, retry: boolean, zh: boolean) {
  const labels = {
    queued: ['排队中', 'Queued'], running: retry ? ['重试中', 'Retrying'] : ['执行中', 'Running'],
    awaiting: ['等待确认', 'Needs you'], stopping: ['正在停止', 'Stopping'],
    done: retry ? ['重试完成', 'Retry done'] : ['已完成', 'Done'],
    interrupted: ['已中断', 'Interrupted'], failed: retry ? ['重试失败', 'Retry failed'] : ['未完成', 'Failed'],
    offline: ['待同步', 'Out of sync'], 'test-failure': ['测试未通过', 'Tests failed'],
  }
  return labels[state][zh ? 0 : 1]!
}

export function FoldRetryLeaf({ team, rows, onOpen }: Props) {
  const { ctx, attempts, tasks, focus, live } = team
  const zh = useLocale().locale === 'zh-CN'
  const summary = live ? (zh ? '查看重试进度' : 'View retry progress') : (zh ? '查看重试结果' : 'Review retry')
  return (
    <section className="fold-retry" aria-label={zh ? '并行编程重试' : 'Parallel coding retries'}>
      <div className="fr-workers" data-count={tasks.length}>
        {tasks.map((task, i) => {
          const retry = attempts.get(task.id)
          const row = !retry && rows.find(r => r.toolCallId === task.id)
          const status = retry?.status ?? task.status
          const state = retry && ctx.offline && activeRetry(retry) ? 'offline'
            : status === 'done' && (retry?.task ?? task).tests === 'failed' ? 'test-failure' : status
          const label = taskStatus(state, !!retry, zh)
          const title = maskText(task.description)
          const child = state !== 'offline' && retry?.childSessionId
          const inspect = child && state === 'awaiting' ? (zh ? '前往确认' : 'Review request')
            : child || row ? (zh ? '查看记录' : 'Open transcript') : (zh ? '定位任务' : 'Show task')
          const details = [title, label, inspect].join(' · ')
          const open = () => {
            if (child && retry) ctx.openChild(retry)
            else if (row) onOpen(row.id)
            else ctx.goToTask(retry ?? { sessionId: focus.sessionId, toolCallId: focus.toolCallId, taskId: task.id })
          }
          return (
            <button key={task.id} className="fr-member" type="button" data-retry={!!retry} data-state={state}
              onClick={open} title={details} aria-label={details}>
              <span className="fr-art">
                <FoldWorker index={i} tone={tones[i % tones.length]!} pose={poses[state]} />
              </span>
              <bdi>{title}</bdi>
              <small aria-live={retry ? 'polite' : undefined}>{retry && <RotateCcw size={12} aria-hidden />}<span>{label}</span>
                {state === 'awaiting' && child && <ArrowUpRight size={13} aria-hidden />}
              </small>
            </button>
          )
        })}
      </div>
      <button className="fr-open" type="button" onClick={() => ctx.goToTask(focus)}>
        <span>{summary}</span><ChevronRight size={14} aria-hidden />
      </button>
    </section>
  )
}
