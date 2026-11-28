// BL-054b: vision relay — the transcript row for a relay pass and the Settings card that picks the relay model.
import type { AgentClient, ChatItem } from '@ode/client'
import { CircleAlert, ScanText } from 'lucide-react'
import { useState } from 'react'
import { t as tr } from '../i18n'
import type { PickerProvider } from '../lib/model-picker'
import { relayGroups, relayLabel, relayStatus, relaySummary } from '../lib/vision-relay'
import { Spinner } from './Tool'

type Relay = Extract<ChatItem, { kind: 'relay' }>

export function RelayRow({ item, label }: { item: Relay; label: (id: string) => string }) {
  const s = relaySummary(item, label)
  return (
    <div className={`relay-note tone-${s.tone}`} role="status" data-kind="relay">
      {s.tone === 'error' ? <CircleAlert size={13} /> : <ScanText size={13} />}
      <span className="relay-title">{s.title}</span>
      <span className="relay-meta faint">· {s.meta}</span>
      {s.errors.length > 0 && (
        <details className="relay-errors">
          <summary className="faint xsmall">{s.errors.length === 1 ? tr('Why') : tr('{n} problems', { n: s.errors.length })}</summary>
          <ul>
            {s.errors.map((e, i) => (
              <li key={i} className="xsmall mono">
                {e}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/** Settings card: which model describes images for text-only models (saved as `vision.relay` in ~/.ode/settings.json). */
export function RelayCard({ client, providers, relay, workspaceRelay, onSaved }: { client: AgentClient; providers: PickerProvider[]; relay?: string; workspaceRelay?: string; onSaved(note: string): void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const st = relayStatus(providers, workspaceRelay ?? relay)
  async function choose(v: string) {
    setBusy(true)
    setError(undefined)
    try {
      await client.setVisionRelay(v || null)
      onSaved(v ? tr('Images for text-only models are now described by {model}', { model: relayLabel(v, providers) }) : tr('Vision relay is off'))
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className={`relay-card tone-${st.tone}`} aria-label={tr('Vision relay')}>
      <span className="relay-card-icon" aria-hidden>
        <ScanText size={16} />
      </span>
      <div className="rm-text">
        <div className="rm-line">
          <span className="rm-name">{tr('Vision relay')}</span>
          <span className="rm-source faint xsmall">{tr('for text-only models')}</span>
        </div>
        <div className="rm-desc faint small">{tr("When the chat model can't see images, this model describes attached images and screenshots first.")}</div>
        <div className={`rm-sum xsmall tone-${st.tone === 'on' ? 'pinned' : st.tone === 'warn' ? 'missing' : 'main'}`}>
          <i className="rm-dot" aria-hidden /> {st.text}
        </div>
        {workspaceRelay && workspaceRelay !== relay && <div className="faint xsmall">{tr("This workspace's settings override it with {model}.", { model: workspaceRelay })}</div>}
        {error && (
          <div className="ag-error" role="alert">
            <CircleAlert size={13} /> {error}
          </div>
        )}
      </div>
      <label className="rm-select">
        <span className="sr-only">{tr('Vision relay model')}</span>
        <select value={relay ?? ''} disabled={busy} onChange={(e) => void choose(e.target.value)}>
          {relayGroups(providers, relay).map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.options.map((o) => (
                <option key={o.value || 'off'} value={o.value}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {busy && <Spinner />}
      </label>
    </section>
  )
}
