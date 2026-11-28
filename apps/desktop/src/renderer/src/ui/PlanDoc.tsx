import { PLAN_MODE_LABEL } from '@ode/client'
import type { PlanExecuteMode, PlanRecord } from '@ode/server'
import { Check, ChevronDown, ClipboardCopy, ClipboardList, FileText, Play } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ToolItem } from '../lib/group'
import { executeMenu, planFoldedByDefault, planMeta, type PlanCardInfo } from '../lib/plan-doc'
import { t as tr } from '../i18n'
import { Md } from './Code'
import { Menu } from './Menu'

/** Execute plan: main button runs in "Ask before edits"; the caret picks another mode. */
export function ExecuteButton({ onExecute, busy, compact }: { onExecute: (m: PlanExecuteMode) => void; busy: boolean; compact?: boolean }) {
  return (
    <div className={`plan-exec ${compact ? 'compact' : ''}`}>
      <button className="btn primary plan-go" disabled={busy} onClick={() => onExecute('default')} title={tr('Run the plan, asking before each edit')}>
        <Play size={13} /> {tr('Execute plan')}
      </button>
      <Menu
        label={tr('Execute plan in mode')}
        placement={compact ? 'top' : 'bottom'}
        align="end"
        width={280}
        items={executeMenu(busy)}
        onSelect={(id) => onExecute(id as PlanExecuteMode)}
        trigger={(p) => (
          <button ref={p.ref} className="btn primary plan-more" aria-label={tr('Choose how to execute')} aria-haspopup={p['aria-haspopup']} aria-expanded={p['aria-expanded']} aria-controls={p['aria-controls']} onClick={p.toggle} disabled={busy}>
            <ChevronDown size={14} />
          </button>
        )}
      />
    </div>
  )
}

function PathChip({ rel, abs }: { rel: string; abs?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="plan-path"
      title={tr('Copy path: {path}', { path: abs ?? rel })}
      onClick={() => {
        void navigator.clipboard?.writeText(abs ?? rel).catch(() => {})
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      }}
    >
      <FileText size={12} />
      <span>{rel}</span>
      {copied ? <Check size={12} /> : <ClipboardCopy size={12} className="plan-path-copy" />}
    </button>
  )
}

/** PresentPlan in the transcript: the plan as a document, with Execute controls on the newest one. */
export function PlanCard({
  t,
  info,
  plan,
  onExecute,
  onKeepPlanning,
  onVisible,
  busy,
}: {
  t: ToolItem
  info: PlanCardInfo
  plan?: PlanRecord
  onExecute: (m: PlanExecuteMode) => void
  onKeepPlanning: () => void
  /** the Execute footer scrolled in/out of view (the composer strip covers it when hidden) */
  onVisible?: (v: boolean) => void
  busy: boolean
}) {
  const [folded, setFolded] = useState(() => planFoldedByDefault(info.markdown, info.state))
  const foot = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = foot.current
    if (!el || !onVisible || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((es) => onVisible(es.some((e) => e.isIntersecting)), { threshold: 0.6 })
    io.observe(el)
    return () => (io.disconnect(), onVisible(false))
  }, [onVisible, info.actionable])
  return (
    <article className={`card plan-card ${info.state}`} aria-label={tr('Plan: {title}', { title: info.title === 'Plan' ? tr('Plan') : info.title })} data-plan-id={t.id}>
      <header className="plan-head">
        <span className="plan-badge" aria-hidden>
          <ClipboardList size={15} />
        </span>
        <div className="plan-titles">
          <div className="plan-eyebrow">
            {tr('Plan')}
            {info.state === 'superseded' && <span className="plan-tag">{tr('Earlier revision')}</span>}
            {info.state === 'executed' && (
              <span className="plan-tag ok">
                <Check size={11} /> {tr('Executed · {mode}', { mode: tr(PLAN_MODE_LABEL[info.executedMode ?? 'default']) })}
              </span>
            )}
            {info.state === 'waiting' && <span className="plan-tag">{tr('Writing…')}</span>}
          </div>
          <h3 className="plan-title">{info.title === 'Plan' ? tr('Plan') : info.title}</h3>
          <div className="plan-meta">
            <span>{planMeta(info)}</span>
            {info.relPath && <PathChip rel={info.relPath} abs={plan?.path} />}
          </div>
        </div>
      </header>
      <div className={`plan-body ${folded ? 'folded' : ''}`}>
        <Md text={info.markdown || tr('_The plan is empty._')} />
      </div>
      {(folded || planFoldedByDefault(info.markdown, 'ready')) && (
        <button className="plan-fold" onClick={() => setFolded((f) => !f)} aria-expanded={!folded}>
          <ChevronDown size={13} className={folded ? '' : 'up'} /> {folded ? tr('Show full plan') : tr('Show less')}
        </button>
      )}
      {info.actionable && (
        <footer className="plan-foot" ref={foot}>
          <span className="plan-foot-hint">{tr('Edit the file or reply with changes; the agent re-plans until you execute.')}</span>
          <button className="btn ghost" onClick={onKeepPlanning}>
            {tr('Keep planning')}
          </button>
          <ExecuteButton onExecute={onExecute} busy={busy} />
        </footer>
      )}
      {t.status === 'error' && t.output && <div className="plan-error">{t.output}</div>}
    </article>
  )
}

/** Above the composer while a saved plan waits (plan mode): always reachable, even scrolled away. */
export function PlanReadyBar({ plan, onExecute, onShow, busy }: { plan: PlanRecord; onExecute: (m: PlanExecuteMode) => void; onShow: () => void; busy: boolean }) {
  return (
    <div className="plan-ready" role="status">
      <span className="plan-ready-ic" aria-hidden>
        <ClipboardList size={14} />
      </span>
      <button className="plan-ready-text" onClick={onShow} title={tr('Show the plan')}>
        <b>{tr('Plan ready')}</b>
        <span className="plan-ready-title">{plan.title}</span>
        <span className="plan-ready-meta">{planMeta({ steps: plan.steps.length, version: plan.version })}</span>
      </button>
      <ExecuteButton onExecute={onExecute} busy={busy} compact />
    </div>
  )
}
