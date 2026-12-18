import type { ReactNode } from 'react'
import type { ChatItem } from '@ode/client'
import type { SplitCheck, SplitCheckStatus } from '@ode/server'
import { ArrowUpRight, FlaskConical, GitMerge } from 'lucide-react'
import { useLocale } from '../i18n/react'
import { splitTasks, activeRetry } from '../lib/split-retries'
import { maskText } from '../lib/mask'
import { useSplitRetries } from './SplitRetryContext'
import { useSplitChecks } from './SplitChecksContext'
import { FoldWorker, type FoldWorkerPose } from './FoldWorker'
import './fold-check-leaf.css'

const labels: Record<SplitCheckStatus, [string, string, FoldWorkerPose]> = {
  preparing: ['组合改动', 'Preparing changes', 'reading'],
  conflict: ['发现冲突', 'Conflict detected', 'failed'],
  coordinating: ['协调修复方案', 'Coordinating', 'thinking'],
  repairing: ['作者正在返工', 'Author repairing', 'thinking'],
  awaiting_tool: ['等待工具授权', 'Review tool request', 'waiting'],
  awaiting_test: ['等待测试授权', 'Approve test run', 'waiting'],
  testing: ['独立测试中', 'Testing', 'checking'],
  retesting: ['修复后复验', 'Retesting', 'checking'],
  passed: ['验收通过，待合并', 'Passed · ready to merge', 'done'],
  failed: ['验收未通过', 'Verification failed', 'failed'],
  stopped: ['验收已停止', 'Verification stopped', 'paused'],
  error: ['验收未完成', 'Verification incomplete', 'failed'],
  merging: ['合并中', 'Merging', 'writing'],
  merged: ['验收通过，已合并', 'Verified and merged', 'done'],
  stale: ['需要重新验收', 'Verify again', 'paused'],
}
const stateOf = (r: SplitCheck, zh: boolean, offline: boolean) => offline
  ? (zh ? '待同步' : 'Out of sync') : labels[r.status][zh ? 0 : 1]
const decision = (c: SplitCheck) => c.status === 'awaiting_test' || c.status === 'awaiting_tool'

export function useCheckTeam(sid: string | undefined, items: ChatItem[] | undefined, blocked: boolean) {
  const gate = useSplitChecks()
  const retries = useSplitRetries()
  if (blocked || !sid || !items || !gate?.checks.length) return
  const active = gate.checks.find(c => c.sessionId === sid && c.active)
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (!active && ((item.kind === 'user' && !item.blocked && !item.steered) || (item.kind === 'auto-continue' && !item.skipped))) return
    if (item.kind !== 'tool' || item.name !== 'Split') continue
    if (active && active.toolCallId !== item.id) continue
    const check = active ?? gate.checks.find(c => c.sessionId === sid && c.toolCallId === item.id)
    if (!check || !check.taskIds?.length) return
    if (!active && retries?.records.some(r => r.toolCallId === item.id && (activeRetry(r) || r.createdAt > check.createdAt))) return
    const tasks = splitTasks(item)
    const authors = check.taskIds.map((id, index) => {
      const original = tasks.find(t => t.id === id)
      return { branch: check.branches[index], id, name: maskText(original?.description ?? id) }
    })
    return { gate, check, authors }
  }
}

export function FoldCheckLeaf({ team }: { team: NonNullable<ReturnType<typeof useCheckTeam>> }) {
  const { gate, check: c, authors } = team
  const zh = useLocale().locale === 'zh-CN'
  const fix = c.status === 'repairing' || c.status === 'awaiting_tool'
  const done = c.status === 'merged' || c.status === 'passed'
  const child = !gate.offline && !!c.childSessionId && c.active
  const phase = stateOf(c, zh, gate.offline)
  const tone = ['blue', 'green', 'orange'] as const
  const lead = fix || c.status === 'coordinating'
  const open = () => child ? gate.openChild(c) : gate.goToCheck(c)
  return <section className="fold-retry fc-team" data-testid="fold-check" data-status={c.status} data-active={c.active && !gate.offline}
    data-repair={fix} aria-label={zh ? '协作验收' : 'Team verification'}>
    <div className="fc-stage">
      <div className="fc-authors" data-count={authors.length}>
        {authors.map((a, i) => {
          const picked = a.branch === c.branch && c.active
          const working = !gate.offline && picked && lead
          const pose = working ? (c.status === 'awaiting_tool' ? 'waiting' : fix ? 'writing' : 'reading')
            : done ? 'done' : 'paused'
          return <button className="fr-member" type="button" key={a.id} title={a.name} data-engaged={working}
            onClick={() => working && child ? gate.openChild(c) : gate.goToCheck(c)}>
            <span className="fr-art"><FoldWorker index={i} tone={tone[i % tone.length]!} pose={pose} /></span>
            <bdi>{a.name}</bdi>
            {working && <small>{fix ? zh ? '返工' : 'Repair' : zh ? '复核' : 'Review'}</small>}
          </button>
        })}
      </div>
      <svg className="fc-flow" viewBox="0 0 300 40" preserveAspectRatio="none" aria-hidden="true">
        {authors.map((a, i) => {
          const start = (i + 0.5) * 300 / authors.length
          return <path key={a.id} data-lit={!fix || c.branch === a.branch} d={'M' + start + ' 0 C' + start + ' 27 150 8 150 39'} />
        })}
      </svg>
      <button type="button" className="fr-member fc-main" onClick={open} data-testid="fold-check-open">
        <span className="fr-art"><FoldWorker tone="lilac" index={authors.length} pose={gate.offline ? 'paused' : labels[c.status][2]} /></span>
        <bdi>{lead ? zh ? '主智能体' : 'Coordinator' : zh ? '独立验收' : 'Independent check'}</bdi>
        <small role="status"><span>{phase}</span>{decision(c) && <ArrowUpRight size={13} />}</small>
      </button>
    </div>
    <button type="button" className="fr-open" onClick={() => gate.goToCheck(c)}>
      {done ? <GitMerge size={14} /> : <FlaskConical size={14} />}
      {c.repairs > 0 ? zh ? '返工 ' + c.repairs + ' 次 · 查看记录' : 'Repairs ' + c.repairs + ' · Details'
        : zh ? '查看验收记录' : 'Verification details'}
    </button>
  </section>
}

export function CheckDock({ children }: { children: ReactNode }) {
  const gate = useSplitChecks()
  const zh = useLocale().locale === 'zh-CN'
  const active = gate?.checks.find(c => c.active)
  if (!gate || !active) return <>{children}</>
  const act = () => active.status === 'awaiting_tool' && active.childSessionId && !gate.offline ? gate.openChild(active) : gate.goToCheck(active)
  return <div className="fc-dock">
    <FlaskConical size={16} />
    <span role="status">{stateOf(active, zh, gate.offline)}</span>
    <button type="button" onClick={act}>{decision(active) ? zh ? '查看请求' : 'Review request' : zh ? '查看进度' : 'Show progress'}<ArrowUpRight size={14} /></button>
  </div>
}
