// PS-a 预设: pick a preset for a new chat in one click, switch a running chat after seeing exactly what changes, and
// 「存为预设」 from the chat. Opened from the palette or `/preset`; mounted by the always-on RiskSwitchesHost, so App.tsx
// gets no new lines. A preset never turns on Full access or Auto-review — the panel says so.
import type { AgentClient } from '@ode/client'
import type { ChatPreset, PresetPreviewResponse, PresetsResponse, PresetToolGroup, SessionPresetResponse } from '@ode/server'
import { ArrowRight, BookmarkPlus, Layers, ShieldCheck, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { serverError } from '../lib/core-text'
import { changeRow, closePresets, groupedPresets, groupText, presetDesc, presetName, presetsUi, presetSummary, reasonText, saveSummary, setPresetsTab, TOOL_GROUPS, type PresetsTab } from '../lib/presets'
import { Spinner } from './Tool'
import './presets.css'

export type PresetsClient = Pick<AgentClient, 'presets' | 'savePreset' | 'deletePreset' | 'sessionPreset' | 'previewPreset' | 'applyPreset' | 'clearPreset'>

export function PresetsHost({ client }: { client: PresetsClient | undefined }) {
  const ui = useSyncExternalStore(presetsUi.subscribe, presetsUi.get)
  if (!ui.open || !client) return null
  return <PresetsPanel key={`${ui.sessionId ?? ''}|${ui.pick ?? ''}`} client={client} sessionId={ui.sessionId} cwd={ui.cwd} tab={ui.tab} pick={ui.pick} onTab={setPresetsTab} onClose={closePresets} />
}

export function PresetsPanel(props: { client: PresetsClient; sessionId?: string; cwd?: string; tab: PresetsTab; pick?: string; onTab(t: PresetsTab): void; onClose(): void }) {
  const { client, sessionId, tab } = props
  const [list, setList] = useState<PresetsResponse>()
  const [cur, setCur] = useState<SessionPresetResponse>()
  const [sel, setSel] = useState<string>()
  const [preview, setPreview] = useState<PresetPreviewResponse>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [note, setNote] = useState<string>()
  const run = useCallback(async (f: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await f()
      setError(undefined)
    } catch (e: any) {
      setError(serverError(e.message))
    } finally {
      setBusy(false)
    }
  }, [])
  const reload = useCallback(async () => {
    const [l, c] = await Promise.all([client.presets(sessionId ? { session: sessionId } : { cwd: props.cwd }), sessionId ? client.sessionPreset(sessionId) : Promise.resolve(undefined)])
    setList(l)
    setCur(c)
    return l
  }, [client, sessionId, props.cwd])
  useEffect(() => {
    void run(async () => {
      const l = await reload()
      const want = props.pick && l.presets.find((p) => [p.id, p.name, presetName(p)].some((x) => x.toLowerCase() === props.pick!.toLowerCase()))
      if (props.pick && !want) setError(t('No preset called “{name}”.', { name: props.pick }))
      setSel(want ? want.id : undefined)
    })
  }, [run, reload, props.pick])
  // the diff follows the selection (nothing changes until you press the button)
  useEffect(() => {
    setPreview(undefined)
    if (!sel || !sessionId) return
    let live = true
    client.previewPreset(sessionId, sel).then((p) => live && setPreview(p), (e) => live && setError(serverError(e.message)))
    return () => void (live = false)
  }, [client, sessionId, sel, cur])
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [props.onClose])

  const presets = list?.presets ?? []
  const selected = presets.find((p) => p.id === sel)
  const current = cur?.preset ? (presets.find((p) => p.id === cur.preset!.id) ?? null) : null
  const apply = () =>
    preview &&
    sessionId &&
    run(async () => {
      try {
        await client.applyPreset(sessionId, { preset: preview.preset.id, key: preview.key })
      } catch (e: any) {
        // the chat changed meanwhile: show the new diff instead of switching blind
        if (e?.code === 'stale' || /changed since the preview/.test(e?.message ?? '')) {
          setPreview(await client.previewPreset(sessionId, preview.preset.id))
          throw new Error(t('The chat changed since you looked. Here is what would change now.'))
        }
        throw e
      }
      setNote(t('Switched to {name}.', { name: presetName(presets.find((p) => p.id === preview.preset.id) ?? preview.preset) }))
      await reload()
    })
  const clear = () =>
    sessionId &&
    run(async () => {
      await client.clearPreset(sessionId)
      setNote(t('This chat no longer uses a preset. Mode, model and effort stay as they are.'))
      await reload()
    })
  const remove = (p: ChatPreset) =>
    run(async () => {
      await client.deletePreset(p.name)
      if (sel === p.id) setSel(undefined)
      setNote(t('Deleted {name}.', { name: p.name }))
      await reload()
    })

  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && props.onClose()} data-testid="presets">
      <div className="sheet ps-panel pop-in" role="dialog" aria-labelledby="ps-title" aria-modal="true">
        <h2 id="ps-title">
          <Layers size={16} /> {t('Presets')}
          <button className="btn ghost icon ps-close" onClick={props.onClose} aria-label={t('Close')}>
            <X size={14} />
          </button>
        </h2>
        <p className="ps-lead">{t('A preset is a model, a mode, custom instructions, the tools that are on and a reasoning effort, saved under one name. Before a chat switches you see what changes.')}</p>
        <div className="ps-safe" data-testid="ps-safe">
          <ShieldCheck size={13} /> {t('A preset never turns on Full access or Auto-review, and a project’s presets can only make things stricter.')}
        </div>

        <div className="ps-tabs" role="tablist">
          {(
            [
              ['pick', t('Switch')],
              ['save', t('Save as preset')],
            ] as const
          ).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={`ps-tab ${tab === id ? 'on' : ''}`} onClick={() => props.onTab(id)} disabled={id === 'save' && !sessionId} data-testid={`ps-tab-${id}`}>
              {label}
            </button>
          ))}
          {sessionId && (
            <span className="ps-current" data-testid="ps-current">
              {t('This chat:')} <b>{cur?.preset ? (current ? presetName(current) : cur.preset.name) : t('no preset')}</b>
              {cur?.preset && (
                <button className="btn ghost xs" onClick={clear} disabled={busy} data-testid="ps-clear">
                  {t('Stop using the preset')}
                </button>
              )}
            </span>
          )}
        </div>

        {note && (
          <div className="ps-note ok" role="status" data-testid="ps-note">
            {note}
          </div>
        )}
        {error && (
          <div className="ps-note err" role="alert" data-testid="ps-error">
            {error}
          </div>
        )}

        {tab === 'pick' ? (
          <div className="ps-body">
            <div className="ps-list" data-testid="ps-list">
              {!list && <Spinner size={14} />}
              {groupedPresets(presets).map((g) => (
                <div key={g.source} className="ps-group">
                  <div className="ps-group-label">{g.label}</div>
                  {g.items.map((p) => (
                    <button key={p.id} className={`ps-item ${sel === p.id ? 'on' : ''} ${cur?.preset?.id === p.id ? 'current' : ''}`} onClick={() => setSel(p.id)} aria-pressed={sel === p.id} data-testid={`ps-item-${p.id}`}>
                      <span className="ps-item-name">
                        {presetName(p)}
                        {cur?.preset?.id === p.id && <span className="ps-tag">{t('in use')}</span>}
                        {p.source === 'project' && <span className="ps-tag">{t('stricter only')}</span>}
                      </span>
                      <span className="ps-item-sub">{presetSummary(p)}</span>
                    </button>
                  ))}
                </div>
              ))}
              {list?.ceiling && <div className="ps-fine">{t('This project caps every preset: at most {mode}{tools}.', { mode: t(list.ceiling.maxMode === 'plan' ? 'Plan' : list.ceiling.maxMode === 'default' ? 'Ask' : list.ceiling.maxMode === 'acceptEdits' ? 'Accept edits' : 'Auto'), tools: list.ceiling.toolsOff?.length ? t(', and {groups} off', { groups: list.ceiling.toolsOff.map(groupText).join('、') }) : '' })}</div>}
              {!!list?.errors.length && <div className="ps-fine err">{list.errors.join('\n')}</div>}
              {!!list?.dropped.length && <div className="ps-fine" data-testid="ps-dropped">{t('Left out of the preset files (only you can turn these on): {keys}', { keys: [...new Set(list.dropped.map((d) => d.key))].join(', ') })}</div>}
            </div>
            <div className="ps-detail" data-testid="ps-detail">
              {!selected ? (
                <div className="ps-empty">{t('Pick a preset to see what it changes.')}</div>
              ) : (
                <>
                  <div className="ps-detail-head">
                    <div className="ps-detail-name">{presetName(selected)}</div>
                    {selected.source === 'user' && (
                      <button className="btn ghost xs" onClick={() => remove(selected)} disabled={busy} title={t('Delete this preset')} data-testid="ps-delete">
                        <Trash2 size={12} /> {t('Delete')}
                      </button>
                    )}
                  </div>
                  {presetDesc(selected) && <div className="ps-desc">{presetDesc(selected)}</div>}
                  {selected.notes?.map((n) => (
                    <div key={n} className="ps-fine">
                      {reasonText(n)}
                    </div>
                  ))}
                  {!sessionId ? (
                    <div className="ps-empty">{t('Open a chat to switch it to this preset.')}</div>
                  ) : !preview ? (
                    <Spinner size={14} />
                  ) : (
                    <>
                      <div className="ps-diff-title">{preview.changes.length ? t('What changes in this chat') : t('Nothing changes: this chat already runs like this.')}</div>
                      <ul className="ps-diff" data-testid="ps-diff">
                        {preview.changes.map((c) => {
                          const r = changeRow(c)
                          return (
                            <li key={c.field} className={`ps-row ${r.effect}`} data-testid={`ps-change-${c.field}`}>
                              <span className="ps-row-label">{r.label}</span>
                              <span className="ps-row-val">
                                <span className="ps-row-from">{r.from}</span>
                                <ArrowRight size={12} className="ps-row-arrow" />
                                <span className="ps-row-to" title={r.to}>
                                  {r.to}
                                </span>
                              </span>
                              {r.badge && <span className={`ps-badge ${r.effect}`}>{r.badge}</span>}
                            </li>
                          )
                        })}
                      </ul>
                      {preview.blocked.map((b) => (
                        <div key={b.field + b.reason} className="ps-blocked" data-testid="ps-blocked">
                          {reasonText(b.reason)}
                        </div>
                      ))}
                      <div className="ps-actions">
                        <button className="btn primary" onClick={apply} disabled={busy || (!preview.changes.length && cur?.preset?.id === preview.preset.id)} data-testid="ps-apply">
                          {preview.fresh ? t('Use this preset') : t('Switch to this preset')}
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        ) : (
          sessionId && <SaveForm client={client} sessionId={sessionId} cur={cur} limits={list?.limits} busy={busy} run={run} onSaved={async (name) => (setNote(t('Saved as preset “{name}”.', { name })), props.onTab('pick'), await reload(), setSel(name))} />
        )}
      </div>
    </div>
  )
}

function SaveForm(props: {
  client: PresetsClient
  sessionId: string
  cur?: SessionPresetResponse
  limits?: PresetsResponse['limits']
  busy: boolean
  run(f: () => Promise<unknown>): Promise<void>
  onSaved(name: string): Promise<unknown>
}) {
  const now = props.cur?.now
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [instructions, setInstructions] = useState(now?.instructions ?? '')
  const [off, setOff] = useState<PresetToolGroup[]>((now?.toolsOff ?? []) as PresetToolGroup[])
  useEffect(() => {
    setInstructions(now?.instructions ?? '')
    setOff((now?.toolsOff ?? []) as PresetToolGroup[])
  }, [now?.instructions, now?.toolsOff?.join(',')])
  const sum = useMemo(() => saveSummary(now), [now])
  const max = props.limits ?? { name: 40, description: 200, instructions: 4000, presets: 50 }
  const save = () =>
    props.run(async () => {
      if (!now) return
      const r = await props.client.savePreset({ name: name.trim(), ...(desc.trim() ? { description: desc.trim() } : {}), model: now.model, ...(now.mode !== 'fullAccess' ? { mode: now.mode } : {}), ...(now.thinking ? { thinking: now.thinking } : {}), ...(instructions.trim() ? { instructions } : {}), toolsOff: off })
      await props.onSaved(r.preset.name)
    })
  return (
    <div className="ps-save" data-testid="ps-save">
      <p className="ps-desc">{t('Saves this chat’s settings under a name, to pick for any chat later.')}</p>
      <label className="ps-field">
        <span>{t('Name')}</span>
        <input value={name} maxLength={max.name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. Careful refactor')} data-testid="ps-name" />
      </label>
      <label className="ps-field">
        <span>{t('Description (optional)')}</span>
        <input value={desc} maxLength={max.description} onChange={(e) => setDesc(e.target.value)} data-testid="ps-desc" />
      </label>
      <div className="ps-saved-rows">
        {sum.rows.map(([k, v]) => (
          <div key={k} className="ps-kv">
            <span>{k}</span>
            <b>{v}</b>
          </div>
        ))}
      </div>
      {sum.dropped.map((d) => (
        <div key={d} className="ps-blocked">
          {d}
        </div>
      ))}
      <label className="ps-field">
        <span>{t('Custom instructions')}</span>
        <textarea value={instructions} maxLength={max.instructions} rows={4} onChange={(e) => setInstructions(e.target.value)} placeholder={t('What the agent should always keep in mind in this kind of chat')} data-testid="ps-instructions" />
      </label>
      <div className="ps-field">
        <span>{t('Tools that are on')}</span>
        <div className="ps-groups" role="group">
          {TOOL_GROUPS.map((g) => {
            const on = !off.includes(g)
            return (
              <button key={g} className={`ps-chip ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => setOff(on ? [...off, g] : off.filter((x) => x !== g))} data-testid={`ps-group-${g}`}>
                {groupText(g)}
              </button>
            )
          })}
        </div>
        <span className="ps-fine">{t('A preset can only switch tools off; it never adds a tool this chat does not have.')}</span>
      </div>
      <div className="ps-actions">
        <button className="btn primary" onClick={save} disabled={props.busy || !name.trim() || !now} data-testid="ps-save-btn">
          <BookmarkPlus size={13} /> {t('Save preset')}
        </button>
      </div>
    </div>
  )
}
