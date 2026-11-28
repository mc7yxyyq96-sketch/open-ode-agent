// BL-080c: the Hooks section of a plugin page: what its hooks would run, whether they run, and the trust switch.
import type { AgentClient } from '@ode/client'
import type { PluginSummary } from '@ode/server'
import { ShieldCheck, ShieldOff, Webhook } from 'lucide-react'
import { useState } from 'react'
import { hookRows, hooksView, trustNote, trustPrompt } from '../lib/plugin-hooks'
import { Spinner } from './Tool'
import { t } from '../i18n'
import { maskCommand } from '../lib/mask' // INV-7h

export interface PluginHooksProps {
  client: AgentClient
  plugin: PluginSummary
  onChanged(note?: string): void
  onError(msg: string): void
}

export function PluginHooks({ client, plugin: pl, onChanged, onError }: PluginHooksProps) {
  const [asking, setAsking] = useState(false)
  const [saving, setSaving] = useState(false)
  const view = hooksView(pl)
  if (!view) return null
  const rows = hookRows(pl.hookCommands)
  async function set(trusted: boolean) {
    setSaving(true)
    try {
      await client.setPluginHooksTrusted(pl.name, trusted, trusted ? pl.digest : undefined)
      setAsking(false)
      onChanged(trustNote(pl.name, trusted))
    } catch (e: any) {
      onError(e.message)
    } finally {
      setSaving(false)
    }
  }
  const ask = trustPrompt(pl)
  return (
    <section className="ext-dsec ext-hooks-sec" data-state={pl.hooks}>
      <h3>
        <Webhook size={14} /> {t('Hooks')}{' '}<span className="faint">{rows.length}</span>
        <span className="grow" />
        <span className={`ext-pill ${view.tone}`}>
          <span className="ext-dot" />
          {view.label}
        </span>
      </h3>
      <div className="faint small ext-hooks-lede">{view.text}</div>
      <div className="ext-hook-list">
        {rows.map((r, i) => (
          <div key={i} className={`ext-hook-row ${r.runs ? '' : 'off'}`}>
            <div className="ext-hook-when">
              <span className="ext-tag mono">{r.event}</span>
              <span className="faint xsmall">{r.matcher}</span>
              {r.note && <span className="faint xsmall ext-hook-note">· {r.note}</span>}
            </div>
            <code className="ext-hook-line">{maskCommand(r.command)}</code>
          </div>
        ))}
      </div>
      {asking ? (
        <div className="ext-trust-confirm" role="alertdialog" aria-label={ask.title}>
          <ShieldCheck size={16} className="ext-trust-icon" />
          <div className="ext-row-main">
            <div className="ext-confirm-title">{ask.title}</div>
            <div className="faint small">{ask.body}</div>
          </div>
          <button className="btn sm ghost" onClick={() => setAsking(false)} disabled={saving} autoFocus>
            {t('Cancel')}
          </button>
          <button className="btn sm primary" data-act="confirm-trust" onClick={() => void set(true)} disabled={saving}>
            {saving ? <Spinner /> : <ShieldCheck size={13} />} {ask.confirm}
          </button>
        </div>
      ) : (
        view.action && (
          <div className="ext-actions">
            {view.action === 'trust' ? (
              <button className="btn sm" data-act="trust-hooks" onClick={() => setAsking(true)}>
                <ShieldCheck size={13} /> {view.actionLabel}
              </button>
            ) : (
              <button className="btn sm ghost" data-act="untrust-hooks" onClick={() => void set(false)} disabled={saving}>
                {saving ? <Spinner /> : <ShieldOff size={13} />} {view.actionLabel}
              </button>
            )}
          </div>
        )
      )}
    </section>
  )
}
