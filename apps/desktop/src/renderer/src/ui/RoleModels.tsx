// BL-051 Settings → Sub-agents: choose the model each sub-agent role runs on, or let it follow the main model.
import type { AgentClient } from '@ode/client'
import type { RoleSummary } from '@ode/server'
import { Check, CircleAlert, Network, RotateCcw, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { t as tr, tmap } from '../i18n'
import { tj } from '../i18n/react'
import type { PickerProvider } from '../lib/model-picker'
import { modelText, pinnedCount, roleModelGroups, roleModelSummary, roleModelValue, valueToPin } from '../lib/role-models'
import { roleName } from './Agent'
import { RoleBadge } from './Agents'
import { Spinner } from './Tool'
import { RelayCard } from './VisionRelay'
import { serverError } from '../lib/core-text'

export interface RoleModelsProps {
  client: AgentClient
  /** workspace whose roles (built-in, user, project, plugin) are listed */
  cwd: string
  providers: PickerProvider[]
  /** the main session's model, "provider/model" */
  mainModel?: string
  home?: string
  /** BL-054b: the vision relay changed (the open session's detail is stale) */
  onRelayChange?(): void
  onClose(): void
}

const SOURCE: Record<string, string> = tmap({ builtin: 'Built-in', user: 'Yours', project: 'Project', plugin: 'Plugin' })

export function RoleModelsPage({ client, cwd, providers, mainModel, home, onRelayChange, onClose }: RoleModelsProps) {
  const [roles, setRoles] = useState<RoleSummary[]>()
  const [file, setFile] = useState<string>()
  const [relay, setRelay] = useState<{ user?: string; workspace?: string }>({})
  const [busy, setBusy] = useState<string>()
  const [note, setNote] = useState<string>()
  const [error, setError] = useState<string>()

  const load = useCallback(async () => {
    try {
      const r = await client.roles(cwd)
      setRoles(r.roles)
      setFile(r.settingsFile)
      setRelay({ user: r.userVisionRelay, workspace: r.visionRelay })
    } catch (e: any) {
      setError(serverError(e.message))
    }
  }, [client, cwd])
  useEffect(() => void load(), [load])
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(undefined), 3500)
    return () => clearTimeout(t)
  }, [note])

  async function choose(r: RoleSummary, value: string) {
    setBusy(r.name)
    setError(undefined)
    try {
      const pin = valueToPin(value)
      await client.setRoleModel(r.name, pin)
      await load()
      setNote(pin === 'inherit' ? tr('{role} now follows the main model', { role: roleName(r.name) }) : pin ? tr('{role} now runs on {model}', { role: roleName(r.name), model: modelText(providers, pin) }) : tr('{role} is back on its default', { role: roleName(r.name) }))
    } catch (e: any) {
      setError(serverError(e.message))
    } finally {
      setBusy(undefined)
    }
  }
  async function resetAll() {
    for (const r of roles ?? []) if (r.pinned) await client.setRoleModel(r.name, null).catch(() => {})
    await load()
    setNote(tr('Every role is back on its default'))
  }
  const shownFile = file && home && file.startsWith(home) ? '~' + file.slice(home.length) : file
  const anyPinned = roles?.some((r) => r.pinned)

  return (
    <div className="overlay ext-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ext-page rm-page pop-in" role="dialog" aria-label={tr('Sub-agent models')} aria-modal="true">
        <header className="ext-head">
          <div className="ext-title">
            <span className="ext-title-icon">
              <Network size={16} />
            </span>
            <div>
              <h2>{tr('Sub-agents · models')}</h2>
              <div className="faint xsmall">{tr('Pick the model each role runs on when the agent delegates with Task. Your choice wins over the role file and the model the agent asks for.')}</div>
            </div>
          </div>
          <span className="grow" />
          {anyPinned && (
            <button className="btn sm ghost" onClick={() => void resetAll()}>
              <RotateCcw size={13} /> {tr('Reset all')}
            </button>
          )}
          <button className="icon-btn sm" onClick={onClose} title={tr('Close (Esc)')} aria-label={tr('Close sub-agent models')}>
            <X size={15} />
          </button>
        </header>
        <div className="rm-body" aria-live="polite">
          <div className="rm-main-card">
            <span className="rm-main-label faint xsmall">{tr('Main model')}</span>
            <span className="rm-main-model mono">{modelText(providers, mainModel) || tr('Not chosen yet')}</span>
            <span className="grow" />
            <span className="faint xsmall">{roles ? pinnedCount(roles) : ''}</span>
          </div>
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
          {!roles && !error && (
            <div className="panel-empty">
              <Spinner /> {tr('Loading roles…')}
            </div>
          )}
          <ul className="rm-list">
            {roles?.map((r) => {
              const sum = roleModelSummary(providers, r, mainModel)
              return (
                <li key={r.name} className={`rm-row ${r.pinned ? 'pinned' : ''}`} data-role={r.name}>
                  <RoleBadge role={r.name} size={32} />
                  <div className="rm-text">
                    <div className="rm-line">
                      <span className="rm-name">{roleName(r.name)}</span>
                      <span className="rm-source faint xsmall">{r.source === 'plugin' && r.plugin ? tr('Plugin · {name}', { name: r.plugin }) : SOURCE[r.source] ?? r.source}</span>
                    </div>
                    <div className="rm-desc faint small" title={r.description}>
                      {r.description}
                    </div>
                    <div className={`rm-sum xsmall tone-${sum.tone}`}>
                      <i className="rm-dot" aria-hidden /> {sum.text}
                    </div>
                  </div>
                  <label className="rm-select">
                    <span className="sr-only">{tr('Model for {role}', { role: r.name })}</span>
                    <select value={roleModelValue(r)} disabled={busy === r.name} onChange={(e) => void choose(r, e.target.value)}>
                      {roleModelGroups(providers, r, mainModel).map((g) => (
                        <optgroup key={g.label} label={g.label}>
                          {g.options.map((o) => (
                            <option key={o.value || 'default'} value={o.value} disabled={o.disabled}>
                              {o.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    {busy === r.name && <Spinner />}
                  </label>
                </li>
              )
            })}
          </ul>
          <h3 className="rm-section faint xsmall">{tr('Images')}</h3>
          <RelayCard
            client={client}
            providers={providers}
            relay={relay.user}
            workspaceRelay={relay.workspace}
            onSaved={(n) => {
              setNote(n)
              void load()
              onRelayChange?.()
            }}
          />
          <div className="rm-foot faint xsmall">
            {tj('Saved in {file} under {models} and {relay}, for every workspace. Applies from the next Task call; sub-agents already running keep their model. Each chat keeps its own main model.', {
              file: <span className="mono">{shownFile ?? '~/.ode/settings.json'}</span>,
              models: <span className="mono">agentModels</span>,
              relay: <span className="mono">vision.relay</span>,
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
