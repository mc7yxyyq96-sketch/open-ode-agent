// 「你的价格」 on a connection — what a relay or OpenAI-compatible endpoint charges you (¥ per 1M tokens), per
// model or for every other model. The cost estimate next to the context ring and /cost use it; nothing is
// sent anywhere, it is saved in ~/.ode/connections.json through the same PATCH as the rest of the connection.
import type { AgentClient } from '@ode/client'
import type { ConnectionSummary } from '@ode/server'
import { Plus, Tag, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useState } from 'react'
import { pricedModels, pricesDirty, pricesToRows, rowsToPrices, takesPrices, type PriceRow } from '../lib/conn-prices'
import { Spinner } from './Tool'
import { t } from '../i18n'
import { maskText } from '../lib/mask'
import './conn-prices.css'

interface Props {
  fold?: boolean
  blocked?: boolean
  onDirty?(value: boolean): void
  onBusy?(value: boolean): void
  client: Pick<AgentClient, 'updateConnection'>
  conn: ConnectionSummary
  onChanged(msg?: string): Promise<void>
}

const EMPTY: PriceRow = { model: '', in: '', cachedIn: '', out: '' }

export function ConnectionPrices({ client, conn: c, onChanged, fold, blocked, onDirty, onBusy }: Props) {
  const [rows, setRows] = useState<PriceRow[]>(() => pricesToRows(c.prices))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<{ text: string; row?: number }>()
  const savedKey = JSON.stringify(c.prices ?? {})
  useEffect(() => setRows(pricesToRows(c.prices)), [savedKey]) // reset the rows only when the saved table changes
  const dirty = takesPrices(c) && pricesDirty(rows, c.prices)
  const pending = busy || !!blocked
  useLayoutEffect(() => onDirty?.(dirty), [dirty, onDirty])
  useLayoutEffect(() => onBusy?.(busy), [busy, onBusy])
  if (!takesPrices(c)) return null
  const { priced, on } = pricedModels(c)
  const listId = `conn-price-models-${c.id}`
  const set = (i: number, k: keyof PriceRow, v: string) => (setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r))), setErr(undefined))
  const save = async () => {
    const r = rowsToPrices(rows)
    if ('row' in r) return setErr({ text: r.error, row: r.row })
    setBusy(true)
    try {
      await client.updateConnection(c.id, { prices: r.prices })
      await onChanged(r.prices ? t('Prices saved') : t('Prices removed'))
    } catch (e: any) {
      setErr({ text: fold ? maskText(e?.message || t('failed')) : e?.message ?? String(e) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="conn-card conn-prices" aria-label={t('Your prices')} data-testid="conn-prices">
      <div className="conn-card-head">
        <h4>
          <Tag size={13} /> {t('Your prices')}
        </h4>
        <span className="faint xsmall conn-prices-count">{on ? t('{priced} of {on} models priced', { priced, on }) : t('¥ per 1M tokens')}</span>
        <span className="grow" />
        {dirty && (
          <>
            <button className="btn sm ghost" onClick={() => (setRows(pricesToRows(c.prices)), setErr(undefined))} disabled={pending}>
              {t('Reset')}
            </button>
            <button className="btn sm primary conn-prices-save" onClick={() => void save()} disabled={pending}>
              {busy ? <Spinner /> : null} {t('Save')}
            </button>
          </>
        )}
      </div>
      {rows.length > 0 && (
        <div className="conn-prices-grid" role="table">
          <div className="conn-prices-row head faint xsmall" role="row">
            <span>{t('Model')}</span>
            <span>{t('Input')}</span>
            <span>{t('Cached input')}</span>
            <span>{t('Output')}</span>
            <span />
          </div>
          {rows.map((r, i) => (
            <div className={`conn-prices-row${err?.row === i ? ' bad' : ''}`} role="row" key={i}>
              <input disabled={pending} className="field mono" list={listId} placeholder={t('* every other model')} value={r.model} onChange={(e) => set(i, 'model', e.target.value)} aria-label={t('Model')} />
              {fold && <><span className="fcd-price-caption" aria-hidden="true">{t('Input')}</span><span className="fcd-price-caption" aria-hidden="true">{t('Cached input')}</span><span className="fcd-price-caption" aria-hidden="true">{t('Output')}</span></>}
              <input disabled={pending} className="field mono" inputMode="decimal" placeholder="¥" value={r.in} onChange={(e) => set(i, 'in', e.target.value)} aria-label={t('Input')} />
              <input disabled={pending} className="field mono" inputMode="decimal" placeholder={t('same as input')} value={r.cachedIn} onChange={(e) => set(i, 'cachedIn', e.target.value)} aria-label={t('Cached input')} />
              <input disabled={pending} className="field mono" inputMode="decimal" placeholder="¥" value={r.out} onChange={(e) => set(i, 'out', e.target.value)} aria-label={t('Output')} />
              <button disabled={pending} className="icon-btn sm" onClick={() => (setRows(rows.filter((_, j) => j !== i)), setErr(undefined))} aria-label={t('Remove this price')} title={t('Remove this price')}>
                <X size={13} />
              </button>
            </div>
          ))}
          <datalist id={listId}>
            <option value="*">{t('every other model')}</option>
            {c.models.map((m) => (
              <option key={m.id} value={m.id} />
            ))}
          </datalist>
        </div>
      )}
      <div className="conn-prices-foot">
        <button className="btn sm conn-prices-add" onClick={() => setRows([...rows, { ...EMPTY, model: rows.length ? '' : '*' }])} disabled={pending}>
          <Plus size={13} /> {t('Add a price')}
        </button>
        {err && <span className="conn-err xsmall" role="alert">{err.text}</span>}
      </div>
      <div className="faint xsmall conn-prices-note">
        {t('What this endpoint charges you, in ¥ per 1M tokens. The cost estimate next to the context ring and /cost use it; “*” covers every model without its own row. Saved on this computer only.')}
      </div>
    </section>
  )
}
