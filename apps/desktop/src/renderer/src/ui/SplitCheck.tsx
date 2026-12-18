import { useEffect, useRef, useState } from 'react'
import type { SplitCheck, SplitCheckEvent, SplitCheckStatus } from '@ode/server'
import type { SplitTaskState } from '@ode/core'
import { ArrowUpRight, Check, CircleAlert, FlaskConical, GitMerge, History, RefreshCcw, ShieldCheck, Square, X } from 'lucide-react'
import { t } from '../i18n'
import { useLocale } from '../i18n/react'
import { maskCommand, maskOutput, maskText } from '../lib/mask'
import { candidateReport } from '../lib/visual-folds'
import { useSplitChecks } from './SplitChecksContext'
import { CopyButton } from './Code'
import { VisualReceipt } from './VisualReceipt'
import './split-check.css'

const labels: Record<SplitCheckStatus, string> = {
  preparing: 'Preparing isolated checkout', conflict: 'Merge conflict', coordinating: 'Coordinating changes',
  repairing: 'Repair in progress', awaiting_tool: 'Review tool request', awaiting_test: 'Allow test run?',
  testing: 'Running independent tests', retesting: 'Retesting changes', passed: 'Verification passed',
  failed: 'Verification failed', stopped: 'Verification stopped', error: 'Could not verify', merging: 'Applying verified changes',
  merged: 'Verified and merged', stale: 'Verification expired',
}

const conflictMessage = 'Resolve the conflicting files on the isolated candidate before testing.'
// Only translate known diagnostics. Test logs, diffs and agent replies keep
// their original text, including when they resemble a UI label.
const diagnostics = new Set([
  'This operation was aborted',
  'Verification stopped.',
  'Test command not approved.',
  'Verify original upstream branches before their handoffs.',
  'The verified checkout or branch tips changed. Verify again.',
  'Verification is no longer current. Verify the selected branches again.',
  'A clean target branch with no pending Git operation is required.',
  'The isolated checkout changed during verification.',
  'This conflict requires manual review.',
  'Binary conflict requires manual review.',
  'The proposed repair needs manual review of tests, tooling or unsupported files.',
  'The repair left a conflict untouched.',
  'The repair touched files outside its assigned sources.',
  'The repair produced no source changes.',
  'The repair left conflict markers.',
  'The test checkout moved.',
  'The parent session changed.',
  'Plan mode cannot run tests.',
  'The built-in Bash tool is not available for this session.',
  'Sandbox policy changed. Verify the candidate again.',
  'No test script in the candidate package.json.',
  'No passing tests could be confirmed. Check the test command and its summary.',
  'This repair needs manual review. No eligible source files are available.',
  'The selected role does not allow the required file operations.',
  'The selected author model is no longer available.',
  'Could not open the assigned repair session.',
  'The assigned owner made no successful source edit.',
  'The coordinator did not select a valid owner and repair plan.',
])

export function checkIssue(value: string) {
  const manifest = /^Missing project manifest in the candidate checkout: (package\.json|Cargo\.toml|go\.mod)$/.exec(value)
  if (manifest) return t('Missing project manifest in the candidate checkout: {file}', { file: manifest[1]! })
  const [first, ...lines] = value.split('\n')
  if (first && diagnostics.has(first)) return maskOutput([t(first), ...lines].join('\n'))
  return maskOutput(value)
}

function eventLabel(event: SplitCheckEvent) {
  if (event.exitCode != null && event.status === 'testing') return t('Test result')
  if (event.exitCode != null && event.status === 'retesting') return t('Retest result')
  return t(labels[event.status])
}

function transcriptLabel(status: SplitCheckStatus) {
  return status === 'coordinating' ? t('Coordination transcript') : t('Repair transcript')
}

/** The signature covers both the branch set and its integration order. A single
 * branch receipt can never stand in for a combined verification (or vice versa). */
export function sameBranches(a: readonly string[], b: readonly string[]) {
  return a.length > 0 && a.length === b.length && a.every((v, i) => v === b[i])
}

