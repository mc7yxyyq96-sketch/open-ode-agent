import { PLAN_MODE_LABEL, type GoalCheckState } from '@ode/client'
import type { GoalRecord, GoalRound, PlanExecuteMode, StartGoalBody } from '@ode/server'
import { ChevronDown, Circle, CircleCheck, CircleQuestionMark, CircleX, Loader2, Minus, Plus, RotateCcw, ShieldCheck, Target, Terminal, Wrench } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { checkHooks, goalCard, goalRequest, goalShort, GOAL_ROUNDS, pastGoalSummary, verdictLine, type CriterionView, type GoalDraft } from '../lib/goal'
import { modKey } from './hooks'
import { Kbd } from './Menu'
import { HookChips } from './HooksView'
import { maskText } from '../lib/mask'
import { t, tmap } from '../i18n'

// Goal mode: the start dialog, the goal card, round dividers and verdict rows.

const MODES: PlanExecuteMode[] = ['default', 'acceptEdits', 'auto']
const MODE_HINT: Record<PlanExecuteMode, string> = tmap({
  default: 'Asks before each edit and command',
  acceptEdits: 'Edits files freely, asks before commands',
  auto: 'Runs unattended (deny rules still apply)',
  fullAccess: 'No Approve prompts — only your deny rules block (Codex-style)',
})

function Evidence({ criterion }: { criterion: Pick<CriterionView, 'source' | 'evidence'> }) {
  const { source, evidence } = criterion
  return <>{maskText(evidence ?? '')}{source && <small className="goal-source">
    {source.kind === 'checks' ? t('Verified by check commands') : t('Source: {name} · {id}', { name: maskText(source.name), id: maskText(source.toolCallId) })}
  </small>}</>
}

function CritIcon({ s, size = 14 }: { s: CriterionView['status']; size?: number }) {
  if (s === 'pass') return <CircleCheck size={size} className="gl-ic ok" aria-label={t('passed')} />
  if (s === 'fail') return <CircleX size={size} className="gl-ic bad" aria-label={t('failed')} />
  if (s === 'unverified') return <CircleQuestionMark size={size} className="gl-ic warn" aria-label={t('unverified')} />
  return <Circle size={size} className="gl-ic muted" aria-label={t('not checked yet')} />
}

function CheckIcon({ s }: { s: 'pending' | 'running' | 'passed' | 'failed' }) {
  if (s === 'running') return <Loader2 size={13} className="gl-ic run spin" aria-label={t('running')} />
  if (s === 'passed') return <CircleCheck size={13} className="gl-ic ok" aria-label={t('passed')} />
  if (s === 'failed') return <CircleX size={13} className="gl-ic bad" aria-label={t('failed')} />
  return <Circle size={13} className="gl-ic muted" aria-label={t('not run yet')} />
}

