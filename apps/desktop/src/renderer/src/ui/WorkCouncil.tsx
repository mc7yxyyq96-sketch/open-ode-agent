import type { SplitTaskState } from '@ode/core'
import { ArrowUpRight, FileText } from 'lucide-react'
import { useLocale } from '../i18n/react'
import { councilRole, decision, decisions, roles } from '../lib/work-council'
import { maskOutput } from '../lib/mask'
import { waveLabel } from '../lib/split-waves'
import { workPath } from '../lib/work-team'
import { FoldSprite } from './FoldSprite'
import './work-council.css'

function label(value: unknown) {
  return typeof value === 'string' ? waveLabel(maskOutput(value)) : ''
}

export function CouncilEntry({ task, tasks, index, active, current, status, open, inspector = false }: {
  task: SplitTaskState; tasks: SplitTaskState[]; index: number; active?: boolean; current?: boolean; status: string
  open?(): void; inspector?: boolean
}) {
  const zh = useLocale().locale === 'zh-CN'
  const role = councilRole(task)
  if (!role) return null
  const verdict = decision(task)
  const title = roles[role][zh ? 0 : 1]
  const draft = role === 'audit' && task.draft
  const revision = draft && tasks.slice(0, index).some(t => t.council === 'audit')
  const paths = Array.isArray(task.sourceRefs) ? task.sourceRefs.map(workPath).filter(Boolean) : []
  const report = !inspector && label(task.report).replace(/^\[(?:SUPPORT|OBJECT|RESOLVED|REVISE|ACCEPT|BLOCKED)\]\s*/i, '')
  const content = <>
    <span className="wc-head">
      <FoldSprite size={30} color={roles[role][2]} active={active} />
      <strong>{title}</strong>
      <span className="wc-outcome">{verdict ? decisions[verdict][zh ? 0 : 1] : status}</span>
      {open && <ArrowUpRight size={14} aria-hidden />}
    </span>
    {draft && <span className="wc-draft" data-testid="council-draft">
      <b>{revision ? zh ? '修订稿' : 'Revision' : zh ? '初稿' : 'Draft'}</b>
      <bdi>{[label(draft.title), label(draft.summary)].filter(Boolean).join(' · ')}</bdi>
    </span>}
    {report && <bdi className="wc-report">{report}</bdi>}
    {!!paths.length && <span className="wc-files"><FileText size={12} aria-hidden />
      <bdi>{inspector ? paths.join(' · ') : paths.map(path => path.split('/').pop()).join(' · ')}</bdi>
    </span>}
  </>
  const props = {
    className: 'wc-entry', 'data-testid': inspector ? 'fi-verdict' : 'council-entry',
    'data-role': role, 'data-verdict': verdict, 'data-active': !!active, 'aria-current': current,
  }
  return open ? <button {...props} type="button" onClick={open}>{content}</button> : <div {...props}>{content}</div>
}
