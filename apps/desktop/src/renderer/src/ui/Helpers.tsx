import type { ChatItem, ToolItem } from '@ode/client'
import type { HelperInfo } from '@ode/server'
import { Check, ChevronDown, Copy, CornerDownLeft, Hand, History, PanelRightOpen, Power, RotateCw, Send, Square, Users, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { t as tr } from '../i18n'
import { STATE_LABEL } from '../lib/agents'
import { localizeReport } from '../lib/core-text'
import { approvalLine, autoContinueLine, autoContinueNote, helperActivity, helperEndNote, helperShownReport, helperApprovals, helperElapsed, helperFacts, helpersChip, helperState, helpersSub, helperUnreadTag, reportPreview, sortHelpers } from '../lib/helpers'
import { roleName } from './Agent'
import { RoleBadge } from './Agents'
import { Md } from './Code'
import { PressGuardBits, pressClass, pressLabel, useApprovalPress } from './approval-press'
import { Spinner, type Decision } from './Tool'

/** Ticks once a second while `on` (live run times). */
function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [on])
  return now
}

export type HelperActions = {
  onStop(id: string): Promise<unknown>
  onSteer(id: string, text: string): Promise<unknown>
  /** resolves false when the answer did not reach the server (BL-225: the row unlocks again) */
  onAnswer(item: ToolItem, d: Decision): void | Promise<boolean | void>
  /** open the helper's child transcript in the Agents panel */
  onOpen(agentId: string): void
  /** put text in the composer */
  onUseReport?(text: string): void
  /** BL-115c slice 3: "Continue when helpers finish" (undefined while unknown → switch hidden) */
  autoContinue?: boolean
  onAutoContinue?(on: boolean): void
}

/**
 * BL-115c slice 2: background helpers (Task run_in_background) — a chip under the composer that opens a live
 * list of helper cards (status, activity, approvals, steer, stop, report). Helpers outlive turns, so this is
 * where the user follows them while chatting about something else.
 */