export function appliesTo(branches: string[], pending: string[]) {
  return branches.length === 1 ? pending.includes(branches[0]!) : sameBranches(branches, pending)
}

export function canApply(check: SplitCheck | undefined, pending: string[]): check is SplitCheck {
  return !!check && !check.active && check.status === 'passed' && !!check.candidate &&
    check.exitCode === 0 && (!check.visual || candidateReport(check)?.passed === true) &&
    appliesTo(check.branches, pending)
}

export function VerifyButton({ all, disabled, onClick, ready }: {
  all?: boolean; disabled: boolean; onClick?: () => void; ready?: boolean
}) {
  // A legacy renderer or a disconnected client cannot issue a merge.
  if (!onClick) return <button className="split-btn" type="button" data-testid={all ? 'split-merge-all' : 'split-merge'} disabled
    title={t('Independent verification required')}>{all ? t('Merge all in order') : t('Merge')}</button>
  return <button className={'split-btn sc-verify' + (all && !ready ? ' primary' : '')} type="button"
    data-testid={all ? 'split-verify-all' : 'split-verify'} disabled={disabled} onClick={onClick}>
    {ready ? <ShieldCheck size={14} /> : <FlaskConical size={14} />}
    {ready ? t('View verification') : all ? t('Verify together') : t('Verify task')}
  </button>
}

interface Props {
  toolId: string
  branches: string[]
  tasks: SplitTaskState[]
  visualPlan?: import('@ode/core').VisualSpec
  receipt?: SplitCheck
  focus: number
  busy: boolean
  blocked?: string
  ready: boolean
  onCancel(): void
  onStarting(value: boolean): void
  onMerge(check: SplitCheck): void
}

