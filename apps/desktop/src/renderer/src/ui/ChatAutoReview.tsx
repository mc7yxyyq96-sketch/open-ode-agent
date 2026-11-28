// BL-270c / BL-270e: Auto-review for ordinary chats — the switch and optional reviewer at the top of Permissions.
import { useCallback, useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { AgentClient } from '@ode/client'
import type { AutoReviewResponse } from '@ode/server'
import { t as tr } from '../i18n'
import './chat-auto-review.css'

export type ReviewModelOption = { id: string; label: string }

export function ChatAutoReviewCard({
  data,
  models,
  busy,
  err,
  onToggle,
  onModel,
}: {
  data: AutoReviewResponse
  models?: ReviewModelOption[]
  busy?: boolean
  err?: string
  onToggle(): void
  onModel?(id: string | null): void
}) {
  const on = data.autoReview
  const picked = data.autoReviewModel ?? ''
  return (
    <section className={`chat-review ${on ? 'on' : ''}`} aria-label={tr('Auto-review')} data-testid="chat-review">
      <div className="chat-review-title">
        <ShieldCheck size={13} /> {tr('Auto-review')} {!on && <span className="obw-pill">{tr('Off by default')}</span>}
      </div>
      <div className="chat-review-row">
        <span className="chat-review-text">
          <span className="small">{tr("Let the chat's model check steps before asking you")}</span>
          <span className="faint xsmall">{tr('A step that would ask you first is checked by its own model in a fresh context. Clearly safe ones run without a card; anything unclear, failed or slow still asks you. Built-in safety checks (sudo, rm -rf, secret files, push, sending outside) and your own ask rules always ask.')}</span>
        </span>
        <button className={`switch ${on ? 'on' : ''}`} role="switch" aria-checked={on} aria-label={tr("Let the chat's model check steps before asking you")} disabled={busy} onClick={onToggle} data-testid="chat-review-switch">
          <span className="knob" />
        </button>
      </div>
      <label className="chat-review-model">
        <span className="faint xsmall">{tr('Reviewer model')}</span>
        <select
          data-testid="chat-review-model"
          value={picked}
          disabled={busy || !onModel}
          aria-label={tr('Reviewer model')}
          onChange={(e) => onModel?.(e.target.value || null)}
        >
          <option value="">{tr('Same as this chat')}</option>
          {(models ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <span className="faint xsmall">{tr('By default Auto-review uses the same model as this chat. Pick a cheaper one to spend less. Every chat uses this reviewer. If that model cannot run, the step still asks you.')}</span>
      {reviewStatsText(data.reviewed) && (
        <div className="faint xsmall" data-testid="chat-review-stats">
          {reviewStatsText(data.reviewed)}
        </div>
      )}
      {err ? (
        <div className="faint xsmall chat-review-err" role="status">
          {err}
        </div>
      ) : null}
    </section>
  )
}

export function ChatAutoReview({ client }: { client: Pick<AgentClient, 'autoReview' | 'setAutoReview' | 'setAutoReviewModel' | 'modelChoices'> }) {
  const [data, setData] = useState<AutoReviewResponse>()
  const [models, setModels] = useState<ReviewModelOption[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const load = useCallback(() => {
    void client.autoReview().then(setData).catch(() => setData(undefined))
    void client
      .modelChoices()
      .then((r) => {
        const list: ReviewModelOption[] = []
        for (const c of r.choices ?? []) {
          const who = c.label || c.provider
          for (const m of c.models ?? []) list.push({ id: `${c.provider}/${m.id}`, label: `${who} · ${m.name ?? m.id}` })
        }
        setModels(list)
      })
      .catch(() => setModels([]))
  }, [client])
  useEffect(() => {
    load()
    const t = setInterval(load, 4000)
    return () => clearInterval(t)
  }, [load])
  if (!data) return null
  const run = async (fn: () => Promise<AutoReviewResponse>) => {
    if (busy) return
    setBusy(true)
    setErr('')
    try {
      setData(await fn())
    } catch (e) {
      setErr((e as Error).message || String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <ChatAutoReviewCard
      data={data}
      models={models}
      busy={busy}
      err={err}
      onToggle={() => void run(() => client.setAutoReview(!data.autoReview))}
      onModel={(id) => void run(() => client.setAutoReviewModel(id))}
    />
  )
}

/** "since the app started: 3 let through · 1 handed to you", or '' before it reviewed anything */
export function reviewStatsText(r?: { allowed: number; asked: number }): string {
  if (!r || r.allowed + r.asked === 0) return ''
  return tr('Since Ode Agent started: {n} let through · {m} handed to you', { n: r.allowed, m: r.asked })
}