export function HelpersChip({ helpers, items, ...act }: { helpers: HelperInfo[]; items: ChatItem[] } & HelperActions) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const waitOf = (h: HelperInfo) => helperApprovals(items, h).length
  const chip = helpersChip(helpers, waitOf as any)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => root.current && !root.current.contains(e.target as Node) && setOpen(false)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key, true)
    return () => (document.removeEventListener('mousedown', down), document.removeEventListener('keydown', key, true))
  }, [open])
  useEffect(() => {
    if (!helpers.length) setOpen(false)
  }, [helpers.length])
  if (!chip) return null
  return (
    <div className="helpers" ref={root}>
      <button
        className={`chip helpers-chip ${chip.tone} ${open ? 'on' : ''}`}
        data-testid="helpers-chip"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={chip.title}
      >
        {chip.tone === 'wait' ? <Hand size={12} /> : chip.tone === 'live' ? <span className="pulse" aria-hidden /> : <Users size={12} />}
        <span>{chip.label}</span>
      </button>
      {open && (
        <HelpersPopover
          helpers={helpers}
          items={items}
          {...act}
          onOpen={(id) => (setOpen(false), act.onOpen(id))}
          onUseReport={act.onUseReport && ((text) => (setOpen(false), act.onUseReport!(text)))}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  )
}

export function HelpersPopover({ helpers, items, onClose, ...act }: { helpers: HelperInfo[]; items: ChatItem[]; onClose(): void } & HelperActions) {
  const waitOf = (h: HelperInfo) => helperApprovals(items, h).length
  const sorted = sortHelpers(helpers, waitOf)
  const running = sorted.filter((h) => h.status === 'running')
  const now = useNow(running.length > 0)
  const [stopping, setStopping] = useState<Set<string>>(new Set())
  const stop = (ids: string[]) => {
    setStopping((s) => new Set([...s, ...ids]))
    for (const id of ids) void act.onStop(id).catch(() => setStopping((s) => (s.delete(id), new Set(s))))
  }
  return (
    <div className="jobs-pop hl-pop" role="dialog" aria-label={tr('Background helpers')} data-testid="helpers-pop">
      <div className="jobs-pop-head">
        <span className="jobs-pop-title">{tr('Background helpers')}</span>
        <span className="jobs-pop-sub">{helpersSub(helpers)}</span>
        <span className="grow" />
        {running.length > 1 && (
          <button className="queue-btn" onClick={() => stop(running.map((h) => h.id))}>
            <Square size={11} /> {tr('Stop all')}
          </button>
        )}
        <button className="icon-btn sm" onClick={onClose} aria-label={tr('Close')}>
          <X size={14} />
        </button>
      </div>
      <ol className="hl-list">
        {sorted.map((h) => (
          <HelperCard key={h.id} h={h} now={now} approvals={helperApprovals(items, h)} stopping={stopping.has(h.id) && h.status === 'running'} {...act} onStop={() => stop([h.id])} />
        ))}
      </ol>
      {act.autoContinue !== undefined && act.onAutoContinue && (
        <div className={`hl-auto ${act.autoContinue ? 'on' : ''}`} data-testid="helpers-auto">
          <RotateCw size={13} className="hl-auto-ic" />
          <div className="hl-auto-main">
            <div className="hl-auto-title">{tr('Continue when helpers finish')}</div>
            <div className="faint xsmall">{autoContinueNote(act.autoContinue)}</div>
          </div>
          <button className={`switch ${act.autoContinue ? 'on' : ''}`} role="switch" aria-checked={act.autoContinue} aria-label={tr('Continue when helpers finish')} onClick={() => act.onAutoContinue!(!act.autoContinue)}>
            <span className="knob" />
          </button>
        </div>
      )}
    </div>
  )
}

/** BL-115c slice 3: the slim line where the chat picked up finished helpers' reports on its own (or didn't). */
export function AutoContinueLine({ item }: { item: { helpers: string[]; skipped?: 'limit' | 'spend' } }) {
  const line = autoContinueLine(item)
  return (
    <div className={`auto-line ${line.tone}`} data-testid="auto-continue-line">
      {line.tone === 'auto' ? <RotateCw size={12} /> : <Hand size={12} />}
      <span>{line.text}</span>
    </div>
  )
}

export function HelperCard({ h, now, approvals, stopping, onStop, onSteer, onAnswer, onOpen, onUseReport }: { h: HelperInfo; now: number; approvals: ToolItem[]; stopping: boolean; onStop(): void } & Omit<HelperActions, 'onStop'>) {
  const state = helperState(h, approvals.length)
  const live = h.status === 'running'
  const [full, setFull] = useState(false)
  const [steer, setSteer] = useState('')
  const [sent, setSent] = useState<string | undefined>()
  const [steerErr, setSteerErr] = useState<string | undefined>()
  const [copied, setCopied] = useState(false)
  const shown = helperShownReport(h)
  const report = shown ? localizeReport(shown, roleName) : ''
  const preview = report ? reportPreview(report) : undefined
  const activity = live ? helperActivity(h.activity) : undefined
  const send = () => {
    const text = steer.trim()
    if (!text) return
    setSteerErr(undefined)
    void onSteer(h.id, text).then(
      () => (setSent(text), setSteer('')),
      (e: any) => setSteerErr(e?.message ?? String(e)),
    )
  }
  const statusLabel = STATE_LABEL[state]
  const endNote = helperEndNote(h)
  const unreadTag = helperUnreadTag(h)
  return (
    <li className={`hl-card ${h.status} ${state}`} data-testid={`helper-${h.id}`}>
      <div className="hl-top">
        <RoleBadge role={h.role} state={state} size={28} />
        <div className="hl-head">
          <div className="hl-title-row">
            <span className="hl-title" title={h.description}>
              {h.description || roleName(h.role)}
            </span>
            <span className="hl-id mono">{h.id}</span>
          </div>
          <div className="hl-sub">
            <span className="hl-role">{tr('{role} agent', { role: roleName(h.role) })}</span>
            {activity ? (
              <span className="hl-activity">
                {state === 'awaiting' ? <Hand size={11} /> : <Spinner />} {activity}
              </span>
            ) : null}
          </div>
        </div>
        <div className="hl-side">
          <span className={`ag-state ${state}`}>{statusLabel}</span>
          <span className="hl-time mono">{helperElapsed(h, now)}</span>
        </div>
      </div>
      <div className="hl-facts">
        {helperFacts(h).map((f) => (
          <span key={f}>{f}</span>
        ))}
      </div>
      {approvals.map((c) => (
        <HelperApprovalRow key={c.id} item={c} onAnswer={onAnswer} />
      ))}
      {endNote && (
        <div className={`hl-endnote ${endNote.tone}`} data-testid={`helper-endnote-${h.id}`}>
          {endNote.tone === 'warn' ? <Power size={12} aria-hidden /> : <History size={12} aria-hidden />}
          <span>{endNote.text}</span>
        </div>
      )}
      {h.status === 'failed' && h.error && <div className="hl-error">{h.error}</div>}
      {preview && (
        <div className={`hl-report ${full ? 'full' : ''}`}>
          <div className="hl-report-label">
            {tr('Report')}
            {unreadTag && (
              <span className="hl-unread" title={unreadTag.title} data-testid={`helper-unread-${h.id}`}>
                {unreadTag.text}
              </span>
            )}
          </div>
          <div className="hl-report-body">
            <Md text={full ? report : preview.text} />
          </div>
          {preview.more && (
            <button className="hl-more" onClick={() => setFull(!full)} aria-expanded={full}>
              <ChevronDown size={12} className={full ? 'flip' : ''} /> {full ? tr('Show less') : tr('Show the full report')}
            </button>
          )}
        </div>
      )}
      {live && (
        <form
          className="hl-steer"
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
        >
          <CornerDownLeft size={12} className="hl-steer-icon" aria-hidden />
          <input
            value={steer}
            onChange={(e) => setSteer(e.target.value)}
            placeholder={tr('Steer {id}: new facts, a narrower goal, “wrap up now”…', { id: h.id })}
            aria-label={tr('Message to {id}', { id: h.id })}
          />
          <button type="submit" className="icon-btn sm" disabled={!steer.trim()} aria-label={tr('Send to {id}', { id: h.id })}>
            <Send size={13} />
          </button>
        </form>
      )}
      {live && sent && (
        <div className="hl-steer-sent">
          <Check size={11} /> {tr('Sent “{text}” · it reads it before its next step', { text: sent.length > 60 ? sent.slice(0, 59) + '…' : sent })}
        </div>
      )}
      {steerErr && <div className="hl-error">{steerErr}</div>}
      <div className="hl-actions">
        <button className="queue-btn" onClick={() => onOpen(h.agentId)} title={tr("Open this sub-agent's transcript in the side panel")}>
          <PanelRightOpen size={11} /> {tr('Transcript')}
        </button>
        {report && (
          <button
            className="queue-btn"
            onClick={() => void navigator.clipboard?.writeText(report).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)), () => {})}
          >
            {copied ? <Check size={11} /> : <Copy size={11} />} {copied ? tr('Copied') : tr('Copy report')}
          </button>
        )}
        {report && onUseReport && (
          <button className="queue-btn" onClick={() => onUseReport(report)} title={tr('Quote the report in the message box')}>
            <CornerDownLeft size={11} /> {tr('Quote in message')}
          </button>
        )}
        <span className="grow" />
        {live && (
          <button className="queue-btn hl-stop job-kill" onClick={onStop} disabled={stopping} title={tr('Stop {id}; its partial report goes back to the agent', { id: h.id })}>
            <Square size={11} /> {stopping ? tr('Stopping…') : tr('Stop')}
          </button>
        )}
      </div>
    </li>
  )
}

/** BL-225: one approval row in a helper card — guarded against a fast second press like the chat card (BL-220) */
export function HelperApprovalRow({ item, onAnswer }: { item: ToolItem; onAnswer: HelperActions['onAnswer'] }) {
  const l = approvalLine(item)
  const p = useApprovalPress()
  return (
    <div className={`hl-approval${pressClass(p)}`} role="group" aria-label={tr('Waiting for your approval')} data-testid="helper-approval">
      <PressGuardBits p={p} />
      <Hand size={13} className="hl-approval-icon" />
      <span className="hl-approval-text">
        {tr('Wants to run')} <b>{l.tool}</b>
        {l.target && <code className="mono">{l.target}</code>}
      </span>
      <span className="grow" />
      <button className="btn sm" disabled={!!p.sent} onClick={() => p.press('deny', () => onAnswer(item, 'deny'))}>
        {pressLabel(p, 'deny', tr('Deny'))}
      </button>
      <button className="btn sm primary" disabled={!!p.sent} onClick={() => p.press('approve', () => onAnswer(item, 'approve'))}>
        {!p.sent && <Check size={12} />} {pressLabel(p, 'approve', tr('Allow'))}
      </button>
    </div>
  )
}
