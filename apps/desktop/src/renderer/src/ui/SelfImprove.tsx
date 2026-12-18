// Settings → Self-improvement: `ode optimize` (one skill or role file, GEPA-style) and harness evolution (a local
// git repository of skills, edited in small steps). Every run shows its estimate first and needs a click to start;
// results only take effect when you approve (optimize) or adopt (evolve) them, and both can be undone.
import type { AgentClient } from '@ode/client'
import { parseUnifiedDiff } from '@ode/client'
import type { EstimateResponse, EvalSetSummary, EvolveResponse, OptimizeRun, OptimizeRunSummary, SelfImproveResponse } from '@ode/server'
import { Check, CircleAlert, FlaskConical, Play, RotateCcw, Square, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { t } from '../i18n'
import { serverError } from '../lib/core-text'
import { editDiff } from '../lib/file-edit'
import { estimateLines, EVALSET_NAME_RE, evolveStateText, parseTasksText, pctText, runActions, runResult, runStatusLabel, selfImproveError, type SelfImproveTab, usdText, verdictLabel } from '../lib/selfimprove'
import { Diff } from './Diff'
import { Row, Switch } from './SecuritySettings'
import { Spinner } from './Tool'
import './security.css'
import './self-improve.css'

const errText = (e: any) => selfImproveError(e?.message ?? String(e), serverError)
const localTime = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

type Pending = { kind: 'optimize' | 'evolve'; estimate: EstimateResponse; start(): Promise<void> }

export function SelfImprovePage({ client, cwd, tab: tab0 = 'optimize', target: target0, onClose }: { client: AgentClient; cwd?: string; tab?: SelfImproveTab; target?: string; onClose(): void }) {
  const [tab, setTab] = useState<SelfImproveTab>(tab0)
  const [data, setData] = useState<SelfImproveResponse>()
  const [runs, setRuns] = useState<OptimizeRunSummary[]>([])
  const [evo, setEvo] = useState<EvolveResponse>()
  const [error, setError] = useState<string>()
  const [note, setNote] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Pending>()

  const load = useCallback(async () => {
    try {
      const [s, r, e] = await Promise.all([client.selfImprove(), client.optimizeRuns(), client.evolve()])
      setData(s)
      setRuns(r.runs)
      setEvo(e)
    } catch (e) {
      setError(errText(e))
    }
  }, [client])
  useEffect(() => void load(), [load])
  // the server's own flags are the truth: a run that just started may not have written its status yet
  const running = !!data?.optimize.running || !!data?.evolve.running || runs.some((r) => r.status === 'running') || evo?.status?.state === 'running'
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => void load(), 1500)
    return () => clearInterval(id)
  }, [running, load])
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && (pending ? setPending(undefined) : onClose())
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose, pending])
  useEffect(() => {
    if (!note) return
    const id = setTimeout(() => setNote(undefined), 3500)
    return () => clearTimeout(id)
  }, [note])

  const act = async (f: () => Promise<unknown>, done?: string) => {
    setBusy(true)
    setError(undefined)
    try {
      await f()
      if (done) setNote(done)
      await load()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const tabs: Array<[SelfImproveTab, string]> = [
    ['optimize', t('Optimize a skill or role')],
    ['evolve', t('Harness evolution (experimental)')],
    ['evalsets', t('Evaluation sets')],
  ]
  return (
    <div className="overlay ext-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ext-page sec-page si-page pop-in" role="dialog" aria-label={t('Self-improvement')} aria-modal="true" data-testid="self-improve-page">
        <header className="ext-head">
          <div className="ext-title">
            <span className="ext-title-icon">
              <FlaskConical size={16} />
            </span>
            <div>
              <h2>{t('Self-improvement')}</h2>
              <div className="faint xsmall">{t('Try changes to skills, roles and the harness on your own evaluation tasks. Each task runs in a throwaway copy of the project with the network off. You see the cost before a run, and nothing changes until you approve it.')}</div>
            </div>
          </div>
          <span className="grow" />
          <button className="icon-btn sm" onClick={onClose} title={t('Close (Esc)')} aria-label={t('Close self-improvement')}>
            <X size={15} />
          </button>
        </header>
        <div className="si-tabs" role="tablist">
          {tabs.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={`sec-chip${tab === id ? ' on' : ''}`} onClick={() => setTab(id)} data-testid={`si-tab-${id}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="rm-body sec-body" aria-live="polite">
          {note && (
            <div className="ext-note" role="status">
              <Check size={13} /> {note}
            </div>
          )}
          {error && (
            <div className="ag-error" role="alert">
              <CircleAlert size={13} /> {error}
            </div>
          )}
          {!data && !error && (
            <div className="panel-empty">
              <Spinner /> {t('Loading…')}
            </div>
          )}
          {data && !data.encrypted && (
            <div className="sec-status tone-warn" data-testid="si-no-encryption">
              <CircleAlert size={16} className="sec-status-icon" />
              <div className="small">{t('Local data encryption is off. Evaluation sets and results are only stored encrypted, so turn it on in Security & privacy first.')}</div>
            </div>
          )}
          {data && tab === 'optimize' && <OptimizeTab client={client} data={data} runs={runs} cwd={cwd} target0={target0} busy={busy} act={act} onError={setError} onPending={setPending} />}
          {data && tab === 'evolve' && evo && <EvolveTab client={client} data={data} evo={evo} cwd={cwd} busy={busy} act={act} onError={setError} onPending={setPending} />}
          {data && tab === 'evalsets' && <EvalSetsTab client={client} sets={data.evalsets} busy={busy} act={act} />}
        </div>
        {pending && <EstimateDialog p={pending} onCancel={() => setPending(undefined)} onStart={() => void act(async () => (await pending.start(), setPending(undefined)), t('Started'))} busy={busy} />}
      </div>
    </div>
  )
}

function EstimateDialog({ p, onCancel, onStart, busy }: { p: Pending; onCancel(): void; onStart(): void; busy: boolean }) {
  const over = p.estimate.estimate.overBudget
  return (
    <div className="si-dialog-back" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="si-dialog pop-in" role="alertdialog" aria-label={t('Before you start')} data-testid="si-estimate">
        <h3>{p.kind === 'optimize' ? t('Start this optimize run?') : t('Start this evolution run?')}</h3>
        <ul className="small">
          {estimateLines(p.estimate).map((l, i, all) => (
            <li key={l} className={over && i === all.length - 1 ? 'sec-warn' : undefined}>
              {l}
            </li>
          ))}
        </ul>
        {p.estimate.target && <div className="faint xsmall">{t('If you approve the result, it is written to {file}.', { file: p.estimate.target.file })}</div>}
        {p.kind === 'evolve' && <div className="faint xsmall">{t('Works only in the local repository ~/.ode/harness-evolve. Nothing is used until you adopt it.')}</div>}
        <div className="si-dialog-buttons">
          <button className="btn ghost" onClick={onCancel}>
            {t('Cancel')}
          </button>
          <button className="btn primary" disabled={busy || over} onClick={onStart} data-testid="si-start">
            <Play size={13} /> {t('Start')}
          </button>
        </div>
      </div>
    </div>
  )
}

function Budget({ value, label, disabled, onSave, step = 0.5, min = 0.01, testid }: { value: number; label: string; disabled?: boolean; onSave(v: number): void; step?: number; min?: number; testid?: string }) {
  const [v, setV] = useState(String(value))
  useEffect(() => setV(String(value)), [value])
  return (
    <input
      className="field si-num"
      type="number"
      min={min}
      step={step}
      value={v}
      aria-label={label}
      disabled={disabled}
      data-testid={testid}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => Number(v) !== value && Number(v) >= min && onSave(Number(v))}
    />
  )
}

type TabProps = { client: AgentClient; data: SelfImproveResponse; cwd?: string; busy: boolean; act(f: () => Promise<unknown>, done?: string): Promise<void>; onError(e?: string): void; onPending(p: Pending): void }

function SetPicker({ sets, value, onChange }: { sets: EvalSetSummary[]; value: string; onChange(v: string): void }) {
  return (
    <select className="field" value={value} onChange={(e) => onChange(e.target.value)} aria-label={t('Evaluation set')} data-testid="si-evalset">
      {!sets.length && <option value="">{t('No evaluation sets yet')}</option>}
      {sets.map((s) => (
        <option key={s.name} value={s.name}>
          {t('{name} ({n} tasks)', { name: s.name, n: s.tasks })}
        </option>
      ))}
    </select>
  )
}

function OptimizeTab({ client, data, runs, cwd, target0, busy, act, onError, onPending }: TabProps & { runs: OptimizeRunSummary[]; target0?: string }) {
  const o = data.optimize
  const [target, setTarget] = useState(target0 ?? '')
  const [set, setSet] = useState(data.evalsets[0]?.name ?? '')
  const [open, setOpen] = useState<string>()
  const body = { target: target.trim(), evalset: set, cwd: cwd ?? '' }
  const estimate = async () => {
    onError(undefined)
    try {
      const e = await client.estimateOptimize(body)
      onPending({ kind: 'optimize', estimate: e, start: async () => void (await client.startOptimize({ ...body, confirm: true })) })
    } catch (e) {
      onError(errText(e))
    }
  }
  return (
    <>
      <Row title={t('Optimize skills and roles')} sub={t('A GEPA-style search: the model reads how a skill or role did on your tasks and proposes a better text. The best one waits for your approval.')} locked={o.locked}>
        <Switch on={o.enabled} disabled={busy || !o.allowed} label={t('Optimize skills and roles')} onChange={(v) => void act(() => client.setSelfImprove({ optimize: { enabled: v } }), t('Saved'))} testid="si-optimize-enabled" />
      </Row>
      {!o.allowed && <div className="small sec-warn">{t('Your administrator does not allow this.')}</div>}
      <Row title={t('Budget per run (USD)')} sub={o.maxUsdCeiling !== undefined ? t('At most {max}, set by your administrator.', { max: usdText(o.maxUsdCeiling) }) : t('A run stops when it reaches the budget.')}>
        <Budget value={o.maxUsd} label={t('Budget per run (USD)')} disabled={busy || !o.enabled} onSave={(maxUsd) => void act(() => client.setSelfImprove({ optimize: { maxUsd } }), t('Saved'))} testid="si-optimize-budget" />
      </Row>
      <Row title={t('Evaluation chats per run')} sub={t('The main cost: each one is a full chat on one task.')}>
        <Budget value={o.maxMetricCalls} label={t('Evaluation chats per run')} step={1} min={1} disabled={busy || !o.enabled} onSave={(maxMetricCalls) => void act(() => client.setSelfImprove({ optimize: { maxMetricCalls } }), t('Saved'))} />
      </Row>

      <h3 className="rm-section faint xsmall">{t('New run')}</h3>
      <div className="si-form">
        <input className="field mono" value={target} placeholder="skill:code-review" aria-label={t('What to optimize')} onChange={(e) => setTarget(e.target.value)} data-testid="si-target" />
        <SetPicker sets={data.evalsets} value={set} onChange={setSet} />
        <button className="btn primary" disabled={busy || !o.enabled || !target.trim() || !set || !cwd || !!o.running} onClick={() => void estimate()} data-testid="si-optimize-estimate">
          {t('Estimate…')}
        </button>
      </div>
      <div className="faint xsmall">{cwd ? t('Tasks run against a throwaway worktree of {cwd}.', { cwd }) : t('Open a chat in a project folder (a git repository) first.')}</div>

      <h3 className="rm-section faint xsmall">{t('Run history')}</h3>
      {!runs.length && <div className="faint small">{t('No runs yet.')}</div>}
      {runs.map((r) => (
        <div className="si-run" key={r.id} data-testid="si-run">
          <div className="sec-row">
            <div className="sec-row-text">
              <div className="sec-row-title">
                <span className="mono">
                  {r.target.kind}:{r.target.name}
                </span>
                <span className={`si-badge st-${r.status}`}>{runStatusLabel(r.status)}</span>
              </div>
              <div className="faint xsmall">
                {localTime(r.createdAt)} · {r.evalset} · {r.model} · {t('{calls} chats, {usd}', { calls: r.spent.calls, usd: usdText(r.spent.usd) })}
                {r.progress && r.status === 'running' ? ` · ${r.progress}` : ''}
              </div>
              {runResult(r) && <div className="small">{runResult(r)}</div>}
              {r.error && <div className="small sec-warn">{errText({ message: r.error })}</div>}
            </div>
            <div className="si-actions">
              {r.bestMean !== undefined && (
                <button className="btn ghost sm" onClick={() => setOpen(open === r.id ? undefined : r.id)}>
                  {open === r.id ? t('Hide changes') : t('Show changes')}
                </button>
              )}
              {runActions(r).map((a) =>
                a === 'stop' ? (
                  <button key={a} className="btn ghost sm" disabled={busy} onClick={() => void act(() => client.optimizeOp(r.id, 'stop'))}>
                    <Square size={12} /> {t('Stop')}
                  </button>
                ) : a === 'approve' || a === 'force' ? (
                  <button key={a} className="btn primary sm" disabled={busy} data-testid="si-approve" onClick={() => void act(() => client.optimizeOp(r.id, 'approve', a === 'force' ? { force: true } : {}), t('Applied. You can roll it back here.'))}>
                    <Check size={12} /> {a === 'force' ? t('Apply anyway') : t('Approve')}
                  </button>
                ) : a === 'reject' ? (
                  <button key={a} className="btn ghost sm" disabled={busy} onClick={() => void act(() => client.optimizeOp(r.id, 'reject'))}>
                    {t('Reject')}
                  </button>
                ) : (
                  <button key={a} className="btn ghost sm" disabled={busy} onClick={() => void act(() => client.optimizeOp(r.id, 'rollback'), t('Rolled back'))}>
                    <RotateCcw size={12} /> {t('Roll back')}
                  </button>
                ),
              )}
            </div>
          </div>
          {open === r.id && <RunDiff client={client} id={r.id} />}
        </div>
      ))}
    </>
  )
}

function RunDiff({ client, id }: { client: AgentClient; id: string }) {
  const [run, setRun] = useState<OptimizeRun>()
  useEffect(() => void client.optimizeRun(id).then(setRun, () => {}), [client, id])
  const lines = useMemo(() => (run?.bestText !== undefined ? editDiff(run.seedText, run.bestText).lines : undefined), [run])
  if (!lines) return <Spinner />
  return <Diff lines={lines} file={run?.file} mode="unified" />
}

function EvolveTab({ client, data, evo, cwd, busy, act, onError, onPending }: TabProps & { evo: EvolveResponse }) {
  const v = data.evolve
  const [set, setSet] = useState(data.evalsets[0]?.name ?? '')
  const [diff, setDiff] = useState<{ commit: string; text: string }>()
  const body = { evalset: set, cwd: cwd ?? '' }
  const estimate = async () => {
    onError(undefined)
    try {
      const e = await client.estimateEvolve(body)
      onPending({ kind: 'evolve', estimate: e, start: async () => void (await client.startEvolve({ ...body, confirm: true })) })
    } catch (e) {
      onError(errText(e))
    }
  }
  const showDiff = (commit: string) => void client.evolveDiff(commit).then((d) => setDiff({ commit, text: d.diff }), (e) => onError(errText(e)))
  const live = v.running || evo.status?.state === 'running'
  // a new run whose status file is not written yet still shows the last run's status: say it is starting
  const stale = v.running && evo.status?.state !== 'running'
  const inUse = evo.installed?.commit
  return (
    <>
      <Row title={t('Harness evolution')} sub={t('Experimental. Small edits to a separate harness plugin, each with a hypothesis, are tested offline; an edit is kept only when the gain is above the noise floor and worth its cost.')} locked={v.locked}>
        <Switch on={v.enabled} disabled={busy || !v.allowed} label={t('Harness evolution')} onChange={(x) => void act(() => client.setSelfImprove({ evolve: { enabled: x } }), t('Saved'))} testid="si-evolve-enabled" />
      </Row>
      {!v.allowed && <div className="small sec-warn">{t('Your administrator does not allow this.')}</div>}
      <Row title={t('Budget per run (USD)')} sub={v.maxUsdCeiling !== undefined ? t('At most {max}, set by your administrator.', { max: usdText(v.maxUsdCeiling) }) : t('A run stops when it reaches the budget.')}>
        <Budget value={v.maxUsd} label={t('Budget per run (USD)')} disabled={busy || !v.enabled} onSave={(maxUsd) => void act(() => client.setSelfImprove({ evolve: { maxUsd } }), t('Saved'))} />
      </Row>
      <Row title={t('Rounds per run')}>
        <Budget value={v.maxRounds} label={t('Rounds per run')} step={1} min={1} disabled={busy || !v.enabled} onSave={(maxRounds) => void act(() => client.setSelfImprove({ evolve: { maxRounds } }), t('Saved'))} />
      </Row>

      <h3 className="rm-section faint xsmall">{t('Run')}</h3>
      <div className={`sec-status tone-${live ? 'warn' : 'ok'}`} data-testid="si-evolve-status">
        <div className="small">
          {stale ? t('Starting…') : evolveStateText(evo.status)}
          {live && evo.status?.phase && <div className="faint xsmall">{evo.status.phase}</div>}
        </div>
        <span className="grow" />
        {live && (
          <button className="btn ghost sm" disabled={busy} onClick={() => void act(() => client.stopEvolve(), t('Stopping after the current step'))}>
            <Square size={12} /> {t('Stop')}
          </button>
        )}
      </div>
      <div className="si-form">
        <SetPicker sets={data.evalsets} value={set} onChange={setSet} />
        <button className="btn primary" disabled={busy || !v.enabled || !set || !cwd || live} onClick={() => void estimate()} data-testid="si-evolve-estimate">
          {t('Estimate…')}
        </button>
      </div>
      <div className="faint xsmall">{t('Repository: {dir}. It has no remote and is never pushed.', { dir: evo.repo })}</div>

      <h3 className="rm-section faint xsmall">{t('In use')}</h3>
      <div className="sec-row">
        <div className="sec-row-text small" data-testid="si-installed">
          {inUse ? t('ode-harness {version} ({commit}) is installed as a plugin.', { version: evo.installed?.version ?? '', commit: inUse.slice(0, 10) }) : t('Not adopted. New chats use only your usual skills.')}
        </div>
        {evo.adoptions.length > 0 && (
          <button className="btn ghost sm" disabled={busy || live} onClick={() => void act(() => client.revertHarness(), t('Switched back'))} data-testid="si-revert">
            <RotateCcw size={12} /> {t('Switch back')}
          </button>
        )}
      </div>

      <h3 className="rm-section faint xsmall">{t('Generations')}</h3>
      {!evo.generations.length && <div className="faint small">{t('Nothing has evolved yet.')}</div>}
      {evo.generations.map((g, i) => (
        <div key={g.commit}>
        <div className="sec-row" data-testid="si-generation">
          <div className="sec-row-text">
            <div className="small">
              <span className="mono">{g.commit.slice(0, 10)}</span> {g.subject}
              {inUse === g.commit && <span className="si-badge st-applied">{t('In use')}</span>}
            </div>
            <div className="faint xsmall">{localTime(g.at)}</div>
          </div>
          <div className="si-actions">
            {i < evo.generations.length - 1 && (
              <button className="btn ghost sm" onClick={() => (diff?.commit === g.commit ? setDiff(undefined) : showDiff(g.commit))}>
                {diff?.commit === g.commit ? t('Hide changes') : t('Show changes')}
              </button>
            )}
            {inUse !== g.commit && (
              <button className="btn ghost sm" disabled={busy || live} onClick={() => void act(() => client.adoptHarness(g.commit), t('Adopted. New chats use it.'))} data-testid="si-adopt">
                {t('Adopt')}
              </button>
            )}
            {i > 0 && (
              <button className="btn ghost sm" disabled={busy || live} title={t('Make this generation the newest again (later ones stay in history)')} onClick={() => void act(() => client.resetEvolve(g.commit), t('Saved'))}>
                {t('Go back here')}
              </button>
            )}
          </div>
        </div>
        {diff?.commit === g.commit && <Diff lines={parseUnifiedDiff(diff.text)} mode="unified" />}
        </div>
      ))}

      <h3 className="rm-section faint xsmall">{t('What was tried')}</h3>
      {!evo.history.length && <div className="faint small">{t('Nothing tried yet.')}</div>}
      <div className="si-history">
        {[...evo.history].reverse().slice(0, 50).map((h) => (
          <div className="si-hist-row small" key={`${h.run}-${h.candidate}`} data-testid="si-history">
            <span className={`si-badge ${h.verdict === 'accept' ? 'st-applied' : 'st-rejected'}`}>{verdictLabel(h.verdict)}</span>
            <span className="mono faint">{h.component}</span>
            <span className="grow">{h.hypothesis}</span>
            <span className="mono faint" title={t('Score change and cost change')}>
              ΔS {h.dS >= 0 ? '+' : ''}
              {pctText(h.dS)} · ΔC {h.dC >= 0 ? '+' : ''}
              {pctText(h.dC)}
            </span>
          </div>
        ))}
      </div>
    </>
  )
}

function EvalSetsTab({ client, sets, busy, act }: { client: AgentClient; sets: EvalSetSummary[]; busy: boolean; act(f: () => Promise<unknown>, done?: string): Promise<void> }) {
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const parsed = useMemo(() => (text.trim() ? parseTasksText(text) : undefined), [text])
  const bad = (parsed && 'error' in parsed ? parsed.error : undefined) ?? (name && !EVALSET_NAME_RE.test(name) ? t('Name the evaluation set with lowercase letters, digits and dashes.') : undefined)
  return (
    <>
      <div className="faint small">{t('Each task needs a normally completed chat and a successful check (for example pnpm test) to earn a point. Without a check the task stays unverified and earns zero points. Sets are stored encrypted and never leave this computer except as part of the chats they run.')}</div>
      {sets.map((s) => (
        <div className="sec-row" key={s.name} data-testid="si-evalset-row">
          <div className="sec-row-text">
            <div className="small mono">{s.name}</div>
            <div className="faint xsmall">
              {t('{n} tasks', { n: s.tasks })} · {localTime(s.updatedAt)}
              {s.error ? ` · ${errText({ message: s.error })}` : ''}
            </div>
          </div>
          <button className="icon-btn sm" disabled={busy} title={t('Delete')} aria-label={t('Delete {name}', { name: s.name })} onClick={() => void act(() => client.deleteEvalSet(s.name), t('Deleted'))}>
            <Trash2 size={13} />
          </button>
        </div>
      ))}
      <h3 className="rm-section faint xsmall">{t('New or replace')}</h3>
      <input className="field mono" value={name} placeholder="my-tasks" aria-label={t('Name')} onChange={(e) => setName(e.target.value.toLowerCase())} data-testid="si-evalset-name" />
      <textarea
        className="sec-textarea mono"
        rows={6}
        value={text}
        spellCheck={false}
        aria-label={t('Tasks')}
        placeholder={[t('One task per line, optionally followed by :: and a check command, for example:'), t('Add a --json flag to the list command :: pnpm test'), t('Or paste a JSON array.')].join('\n')}
        onChange={(e) => setText(e.target.value)}
        data-testid="si-evalset-text"
      />
      {bad && <div className="small sec-warn">{bad}</div>}
      <div>
        <button
          className="btn primary"
          disabled={busy || !name || !parsed || !!bad}
          onClick={() => void act(async () => (await client.saveEvalSet(name, parsed), setText(''), setName('')), t('Saved encrypted'))}
          data-testid="si-evalset-save"
        >
          {t('Save')}
        </button>
      </div>
    </>
  )
}