/** The goal in the transcript: objective, the acceptance checklist with the latest verdict, checks and round pips. */
export function GoalCard({ goal, checks, onRunAgain, busy, past }: { goal: GoalRecord; checks?: GoalCheckState[]; onRunAgain?: () => void; busy: boolean; /** an earlier goal of the session: starts collapsed to its header */ past?: boolean }) {
  const v = goalCard(goal, past ? [] : checks)
  const [open, setOpen] = useState<number | null>(null)
  const [expanded, setExpanded] = useState(!past)
  // a goal replaced by a new one folds up (the card is the same element in a live session)
  useEffect(() => setExpanded(!past), [past])
  const body = expanded || !past
  return (
    <article className={`card goal-card tone-${v.tone} ${past ? 'past' : ''} ${past && !expanded ? 'collapsed' : ''}`} aria-label={`${past ? t('Earlier goal') : t('Goal')}: ${goalShort(goal)}`}>
      <header className="goal-head">
        <span className="goal-badge" aria-hidden>
          <Target size={15} />
        </span>
        <div className="goal-titles">
          <div className="goal-eyebrow">
            {past ? t('Earlier goal') : t('Goal')}
            <span className={`goal-status ${v.tone}`}>
              {v.running && <Loader2 size={11} className="spin" />}
              {v.label}
            </span>
            <span className="goal-mode">{t(PLAN_MODE_LABEL[goal.mode])}</span>
          </div>
          <h3 className="goal-objective">{goal.objective}</h3>
        </div>
        <div className="goal-rounds" aria-label={v.progress} title={v.progress}>
          <div className="goal-pips">
            {v.pips.map((p) => (
              <span key={p.round} className={`goal-pip ${p.state}`} title={t('Round {round}: {state}', { round: p.round, state: p.state === 'todo' ? t('not used') : t(p.state) })} />
            ))}
          </div>
          <span className="goal-progress">{v.progress}</span>
        </div>
        {past && (
          <button className="goal-more icon-btn xs" aria-expanded={expanded} title={expanded ? t('Hide details') : t('Show criteria and checks')} aria-label={expanded ? t('Hide details') : t('Show criteria and checks')} onClick={() => setExpanded((x) => !x)}>
            <ChevronDown size={14} className={`gc-caret ${expanded ? 'up' : ''}`} />
          </button>
        )}
      </header>
      {past && !expanded && <div className="goal-summary">{pastGoalSummary(goal)}</div>}
      {body && v.criteria.length > 0 && (
        <section className="goal-sec">
          <div className="goal-label">
            {t('Acceptance criteria')} <span className="goal-count">{v.passedCount}/{v.criteria.length}</span>
          </div>
          <ol className={`goal-crit ${goal.status === 'verifying' ? 'stale' : ''}`}>
            {v.criteria.map((c, i) => (
              <li key={i} className={`gc ${c.status}`}>
                <button className="gc-row" disabled={!c.evidence} aria-expanded={c.evidence ? open === i : undefined} onClick={() => setOpen(open === i ? null : i)}>
                  <CritIcon s={c.status} />
                  <span className="gc-text">{c.text}</span>
                  {c.evidence && <ChevronDown size={12} className={`gc-caret ${open === i ? 'up' : ''}`} />}
                </button>
                {c.evidence && open === i && <div className="gc-evidence"><Evidence criterion={c} /></div>}
              </li>
            ))}
          </ol>
        </section>
      )}
      {body && v.checks.length > 0 && (
        <section className="goal-sec">
          <div className="goal-label">{t('Check commands')}</div>
          <ul className="goal-checks">
            {v.checks.map((c) => (
              <li key={c.command} className={`gk-item ${c.state}`}>
                <div className={`gk ${c.state}`}>
                  <CheckIcon s={c.state} />
                  <code>{c.command}</code>
                  {c.detail && <span className="gk-detail">{c.detail}</span>}
                </div>
                <HookChips hooks={c.hooks} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {body && v.reason && (
        <footer className={`goal-foot ${v.tone}`}>
          <span className="goal-reason">{v.reason}</span>
          {onRunAgain && (
            <button className="btn ghost" onClick={onRunAgain} disabled={busy}>
              <RotateCcw size={13} /> {t('Run again…')}
            </button>
          )}
        </footer>
      )}
    </article>
  )
}

/** "Verifying · round 1 of 3" between turns */
export function GoalStepDivider({ round, maxRounds, phase, failures }: { round: number; maxRounds: number; phase: 'verifying' | 'repairing'; failures?: number }) {
  return (
    <div className={`goal-step ${phase}`} role="separator">
      <span className="goal-step-chip">
        {phase === 'verifying' ? <ShieldCheck size={12} /> : <Wrench size={12} />}
        {phase === 'verifying' ? t('Verifying') : failures === undefined ? t('Repairing failures') : failures === 1 ? t('Repairing {n} failure', { n: failures }) : t('Repairing {n} failures', { n: failures })}
        <span className="goal-step-round">{t('round {round} of {n}', { round, n: maxRounds })}</span>
      </span>
    </div>
  )
}

/** a round's verdict: one summary line, the per-criterion evidence on demand */
export function GoalVerdictRow({ round, criteria }: { round: GoalRound; criteria: string[] }) {
  const l = verdictLine(round, criteria.length)
  const [open, setOpen] = useState(!round.passed)
  return (
    <div className={`goal-verdict ${l.tone}`}>
      <button className="gv-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {l.tone === 'ok' ? <CircleCheck size={14} className="gl-ic ok" /> : l.tone === 'bad' ? <CircleX size={14} className="gl-ic bad" /> : <CircleQuestionMark size={14} className="gl-ic warn" />}
        <b>{l.title}</b>
        <span className="gv-detail">{l.detail}</span>
        <ChevronDown size={12} className={`gc-caret ${open ? 'up' : ''}`} />
      </button>
      {open && (
        <div className="gv-body">
          {round.summary && <p className="gv-summary">{round.summary}</p>}
          {round.criteria.length > 0 && (
            <ul className="gv-list">
              {round.criteria.map((c) => (
                <li key={c.index} className={c.status}>
                  <CritIcon s={c.status} size={13} />
                  <span>
                    <span className="gv-crit">{criteria[c.index] ?? t('Criterion {n}', { n: c.index + 1 })}</span>
                    {c.evidence && <span className="gv-ev"><Evidence criterion={c} /></span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {round.checks.map((c) => (
            <div key={c.command} className={`gv-check ${c.ok ? 'ok' : 'bad'}`}>
              <div className="gv-check-head">
                <Terminal size={12} />
                <code>{c.command}</code>
                <span>{c.denied ? (c.blockedBy === 'hook' ? t('blocked by a hook') : t('blocked · {why}', { why: c.denied })) : c.timedOut ? t('timed out') : t('exit {code}', { code: c.exitCode ?? '?' })}</span>
              </div>
              <HookChips hooks={checkHooks(c)} />
              {!c.ok && c.output && <pre className="gv-out">{c.output}</pre>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Above the composer while a goal runs: where it is, always visible. */
export function GoalStrip({ goal, onShow }: { goal: GoalRecord; onShow: () => void }) {
  const v = goalCard(goal)
  return (
    <div className="goal-strip" role="status">
      <span className="goal-strip-ic" aria-hidden>
        <Target size={14} />
      </span>
      <button className="goal-strip-text" onClick={onShow} title={t('Show the goal')}>
        <b>{t('Goal')}</b>
        <span className="goal-strip-title">{goalShort(goal)}</span>
        <span className="goal-strip-meta">
          <Loader2 size={11} className="spin" /> {v.progress}
        </span>
      </button>
      <div className="goal-pips small">
        {v.pips.map((p) => (
          <span key={p.round} className={`goal-pip ${p.state}`} />
        ))}
      </div>
    </div>
  )
}

/** Set a goal: objective, how it's judged (criteria and/or commands), how many rounds and the permission mode. */
export function GoalDialog({ initial, onStart, onClose }: { initial: GoalDraft; onStart: (b: StartGoalBody) => Promise<void>; onClose(): void }) {
  const [d, setD] = useState<GoalDraft>(initial)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string>()
  const obj = useRef<HTMLTextAreaElement>(null)
  const req = goalRequest(d)
  useEffect(() => obj.current?.focus(), [])
  async function start() {
    if (!req.ok || working) return
    setWorking(true)
    setError(undefined)
    try {
      await onStart(req.body)
    } catch (e: any) {
      setError(String(e?.message ?? e))
      setWorking(false)
    }
  }
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') (e.preventDefault(), onClose())
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), void start())
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })
  const set = <K extends keyof GoalDraft>(k: K, v: GoalDraft[K]) => setD((x) => ({ ...x, [k]: v }))
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet goal-dialog pop-in" role="dialog" aria-label={t('Set a goal')} aria-modal="true">
        <h2>
          <Target size={16} /> {t('Set a goal')}
        </h2>
        <p className="gd-lead">{t('The agent works until every criterion is verified, checking its own work and repairing failures for up to the rounds you allow.')}</p>
        <label className="gd-field">
          <span className="gd-label">{t('Goal')}</span>
          <textarea ref={obj} rows={2} value={d.objective} placeholder={t('e.g. Add a --json flag to the export command')} onChange={(e) => set('objective', e.target.value)} />
        </label>
        <label className="gd-field">
          <span className="gd-label">
            {t('Acceptance criteria')} <span className="gd-opt">{t('one per line')}</span>
          </span>
          <textarea rows={3} value={d.criteria} placeholder={[t('Output is valid JSON'), t('Existing text output is unchanged'), t('The flag is documented in --help')].join('\n')} onChange={(e) => set('criteria', e.target.value)} />
        </label>
        <label className="gd-field">
          <span className="gd-label">
            {t('Check commands')} <span className="gd-opt">{t('optional · must exit 0 · run every round')}</span>
          </span>
          <textarea className="mono" rows={2} value={d.checks} placeholder={'pnpm test\npnpm typecheck'} onChange={(e) => set('checks', e.target.value)} spellCheck={false} />
        </label>
        <div className="gd-row">
          <div className="gd-field">
            <span className="gd-label">{t('Rounds')}</span>
            <div className="gd-stepper" role="group" aria-label={t('Acceptance rounds')}>
              <button className="icon-btn" aria-label={t('Fewer rounds')} disabled={d.rounds <= GOAL_ROUNDS.min} onClick={() => set('rounds', d.rounds - 1)}>
                <Minus size={13} />
              </button>
              <span className="gd-rounds" aria-live="polite">
                {d.rounds}
              </span>
              <button className="icon-btn" aria-label={t('More rounds')} disabled={d.rounds >= GOAL_ROUNDS.max} onClick={() => set('rounds', d.rounds + 1)}>
                <Plus size={13} />
              </button>
            </div>
          </div>
          <div className="gd-field grow">
            <span className="gd-label">{t('Permissions')}</span>
            <div className="gd-modes" role="radiogroup" aria-label={t('Permission mode')}>
              {MODES.map((m) => (
                <button key={m} role="radio" aria-checked={d.mode === m} className={d.mode === m ? 'on' : ''} onClick={() => set('mode', m)} title={MODE_HINT[m]}>
                  {t(PLAN_MODE_LABEL[m])}
                </button>
              ))}
            </div>
          </div>
        </div>
        <p className="gd-hint">{MODE_HINT[d.mode]}{t('. Check commands run without asking — you typed them.')}</p>
        {error && <div className="rw-note danger">{error}</div>}
        <div className="rw-foot">
          <span className={`rw-summary ${req.ok ? '' : 'gd-problem'}`}>{req.ok ? req.summary : req.problem}</span>
          <button className="btn ghost" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button className="btn primary" onClick={() => void start()} disabled={!req.ok || working}>
            {working ? <Loader2 size={13} className="spin" /> : <Target size={13} />} {t('Start goal')} <Kbd>{`${modKey()}↵`}</Kbd>
          </button>
        </div>
      </div>
    </div>
  )
}