export function SplitCheckPanel({ toolId, branches, tasks, visualPlan, receipt: row, focus, busy, blocked, ready, onCancel, onStarting, onMerge }: Props) {
  const hub = useSplitChecks()
  const { locale } = useLocale()
  const root = useRef<HTMLElement>(null)
  const acting = useRef(false)
  const [pending, setPending] = useState(false)
  const [actionError, setActionError] = useState('')
  const [draftFor, edit] = useState<string>()
  const [command, setCommand] = useState(row?.command ?? 'node --test')
  const [repairs, setRepairs] = useState(0)
  const draft = !row || (!row.active && draftFor === row.id)
  const disabled = !!(pending || !hub || hub.loading || hub.offline)
  useEffect(() => {
    if (!focus) return
    root.current?.scrollIntoView?.({ block: 'nearest' })
    root.current?.focus({ preventScroll: true })
  }, [focus])
  useEffect(() => { setActionError('') }, [row?.id, row?.approvalId])
  if (!hub) return null
  const chosen = hub.commands.includes(command) ? command : hub.commands[0]
  const apply = async (act: () => Promise<void>, launching = false) => {
    if (disabled || acting.current) return
    acting.current = true
    setPending(true)
    if (launching) onStarting(true)
    setActionError('')
    try { await act() }
    catch (e) {
      const err = e as { status?: number; message?: string }
      setActionError(err.status === 409 && !diagnostics.has(err.message ?? '') ? t('Verification changed. Refresh and check again.')
        : checkIssue(err.message || t('Could not verify')))
      hub.refresh()
    } finally {
      acting.current = false
      setPending(false)
      if (launching) onStarting(false)
    }
  }
  const launch = () => {
    if (!chosen || busy || blocked) return
    void apply(() => hub.start({ toolCallId: toolId, branches, command: chosen, maxRepairs: repairs }), true)
  }
  const close = () => {
    if (pending) return
    if (row && draft) edit(undefined)
    else onCancel()
  }
  const title = (branch: string) => maskText(tasks.find(task => task.branch === branch)?.description ?? branch)
  const scope = branches.map(title).join('  ·  ')
  const status = draft ? 'draft' : row.status
  const success = status === 'passed' || status === 'merged'
  const attention = status === 'awaiting_test' || status === 'awaiting_tool'
  const failed = status === 'failed' || status === 'error' || status === 'conflict'
  const output = row?.output === conflictMessage ? '' : row?.output
  const previousOutput = row?.active && row.repairs > 0 && status !== 'merging'
  const aborted = row?.status === 'stopped' && row.error === 'This operation was aborted'
  const Icon = success ? ShieldCheck : attention || failed ? CircleAlert : FlaskConical
  return <section ref={root} tabIndex={-1} className="sc-panel" aria-label={t('Independent verification')}
    data-testid="split-check" data-status={status} data-check-id={row?.id} data-live={!!row?.active && !attention}
    onKeyDown={e => {
      if (!draft || e.key !== 'Escape' || e.nativeEvent.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }}>
    <div className="sc-head">
      <span className="sc-mark"><Icon size={16} aria-hidden /></span>
      <strong role="status">{draft ? t('Independent verification') : t(labels[row.status])}</strong>
      {!draft && row.repairs > 0 && <span className="sc-count">{t('Repairs {n}/{max}', { n: row.repairs, max: row.maxRepairs })}</span>}
      {draft && <button className="icon-btn sm" type="button" data-testid="split-check-cancel" disabled={pending}
        aria-label={t('Cancel')} onClick={close}><X size={15} /></button>}
    </div>
    <div className="sc-scope" title={branches.join('\n')}>{scope}</div>
    <VisualReceipt check={draft ? undefined : row} plan={visualPlan ?? row?.visual} />
    {draft ? <>
      <div className="sc-form">
        <label>{t('Test command')}
          <select data-testid="split-check-command" value={chosen ?? ''} disabled={disabled || !chosen}
            onChange={e => setCommand(e.target.value)}>
            {hub.commands.map(c => <option key={c} value={c}>{maskCommand(c)}</option>)}
          </select>
        </label>
        <label>{t('Automatic repairs')}
          <select data-testid="split-check-repairs" value={repairs} disabled={disabled} onChange={e => setRepairs(Number(e.target.value))}>
            <option value="0">{t('Off')}</option>
            <option value="1">{t('Up to one attempt')}</option>
            <option value="2">{t('Up to two attempts')}</option>
          </select>
        </label>
        <button className="split-btn primary" type="button" data-testid="split-check-start"
          disabled={!!(disabled || busy || blocked || !chosen)} onClick={launch}>{t('Start verification')}</button>
      </div>
      <p className="sc-note">{blocked || (!chosen ? t('No test commands available') : repairs
        ? t('On conflict or test failure, agents can edit the isolated copy. Each test run requires approval.')
        : t('Prepare an isolated copy. You approve the test command and decide whether to merge.'))}</p>
    </> : <>
      <div className="sc-command">
        <code>{maskCommand(row.command)}</code>
        {row.exitCode != null && <span className="sc-exit" data-failed={row.exitCode !== 0}>{t('Exit code {n}', { n: row.exitCode })}</span>}
        {row.candidate && <code className="sc-hash" title={row.candidate}>{row.candidate.slice(0, 9)}</code>}
      </div>
      {!!row.files.length && <div className="sc-files" data-testid="split-check-files">
        {row.files.map(file => <code key={file}>{maskText(file)}</code>)}
      </div>}
      {row.error && !aborted && <p role="alert" className="sc-problem">{checkIssue(row.error)}</p>}
      {!row.active && status === 'conflict' && !row.error && <p className="sc-note">
        {t('Resolve conflicts before testing. Try automatic repairs or review the files manually.')}
      </p>}
      {row.recoveryPath && <div className="sc-path"><span>{t('Worktree path')}</span><code>{maskText(row.recoveryPath)}</code>
        {typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function' &&
          <CopyButton text={row.recoveryPath} label={t('Copy worktree path')} />}</div>}
      {row.diff && <details key={row.candidate ?? row.id} className="sc-fold" data-testid="split-check-diff">
        <summary>{t('Changes under review')}</summary><pre>{maskOutput(row.diff)}</pre>
        {row.diff.length >= 12000 && <p className="sc-note">{t('Diff preview truncated. Review the full changes before running this command.')}</p>}
      </details>}
      {output && <details className="sc-fold" data-testid="split-check-output">
        <summary>{previousOutput ? t('Previous test output') : t('Test output')}</summary>
        <pre>{row.exitCode === null && !previousOutput ? checkIssue(output) : maskOutput(output)}</pre>
      </details>}
      {!!row.events.length && <details className="sc-fold" data-testid="split-check-events">
        <summary><History size={12} />{t('Verification history')} · {row.events.length}</summary>
        <ol className="sc-history">{row.events.map((e, i) => (
          <li key={i}>
            <time>{new Date(e.at).toLocaleTimeString(locale, { hour12: false })}</time>
            <div><b>{eventLabel(e)}</b>
              {e.attempt > 0 && <span> · {t('Attempt {n}', { n: e.attempt })}</span>}
              {e.exitCode != null && <span> · {t('Exit code {n}', { n: e.exitCode })}</span>}
              {e.branch && <span> · {title(e.branch)}</span>}
              {e.files?.length ? <p>{e.files.map(maskText).join(' · ')}</p> : null}
              {e.childSessionId && row.events.findIndex(event => event.childSessionId === e.childSessionId) === i &&
                <button className="sc-open" type="button" disabled={disabled} data-testid="split-check-event-child"
                  onClick={() => hub.openChild({ ...row, childSessionId: e.childSessionId })}>
                  {transcriptLabel(e.status)}<ArrowUpRight size={12} />
                </button>}
              {e.message && (e.status === 'testing' || e.status === 'retesting'
                ? <details><summary>{t('Test output')}</summary><pre>{maskOutput(e.message)}</pre></details>
                : <p>{e.status === 'error' || e.status === 'stopped' || e.status === 'conflict'
                  ? checkIssue(e.message) : maskOutput(e.message)}</p>)}
            </div>
          </li>
        ))}</ol>
      </details>}
      {status === 'awaiting_test' && <p className="sc-note">{t('Tests run project code and may access this computer. Check the changes and command before allowing this run.')}</p>}
      {status === 'stale' && <p className="sc-note">{t('Verify the selected changes again before merging.')}</p>}
      {status !== 'merged' && <div className="sc-actions">
        {row.childSessionId && <button className={'split-btn' + (status === 'awaiting_tool' ? ' primary' : '')}
          type="button" disabled={disabled} data-testid="split-check-child" onClick={() => hub.openChild(row)}>
          {status === 'awaiting_tool' ? t('Review tool request') : transcriptLabel(row.status)}<ArrowUpRight size={13} /></button>}
        {row.active && status !== 'merging' && status !== 'awaiting_test' && <button className="split-btn" type="button"
          data-testid="split-check-stop" disabled={disabled} onClick={() => void apply(() => hub.stop(row))}>
          <Square size={11} />{t('Stop verification')}</button>}
        {row.active && status === 'awaiting_test' && <>
          <button className="split-btn" type="button" data-testid="split-check-deny" disabled={disabled || !row.approvalId}
            onClick={() => void apply(() => hub.answer(row, false))}>{t('Deny')}</button>
          <button className="split-btn primary" type="button" data-testid="split-check-approve"
            disabled={disabled || !row.approvalId || (!!row.visual?.vision && !row.visualModel)}
            onClick={() => void apply(() => hub.answer(row, true))}><Check size={13} />{t('Allow once')}</button>
        </>}
        {!row.active && <button className="split-btn" type="button" disabled={!!(disabled || busy || blocked)}
          data-testid="split-check-again" onClick={() => edit(row.id)}><RefreshCcw size={12} />{t('Verify again')}</button>}
        {ready && status === 'passed' && <button className="split-btn primary" type="button" disabled={disabled || busy || !!blocked}
          data-testid={branches.length > 1 ? 'split-merge-all' : 'split-merge'} onClick={() => onMerge(row)}>
          <GitMerge size={13} />{branches.length > 1 ? t('Merge verified branches') : t('Merge verified changes')}</button>}
      </div>}
    </>}
    {actionError && <p className="sc-problem" role="alert">{actionError}</p>}
  </section>
}
