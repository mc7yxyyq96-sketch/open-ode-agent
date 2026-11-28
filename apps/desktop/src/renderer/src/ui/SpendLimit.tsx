// BL-111: daily spend limit — the Usage dialog card and the transcript notes. Warn-only by default; the user
// can turn on a hard stop that refuses new paid requests once today's spend reaches the limit.
import type { AgentClient, ChatItem } from '@ode/client'
import type { SpendLimitResponse } from '@ode/server'
import { Ban, Loader2, OctagonX, Wallet } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { t } from '../i18n'
import { fmtLeft, fmtYuan, limitPct, parseLimitInput } from '../lib/spend-limit'
import { serverError } from '../lib/core-text'

type Spend = Extract<ChatItem, { kind: 'spend' }>

/** Transcript note for a `spend.limit` event */
export function SpendNote({ item, onOpenUsage }: { item: Spend; onOpenUsage?: () => void }) {
  const s = item.status
  const vars = { spent: fmtYuan(s.spentCny), cap: fmtYuan(s.capCny), left: fmtLeft(s.resetsInMs) }
  if (item.action === 'warned')
    return (
      <div className={`loop-note spend-note ${s.level}`} role="status">
        <Wallet size={12} />
        <span>
          {s.level === 'over'
            ? t('Over your daily limit: {spent} of {cap} today · warn only, requests still go through', vars)
            : t('{pct}% of your daily limit used: {spent} of {cap} today', { ...vars, pct: Math.round(s.frac * 100) })}
        </span>
        {onOpenUsage && (
          <button className="link" onClick={onOpenUsage}>
            {t('Usage')}
          </button>
        )}
      </div>
    )
  return (
    <div className="loop-card spend-card" role="status">
      <div className="retry-icon">{item.action === 'stopped' ? <OctagonX size={15} /> : <Ban size={15} />}</div>
      <div className="retry-body">
        <div className="retry-title">{item.action === 'stopped' ? t('Stopped at your daily limit') : t('Queued messages are waiting: daily limit reached')}</div>
        <div className="retry-msg wrap">
          {t('Today’s paid spend is {spent} of your {cap} limit and hard stop is on, so no more paid model calls start. It resets at midnight ({zone}), in {left}.', {
            ...vars,
            zone: s.zone,
          })}{' '}
          {onOpenUsage && (
            <button className="link" onClick={onOpenUsage}>
              {t('Change the limit')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** Usage → Daily limit: today's spend against the limit, the ¥ limit and the hard-stop switch */
export function SpendLimitCard({ client, tick, folderFiltered }: { client: AgentClient; tick?: unknown; folderFiltered?: boolean }) {
  const [data, setData] = useState<SpendLimitResponse>()
  const [draft, setDraft] = useState('')
  const [turnDraft, setTurnDraft] = useState('') // INV-6c
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const show = useCallback((r: SpendLimitResponse) => {
    setData(r)
    setDraft(r.status.capCny ? String(r.status.capCny) : '0')
    setTurnDraft(r.settings.turnCny ? String(r.settings.turnCny) : '')
  }, [])
  useEffect(() => {
    client.spendLimit().then(show, (e) => setError(serverError(e.message)))
  }, [client, show, tick])
  const save = async (patch: { dailyCny?: number | null; hardStop?: boolean; turnCny?: number | null }) => {
    setSaving(true)
    try {
      show(await client.setSpendLimit(patch))
      setError(undefined)
    } catch (e: any) {
      setError(serverError(e.message))
    } finally {
      setSaving(false)
    }
  }
  const commitDraft = () => {
    if (!data) return
    const v = parseLimitInput(draft)
    if (v === undefined) return setError(t('Enter an amount in ¥, e.g. 0.5 (0 = no limit)'))
    if (v === (data.settings.dailyCny ?? null) || (v !== null && v === data.status.capCny && data.status.source === 'settings')) return setError(undefined)
    void save({ dailyCny: v })
  }
  const commitTurn = () => {
    if (!data) return
    const v = parseLimitInput(turnDraft)
    if (v === undefined) return setError(t('Enter an amount in ¥, e.g. 0.2 (empty or 0 = no per-turn budget)'))
    if ((v || null) === (data.settings.turnCny ?? null)) return setError(undefined)
    void save({ turnCny: v || null })
  }
  if (!data)
    return (
      <section className="ud-card sl-card" aria-label={t('Daily limit')}>
        <div className="ud-card-head">
          <span className="ud-card-title">{t('Daily limit')}</span>
          {error ? <span className="ud-error">{error}</span> : <Loader2 size={12} className="spin" />}
        </div>
      </section>
    )
  const s = data.status
  const vars = { spent: fmtYuan(s.spentCny), cap: fmtYuan(s.capCny), left: fmtLeft(s.resetsInMs), zone: s.zone }
  return (
    <section className={`ud-card sl-card ${s.level}`} aria-label={t('Daily limit')}>
      <div className="ud-card-head">
        <span className="ud-card-title">{t('Daily limit')}</span>
        {folderFiltered && <span className="sl-badge sl-scope-badge" data-testid="spend-scope-badge" title={t('All folders · resets at midnight (local time)')}>{t('All folders')}</span>}
        <span className="faint xsmall">{t('paid calls today · resets at midnight ({zone}), in {left}', vars)}</span>
        <span className="grow" />
        {saving && <Loader2 size={12} className="spin" />}
        <span className={`sl-badge ${s.level}`}>
          {s.capCny <= 0 ? t('No limit') : s.level === 'over' ? (s.hardStop ? t('Hard stop: paid requests refused') : t('Over the limit')) : s.level === 'near' ? t('Near the limit') : t('Within the limit')}
        </span>
      </div>
      <div className="sl-row">
        <div className="sl-meter" role="meter" aria-label={t('Spent today')} aria-valuemin={0} aria-valuemax={s.capCny || 0} aria-valuenow={s.spentCny}>
          <i className={s.level} style={{ width: `${limitPct(s)}%` }} />
        </div>
        <span className="sl-amount mono">{s.capCny > 0 ? t('{spent} of {cap}', vars) : t('{spent} today', vars)}</span>
      </div>
      <div className="sl-controls">
        <label className="sl-cap">
          <span>{t('Limit per day (¥)')}</span>
          <input
            className="field mono"
            inputMode="decimal"
            value={draft}
            aria-label={t('Limit per day (¥)')}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitDraft}
            onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), commitDraft())}
            disabled={saving}
          />
          <span className="faint xsmall">{data.settings.dailyCny === undefined ? t('default') : t('0 = no limit')}</span>
        </label>
        <label className="sl-cap">
          <span>{t('Budget per turn (¥)')}</span>
          <input
            className="field mono"
            inputMode="decimal"
            value={turnDraft}
            placeholder={t('none')}
            aria-label={t('Budget per turn (¥)')}
            data-testid="turn-budget-input"
            onChange={(e) => setTurnDraft(e.target.value)}
            onBlur={commitTurn}
            onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), commitTurn())}
            disabled={saving}
          />
          <span className="faint xsmall">{data.settings.turnCny ? t('a chat pauses and asks once a turn spends this') : t('empty = never pause')}</span>
        </label>
        <label className="sl-hard">
          <input type="checkbox" checked={s.hardStop} onChange={(e) => void save({ hardStop: e.target.checked })} disabled={saving} />
          <span>
            <b>{t('Hard stop at the limit')}</b>
            <span className="faint xsmall">{s.hardStop ? t('On: new paid requests are refused, and a running turn stops after the call that crosses the limit') : t('Off: warn only, requests still go through')}</span>
          </span>
        </label>
      </div>
      {s.unpricedCalls > 0 && <div className="faint xsmall">{t('{n} calls today have no price and are not counted', { n: s.unpricedCalls })}</div>}
      {error && <div className="ud-error">{error}</div>}
    </section>
  )
}
