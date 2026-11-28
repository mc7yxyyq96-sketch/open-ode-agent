import type { AgentClient } from '@ode/client'
import type { UsageResponse } from '@ode/server'
import { ArrowUpRight, ChartColumn, Coins, FlaskConical, Database, Gauge, Layers, Loader2, RotateCw, X, Zap } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { relTime } from '../lib/dates'
import { barSegments, fmtApproxCny, fmtAxisUSD, chartMax, dayLabel, fmtPct, fmtRate, fmtUSD, folderName, sessionLabel, showTick, type Metric, type UsageDay } from '../lib/usage'
import { fmtTokens } from './Compaction'
import { SpendLimitCard } from './SpendLimit'
import { StepLimitCard } from './StepLimitCard'
import { LongTasksCard } from './LongTasksCard'
import { t as tr, tn } from '../i18n'

const RANGES = [7, 14, 30] as const

/** Usage & cost dashboard over the paid-call ledger (~/.ode/logs/usage.jsonl). */
export function UsageDialog({ client, cwd, home, onOpenSession, onOpenEvals, onClose }: { client: AgentClient; cwd?: string; home?: string; onOpenSession(id: string): void; /** BL-109d: jump to the Evals page */ onOpenEvals?(): void; onClose(): void }) {
  const [days, setDays] = useState<number>(14)
  const [scope, setScope] = useState<'folder' | 'all'>('all')
  const [metric, setMetric] = useState<Metric>('cost')
  const [data, setData] = useState<UsageResponse>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await client.usage({ days, cwd: scope === 'folder' ? cwd : undefined }))
      setError(undefined)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [client, days, scope, cwd])
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), onClose())
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  const t = data?.total
  const empty = data && !t?.calls
  const shortFile = data ? (home && data.file.startsWith(home + '/') ? '~' + data.file.slice(home.length) : data.file) : ''
  return (
    <div className="overlay ud-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="usage-dash pop-in" role="dialog" aria-label={tr('Usage')} aria-modal="true">
        <header className="ud-head">
          <div className="ud-title">
            <ChartColumn size={16} />
            <h2>{tr('Usage')}</h2>
            <span className="faint xsmall ud-src" title={data?.file}>
              {tr('Paid model calls')} · <span className="mono">{shortFile || tr('usage ledger')}</span>
            </span>
          </div>
          <span className="grow" />
          {cwd && (
            <Seg
              className="ud-scope"
              value={scope}
              onChange={(v) => setScope(v as 'folder' | 'all')}
              options={[
                ['all', tr('All folders')],
                ['folder', folderName(cwd, home)],
              ]}
              label={tr('Scope')}
            />
          )}
          {onOpenEvals && (
            <button className="btn ghost sm ud-evals" onClick={onOpenEvals} title={tr('Saved eval runs: pass rate, cost and trend')}>
              <FlaskConical size={13} /> {tr('Evals')}
            </button>
          )}
          <Seg className="ud-range" value={String(days)} onChange={(v) => setDays(Number(v))} options={RANGES.map((r) => [String(r), tr('{n}d', { n: r })])} label={tr('Range')} />
          <button className="icon-btn sm" onClick={() => void load()} title={tr('Reload')} aria-label={tr('Reload usage')} disabled={loading}>
            {loading ? <Loader2 size={13} className="spin" /> : <RotateCw size={13} />}
          </button>
          <button className="icon-btn sm" onClick={onClose} aria-label={tr('Close usage')}>
            <X size={14} />
          </button>
        </header>
        {error && <div className="ud-error">{error}</div>}
        {!data && !error && (
          <div className="ud-loading">
            <Loader2 size={14} className="spin" /> {tr('Reading the usage ledger…')}
          </div>
        )}
        {data && t && (
          <div className="ud-body">
            <div className="ud-stats">
              <Stat icon={<Coins size={14} />} label={tr('Spent')} value={fmtUSD(t.costUSD)} sub={(t.costUSD > 0 ? `${fmtApproxCny(t.costUSD)} · ` : '') + tr('today {cost}', { cost: fmtUSD(data.today.costUSD) }) + (t.unpricedCalls ? ` · ${tr('{n} unpriced', { n: t.unpricedCalls })}` : '')} accent />
              <Stat icon={<Layers size={14} />} label={tr('Tokens')} value={fmtTokens(t.inputTokens + t.outputTokens)} sub={tr('{in} in · {out} out', { in: fmtTokens(t.inputTokens), out: fmtTokens(t.outputTokens) })} />
              <Stat icon={<Database size={14} />} label={tr('Cache hit')} value={fmtPct(t.cacheHit)} sub={tr('{n} cached input', { n: fmtTokens(t.cacheReadTokens) })} meter={t.cacheHit ?? undefined} />
              <Stat icon={<Zap size={14} />} label={tr('Speed')} value={t.tokensPerSec == null ? '—' : `${fmtRate(t.tokensPerSec)}`} unit={t.tokensPerSec == null ? '' : tr('tok/s')} sub={tr('output, per call')} />
              <Stat icon={<Gauge size={14} />} label={tr('Calls')} value={String(t.calls)} sub={`${tn(data.sessions.length, '{n} session', '{n} sessions')} · ${tn(data.models.length, '{n} model', '{n} models')}`} />
            </div>
            <SpendLimitCard client={client} tick={data} folderFiltered={scope === 'folder' && !!cwd} />
            <StepLimitCard client={client} />
            <LongTasksCard client={client} />
            <section className="ud-card ud-chart-card">
              <div className="ud-card-head">
                <span className="ud-card-title">{tr('Per day')}</span>
                <span className="faint xsmall">
                  {dayLabel(data.from, data.to)} – {tr('today')}
                </span>
                <span className="grow" />
                {metric === 'tokens' && (
                  <span className="ud-legend xsmall">
                    <i className="cached" /> {tr('cached input')} <i className="fresh" /> {tr('fresh input')} <i className="output" /> {tr('output')}
                  </span>
                )}
                <Seg
                  value={metric}
                  onChange={(v) => setMetric(v as Metric)}
                  options={[
                    ['cost', tr('Cost')],
                    ['tokens', tr('Tokens')],
                  ]}
                  label={tr('Metric')}
                />
              </div>
              <DayChart days={data.days} today={data.to} metric={metric} />
            </section>
            {empty ? (
              <div className="ud-empty">
                <ChartColumn size={22} />
                <div className="ud-empty-title">{scope === 'folder' && cwd ? tr('No paid model calls in {folder} in the last {days} days', { folder: folderName(cwd, home), days }) : tr('No paid model calls in the last {days} days', { days })}</div>
                <div className="faint small">
                  {tr("Mock runs are free and aren't recorded. Calls to DeepSeek, Anthropic or OpenAI from the desktop app and the CLI land here.")}
                  {scope === 'folder' && data.folders.length > 0 && (
                    <>
                      {' '}
                      <button className="link" onClick={() => setScope('all')}>
                        {tr('Show all folders ({n})', { n: data.folders.length })}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="ud-grid">
                <section className="ud-card">
                  <div className="ud-card-head">
                    <span className="ud-card-title">{tr('Sessions')}</span>
                    <span className="faint xsmall">{tr('most expensive first')}</span>
                  </div>
                  <div className="ud-table" role="table" aria-label={tr('Usage by session')}>
                    <div className="ud-tr ud-th" role="row">
                      <span>{tr('Session')}</span>
                      <span>{tr('Tokens')}</span>
                      <span>{tr('Cache')}</span>
                      <span>{tr('tok/s')}</span>
                      <span>{tr('Cost')}</span>
                    </div>
                    {data.sessions.map((s) => (
                      <button
                        key={s.sessionId}
                        role="row"
                        className={`ud-tr ${s.exists ? '' : 'gone'}`}
                        disabled={!s.exists}
                        onClick={() => s.exists && onOpenSession(s.sessionId)}
                        title={s.exists ? tr('Open this session') : tr('This session is no longer in the session store')}
                      >
                        <span className="ud-sess">
                          <span className="ud-sess-title ellipsis">
                            {sessionLabel(s)}
                            {s.exists && <ArrowUpRight size={12} className="ud-go" />}
                          </span>
                          <span className="faint xsmall ellipsis">
                            {scope === 'all' && <span className="mono">{folderName(s.cwd, home)} · </span>}
                            {s.models.join(', ')} · {tn(s.calls, '{n} call', '{n} calls')} · {relTime(s.last)}
                          </span>
                        </span>
                        <span className="num">{fmtTokens(s.inputTokens + s.outputTokens)}</span>
                        <span className="num">{fmtPct(s.cacheHit)}</span>
                        <span className="num">{fmtRate(s.tokensPerSec)}</span>
                        <span className="num strong">{fmtUSD(s.costUSD)}</span>
                      </button>
                    ))}
                  </div>
                </section>
                <div className="ud-side">
                  <section className="ud-card">
                    <div className="ud-card-head">
                      <span className="ud-card-title">{tr('Models')}</span>
                    </div>
                    {data.models.map((m) => (
                      <Share key={m.model} label={m.model.replace(/^[a-z]+\//, '')} hint={m.model} value={fmtUSD(m.costUSD)} sub={`${fmtTokens(m.inputTokens + m.outputTokens)} · ${tr('{pct} cached', { pct: fmtPct(m.cacheHit) })} · ${fmtRate(m.tokensPerSec)} ${tr('tok/s')}`} frac={t.costUSD ? m.costUSD / t.costUSD : 0} />
                    ))}
                  </section>
                  {scope === 'all' && data.folders.length > 1 && (
                    <section className="ud-card">
                      <div className="ud-card-head">
                        <span className="ud-card-title">{tr('Folders')}</span>
                      </div>
                      {data.folders.map((f) => (
                        <Share key={f.cwd} label={folderName(f.cwd, home)} hint={f.cwd} value={fmtUSD(f.costUSD)} sub={tn(f.calls, '{n} call', '{n} calls')} frac={t.costUSD ? f.costUSD / t.costUSD : 0} mono />
                      ))}
                    </section>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function Seg({ value, onChange, options, label, className = '' }: { value: string; onChange(v: string): void; options: (readonly [string, string])[]; label: string; className?: string }) {
  return (
    <div className={`ud-seg ${className}`} role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} data-v={v} role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  )
}

function Stat({ icon, label, value, unit, sub, meter, accent }: { icon: ReactNode; label: string; value: string; unit?: string; sub: string; meter?: number; accent?: boolean }) {
  return (
    <div className={`ud-stat ${accent ? 'accent' : ''}`}>
      <div className="ud-stat-label">
        {icon}
        {label}
      </div>
      <div className="ud-stat-value">
        {value}
        {unit && <span className="ud-unit">{unit}</span>}
      </div>
      {meter !== undefined && (
        <div className="ud-meter" aria-hidden>
          <span style={{ width: `${Math.round(meter * 100)}%` }} />
        </div>
      )}
      <div className="ud-stat-sub faint xsmall">{sub}</div>
    </div>
  )
}

function Share({ label, hint, value, sub, frac, mono }: { label: string; hint: string; value: string; sub: string; frac: number; mono?: boolean }) {
  return (
    <div className="ud-share" title={hint}>
      <div className="ud-share-top">
        <span className={`ellipsis ${mono ? 'mono' : ''}`}>{label}</span>
        <span className="grow" />
        <span className="num strong">{value}</span>
      </div>
      <div className="ud-meter thin" aria-hidden>
        <span style={{ width: `${Math.max(frac > 0 ? 2 : 0, Math.round(frac * 100))}%` }} />
      </div>
      <div className="faint xsmall ellipsis">{sub}</div>
    </div>
  )
}

function DayChart({ days, today, metric }: { days: UsageDay[]; today: string; metric: Metric }) {
  const max = chartMax(days, metric)
  const fmtAxis = (v: number) => (metric === 'cost' ? fmtAxisUSD(v) : fmtTokens(Math.round(v)))
  return (
    <div className="ud-chart" data-n={days.length}>
      <div className="ud-axis faint xsmall" aria-hidden>
        <span>{fmtAxis(max)}</span>
        <span>{fmtAxis(max / 2)}</span>
        <span>{metric === 'cost' ? '$0' : '0'}</span>
      </div>
      <div className="ud-plot">
        <div className="ud-grid-lines" aria-hidden>
          <i />
          <i />
          <i />
        </div>
        {days.map((d, i) => {
          const isToday = d.day === today
          return (
            <div key={d.day} className={`ud-bar ${isToday ? 'today' : ''} ${d.calls ? '' : 'none'}`} tabIndex={0} aria-label={`${dayLabel(d.day, today, true)}: ${fmtUSD(d.costUSD)}, ${tn(d.calls, '{n} call', '{n} calls')}`}>
              <div className="ud-stack">
                {barSegments(d, metric, max).map((s) => (
                  <span key={s.key} className={`seg-${s.key}`} style={{ height: `${s.frac * 100}%` }} />
                ))}
              </div>
              <span className={`ud-tick xsmall ${showTick(i, days.length) ? '' : 'hide'}`}>{dayLabel(d.day, today)}</span>
              <div className={`ud-tip ${i > days.length * 0.7 ? 'left' : ''}`} role="tooltip">
                <div className="ud-tip-day">{dayLabel(d.day, today, true)}</div>
                {d.calls ? (
                  <>
                    <TipRow k={tr('Cost')} v={fmtUSD(d.costUSD)} />
                    <TipRow k={tr('Input')} v={`${fmtTokens(d.inputTokens)} (${tr('{pct} cached', { pct: fmtPct(d.cacheHit) })})`} />
                    <TipRow k={tr('Output')} v={fmtTokens(d.outputTokens)} />
                    <TipRow k={tr('Speed')} v={d.tokensPerSec == null ? '—' : `${fmtRate(d.tokensPerSec)} ${tr('tok/s')}`} />
                    <TipRow k={tr('Calls')} v={String(d.calls)} />
                  </>
                ) : (
                  <div className="faint">{tr('No calls')}</div>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
const TipRow = ({ k, v }: { k: string; v: string }) => (
  <div className="ud-tip-row">
    <span className="faint">{k}</span>
    <span className="num">{v}</span>
  </div>
)
