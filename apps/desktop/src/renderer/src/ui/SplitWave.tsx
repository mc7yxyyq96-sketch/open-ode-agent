import { CornerDownRight, GitFork, Route, Sparkles, TriangleAlert } from 'lucide-react'
import type { SplitTaskState } from '@ode/core'
import type { ToolItem } from '@ode/client'
import { useLocale } from '../i18n/react'
import { waveLabel, waveNames, waveSources } from '../lib/split-waves'
import { useSplitRetries } from './SplitRetryContext'

export function WaveBrief({ item }: { item: ToolItem }) {
  const zh = useLocale().locale === 'zh-CN'
  const tasks: unknown[] = Array.isArray(item.input?.tasks) ? item.input.tasks : []
  const reserve = waveNames(item.input?.reserve)
  return <div className="split-brief" data-testid="wave-brief">
    <strong>{zh ? '自主开发 · 最多 3 轮，共 6 项' : 'Autonomous development · up to 3 rounds and 6 tasks'}</strong>
    <p>{zh ? '允许主智能体根据每轮结果追加或取消后续分工。首轮从当前提交开始，接力任务在新的工作树里接收前一轮的代码。'
      : 'Allow the coordinator to add or drop follow-up assignments. Work starts from the current commit. Each handoff gets a fresh worktree with the selected changes.'}</p>
    <ol>{tasks.map((task, i) => <li key={i}>{waveLabel((task as { description?: string })?.description)}</li>)}</ol>
    {!!reserve.length && <p>{zh ? '待定' : 'Tentative'} · {reserve.join(' · ')}</p>}
    <small>{zh ? '文件和命令沿用会话权限。独立测试和合并需另行确认。'
      : 'Session permissions apply to edits and commands. Verification and merging require separate approval.'}</small>
  </div>
}

export function RoundHeading({ lead, count }: { lead: SplitTaskState; count: number }) {
  const zh = useLocale().locale === 'zh-CN'
  const retired = waveNames(lead.retired)
  const reserve = lead.retired || lead.review === 'complete' || lead.review === 'blocked' ? [] : waveNames(lead.reserve)
  const reason = waveLabel(lead.decision)
  const result = waveLabel(lead.reviewNote)
  const Icon = lead.review === 'blocked' ? TriangleAlert : lead.review === 'planning' ? Sparkles : lead.wave === 1 ? GitFork : Route
  const state = lead.review === 'planning' ? zh ? '主智能体正在评估下一步' : 'Coordinator reviewing results'
    : lead.review === 'blocked' ? zh ? '调度中断' : 'Planning stopped'
      : lead.review === 'complete' ? zh ? '已结束分工' : 'Scheduling ended' : undefined
  return <div className="sw-head" data-testid="wave-heading" data-review={lead.review}>
    <div className="sw-label">
      <Icon size={14} aria-hidden />
      <strong>{zh ? '第 ' + lead.wave + ' 轮' : 'Round ' + lead.wave}</strong>
      <span>{zh ? count + ' 项任务' : count + (count === 1 ? ' task' : ' tasks')}</span>
      <i aria-hidden />
      {state && <span role="status">{state}</span>}
    </div>
    {reason && <p>{reason}</p>}
    {!!reserve.length && <small>{zh ? '待定' : 'Tentative'} · {reserve.join(' · ')}</small>}
    {!!retired.length && <small>{zh ? '取消预备任务' : 'Dropped from plan'} · {retired.join(' · ')}</small>}
    {!!result && result !== reason && <p className="sw-result">{result}</p>}
  </div>
}

export function Handoff({ task, all, toolId, joint }: {
  task: SplitTaskState; all: SplitTaskState[]; toolId: string; joint: boolean
}) {
  const hub = useSplitRetries()
  const zh = useLocale().locale === 'zh-CN'
  const ids = waveSources(task)
  if (!ids.length) return null
  return <div className="sw-from" data-testid="wave-handoff">
    <div>
      <CornerDownRight size={14} aria-hidden />{zh ? '承接' : 'From'}
      {ids.map((id, i) => {
        const index = all.findIndex(t => t.id === id)
        if (index < 0) return <span key={id}>{zh ? '任务缺失' : 'Missing task'}</span>
        const label = waveLabel(all[index]!.description)
        const sha = task.tips?.[i]
        const ref = typeof sha === 'string' && /^[a-f\d]{40,64}$/i.test(sha) ? ' · ' + sha.slice(0, 8) : ''
        return <button key={id} type="button" disabled={!hub} title={label + ref}
          onClick={() => hub?.goToTask({ sessionId: hub.sid, toolCallId: toolId, taskId: id })}>
          {String(index + 1).padStart(2, '0')} {label}
        </button>
      })}
    </div>
    {task.status !== 'running' && task.status !== 'queued' && <small>{joint ?
      zh ? '请与上游联合验收。重试需从原版本重新规划。' : 'Verify with upstream tasks. Replan from the original versions to retry.'
      : zh ? '重试需从上游原版本重新规划。' : 'Replan from the original upstream versions to retry.'}</small>}
  </div>
}
