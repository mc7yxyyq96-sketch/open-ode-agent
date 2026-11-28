import type { ReactNode } from 'react'
import { useState } from 'react'
import { taskState } from '@ode/client'
import { acceptanceMet } from '../lib/plan'
import { Binary, Bot, CircleAlert, CircleSlash, Compass, FlaskConical, Globe, Hammer, Hourglass, ListChecks, Map as MapIcon, Network, PanelRightOpen, Route, ScanSearch, Square, SquareCheck } from 'lucide-react'
import type { ToolItem } from '../lib/group'
import { Md } from './Code'
import { Card, Spinner } from './Tool'
import { t as tr, tn } from '../i18n'
import { tj } from '../i18n/react'
import { localDuration } from '../lib/duration'
import { localizeReport, localizeSkipped } from '../lib/core-text'

export const ROLE_ICON: Record<string, typeof Bot> = {
  explore: Compass,
  review: ScanSearch,
  research: Globe,
  test: FlaskConical,
  build: Hammer,
  map: MapIcon,
  trace: Route,
  reverse: Binary,
}

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s)
/** Built-in role names (English keys, translated where shown); other roles show as written. */
export const ROLE_NAME: Record<string, string> = { explore: 'Explore', review: 'Review', research: 'Research', test: 'Test', build: 'Build', map: 'Map', trace: 'Trace', reverse: 'Reverse' }
export const roleName = (role: string) => (ROLE_NAME[role] ? tr(ROLE_NAME[role]!) : cap(role))
const kTok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
const secs = (ms: number) => localDuration(ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`)

/** "3 tool calls · 1.2k tokens · 4.1s" */
export function agentStats(a: NonNullable<ToolItem['agent']>): string {
  const calls = a.toolCalls ?? a.items.length
  const parts = [tn(calls, '{n} tool call', '{n} tool calls')]
  if (a.tokens) parts.push(tr('{n} tokens', { n: kTok(a.tokens) }))
  if (a.durationMs !== undefined) parts.push(secs(a.durationMs))
  return parts.join(' · ')
}

/**
 * A Task call: the sub-agent's role and job, its own tool calls (approvals included) while it works,
 * then its report. Open while running or waiting on you; folds to a one-line summary when done.
 */
export function AgentCard({ t, renderSteps, onOpen, helperId }: { t: ToolItem; renderSteps: (items: ToolItem[]) => ReactNode; /** show this child's own transcript in the Agents panel */ onOpen?: (id: string) => void; /** BL-115c: the background helper id (h-N) when run_in_background */ helperId?: string }) {
  const a = t.agent
  const background = t.input?.run_in_background === true
  const ps = taskState(t)
  const waiting = ps === 'waiting'
  const skipped = ps === 'skipped' || ps === 'rejected'
  const planId = typeof t.input?.id === 'string' && t.input.id ? String(t.input.id) : undefined
  const deps: string[] = Array.isArray(t.input?.depends_on) ? t.input.depends_on.filter((d: unknown) => typeof d === 'string') : []
  const acceptance: string[] = Array.isArray(t.input?.acceptance) ? t.input.acceptance.filter((d: unknown) => typeof d === 'string') : []
  const waitOn = t.waitingOn?.length ? t.waitingOn : deps
  const role = a?.role ?? String(t.input?.subagent_type ?? 'sub')
  const desc = a?.description || String(t.input?.description ?? '')
  const steps = a?.items ?? []
  const awaiting = steps.some((c) => c.status === 'awaiting')
  const running = !waiting && (t.status === 'running' || a?.status === 'running')
  const failed = !running && !waiting && !skipped && (t.status === 'error' || (a && a.status !== 'done'))
  const [userOpen, setUserOpen] = useState<boolean | undefined>(undefined)
  const open = awaiting || (userOpen ?? running)
  const Icon = ROLE_ICON[role] ?? Bot
  const rawReport = skipped ? undefined : (a?.summary ?? (t.output && !a ? t.output : undefined))
  // BL-107b slice 9: core's footer line and notes read in the UI language (the model saw the English)
  const report = rawReport && localizeReport(rawReport, roleName)
  const peek = !open && report ? report.replace(/[`*_#>]/g, '').replace(/\s+/g, ' ').trim() : ''
  const live = steps.filter((c) => c.status !== 'running' && c.status !== 'awaiting').length
  return (
    <Card
      tone={`agent-card ${awaiting ? 'awaiting' : waiting ? 'waiting' : skipped ? 'skipped' : failed ? 'error' : running ? 'running' : 'done'}`}
      collapsed={!open}
      onToggle={() => setUserOpen(!open)}
      icon={running && !awaiting ? <Spinner /> : waiting ? <Hourglass size={14} className="agent-wait-icon" /> : <Icon size={14} />}
      title={
        <span className="agent-title">
          <span className="agent-role">{tr('{role} agent', { role: roleName(role) })}</span>
          {planId && <span className="agent-pid mono">#{planId}</span>}
          {background && (
            <span className="agent-bg" title={tr('Runs in the background; the chat stays free while it works')}>
              {helperId ? tr('Background · {id}', { id: helperId }) : tr('Background')}
            </span>
          )}
          {desc && <span className="agent-desc">{desc}</span>}
        </span>
      }
      actions={
        a?.id && onOpen ? (
          <button className="agent-open" onClick={() => onOpen(a.id)} title={tr("Open this sub-agent's transcript in the side panel")} aria-label={tr('Open transcript')}>
            <PanelRightOpen size={13} />
            <span>{tr('Transcript')}</span>
          </button>
        ) : undefined
      }
      meta={
        <span className="agent-meta">
          {peek && <span className="agent-peek">{peek}</span>}
          {deps.length > 0 && !waiting && <span className="agent-after" title={tr('Started after {deps} reported done', { deps: deps.join(', ') })}>{tr('after {deps}', { deps: deps.join(', ') })}</span>}
          {waiting ? (
            <span className="st agent-waiting">
              <Hourglass size={12} /> {tr('Waiting on {deps}', { deps: waitOn.join(', ') })}
            </span>
          ) : skipped ? (
            <span className="st muted agent-skipped" title={t.output}>
              <CircleSlash size={12} /> {ps === 'rejected' ? tr('Plan rejected') : tr('Skipped')}
            </span>
          ) : awaiting ? (
            <span className="st wait">{tr('Needs approval')}</span>
          ) : running ? (
            <span className="st muted">{live ? tn(live, '{n} step', '{n} steps') : tr('starting')}</span>
          ) : failed ? (
            <span className="st err">
              <CircleAlert size={13} /> {a?.status === 'interrupted' ? tr('Stopped') : tr('Failed')}
            </span>
          ) : a ? (
            <span className="st muted">{agentStats(a)}</span>
          ) : null}
          {a?.model && !a.model.startsWith('mock/') && <span className="agent-model mono">{a.model.replace(/^[a-z]+\//, '')}</span>}
        </span>
      }
    >
      {waiting && (
        <div className="agent-gate">
          <Hourglass size={12} />{' '}
          {tj(waitOn.length === 1 ? 'Starts once {deps} reports done; its report is added to the brief.' : 'Starts once {deps} report done; their reports are added to the brief.', {
            deps: waitOn.map((d, i) => (
              <span key={d}>
                {i > 0 && (i === waitOn.length - 1 ? tr(' and ') : tr(', '))}
                <code>{d}</code>
              </span>
            )),
          })}
        </div>
      )}
      {skipped && t.output && <div className="agent-gate skipped">{localizeSkipped(t.output)}</div>}
      {acceptance.length > 0 && (open || waiting) && (
        <div className="agent-accept">
          <div className="agent-report-label">
            <ListChecks size={11} /> {tr('Acceptance')}
          </div>
          <ul>
            {acceptance.map((c) => {
              const met = a?.status === 'done' && acceptanceMet(rawReport ?? '', c)
              return (
                <li key={c} className={met ? 'met' : ''}>
                  {met ? <SquareCheck size={12} /> : <Square size={12} />}
                  <span>{c}</span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {steps.length > 0 && <div className="agent-steps">{renderSteps(steps)}</div>}
      {!steps.length && a && !running && (a.toolCalls ?? 0) > 0 && (
        <div className="agent-steps faint agent-hist">
          <Network size={12} /> {tn(a.toolCalls ?? 0, '{n} tool call in its own session', '{n} tool calls in its own session')}
        </div>
      )}
      {report ? (
        <div className={`agent-report ${failed ? 'err' : ''}`}>
          <div className="agent-report-label">{failed ? tr('What happened') : tr('Report')}</div>
          <Md text={report} />
        </div>
      ) : running && !steps.length && !waiting ? (
        <div className="agent-report faint">{tr('Reading the brief…')}</div>
      ) : null}
    </Card>
  )
}
