import type { ChatItem } from '@ode/client'
import type { SessionMeta } from '@ode/core'
import { ArrowRight, BookmarkCheck, ChevronDown, ChevronUp } from 'lucide-react'
import { useState } from 'react'
import { useLocale } from '../i18n/react'
import { teamOutput } from '../lib/split-retries'
import { taskLimit } from '../lib/work-long'
import { waveLabel } from '../lib/split-waves'

const stages = {
  investigate: ['并行调查', 'Research'],
  followup: ['补查', 'Follow-up'],
  review: ['交叉核验', 'Review'],
  delivery: ['汇总交付', 'Delivery'],
}
type Progress = NonNullable<SessionMeta['workCheckpoint']>

function progress(x: unknown, id: string): Progress | undefined {
  const p = x as Progress
  if (!p || p.version !== 1 || p.sessionId !== id || typeof p.workId !== 'string' ||
    !/^call_[a-zA-Z0-9_-]{1,123}$/.test(p.workId) || typeof p.stage !== 'string' || !Object.hasOwn(stages, p.stage) ||
    !Number.isInteger(p.total) || p.total < 1 || p.total > taskLimit(p.long === true) || !Number.isInteger(p.completed) ||
    p.completed < 0 || p.completed > p.total || !waveLabel(p.title)) return
  return { ...p, title: waveLabel(p.title) }
}

/** A stream can close before metadata refreshes, or a process can exit before
 * the final result was stored. Never scan past a newer completed run. */
export function currentCheckpoint(sid: string, items: readonly ChatItem[], saved: unknown) {
  const meta = progress(saved, sid)
  const latest = items.findLast(i => i.kind === 'tool' && i.name === 'WorkTeam')
  if (latest?.kind !== 'tool') return meta
  if (latest.status === 'awaiting' || latest.status === 'running' || latest.status === 'denied') return
  const data = teamOutput(latest.output)
  if (data && data.version === 1 && data.sessionId === sid && data.workId === latest.id) {
    if (data.status === 'done') return
    const point = progress(data.checkpoint, sid)
    return point?.workId === latest.id ? point : undefined
  }
  if (meta?.workId === latest.id) return meta
}

export function WorkCheckpoint({ point, locked, onContinue }: { point: Progress; locked: boolean; onContinue(): void }) {
  const zh = useLocale().locale === 'zh-CN'
  const [small, setSmall] = useState(false)
  const stage = stages[point.stage][zh ? 0 : 1]
  const title = zh ? '从检查点继续' : 'Continue from checkpoint'
  const hint = point.mode === 'quick'
    ? zh ? '沿用速查，仅查本地资料，不复核或写入文件。' : 'Quick stays local. No independent review or export.'
    : point.research
    ? zh ? '保留自主检索。每次联网和导出均需重新确认。' : 'Web research stays on. Approve each network request and export again.'
    : zh ? '复查已完成的工作，来源变化时重新核算。' : 'Completed work is checked again and changed sources are recalculated.'
  return <div className="wt-checkpoint" data-testid="work-checkpoint" data-mode={point.mode} data-stage={point.stage} data-small={small}>
    <button className="wt-expand" type="button" onClick={() => setSmall(v => !v)} aria-expanded={!small}
      aria-label={zh ? small ? '展开检查点' : '收起检查点' : small ? 'Show checkpoint' : 'Collapse checkpoint'}>
      <BookmarkCheck size={16} aria-hidden />{small ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
    </button>
    <div className="wt-snapshot">
      <div>
        <bdi title={point.title}>{point.title}</bdi>
        <span>{point.mode === 'quick' ? zh ? '速查 · ' : 'Quick · ' : point.mode === 'council' ? zh ? '会审 · ' : 'Council · ' : ''}
          {point.long === true && (zh ? '持续执行 · ' : 'Extended run · ')}{stage} · {point.completed}/{point.total}</span>
      </div>
      {(!small || point.research) && <small>
        {point.long && point.recoveries === 1 && (zh ? '已自动恢复过一次，请手动继续。' : 'Already resumed once automatically. Continue manually. ')}
        {hint}
      </small>}
    </div>
    <button type="button" className="wt-retry" disabled={locked} onClick={onContinue} data-testid="work-retry" title={hint}>
      {title}<ArrowRight size={14} aria-hidden />
    </button>
  </div>
}
