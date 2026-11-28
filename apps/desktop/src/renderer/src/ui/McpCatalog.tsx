// BL-383 / BL-383b / BL-383c: Extensions → MCP catalog. Curated MCP servers (pinned versions) with one-click add / remove,
// keyed / multi-secret (key in vault, never settings.json), remote HTTP, Test / Test all, per-workspace off, health history.
import type { AgentClient } from '@ode/client'
import type { McpPresetCheckResponse, McpPresetsResponse, McpPresetView, McpResponse } from '@ode/server'
import { CircleAlert, ExternalLink, FlaskConical, FolderX, KeyRound, Plug, Plus, Search, ShieldCheck, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { t } from '../i18n'
import { CATALOG_CATEGORIES, CATEGORY_LABEL, catalogCounts, catalogStatus, filterPresets, healthSummary, presetKeyFields, runnerOk } from '../lib/mcp-catalog'
import { Spinner } from './Tool'

export interface McpCatalogProps {
  client: AgentClient
  /** open project folder — enables per-workspace off */
  cwd?: string
  mcp?: McpResponse
  onNote(msg: string): void
  /** a server was added / removed: reload the workspace's MCP list */
  onChanged(): void
  onOpenServer(name: string): void
}

export function McpCatalogView(p: McpCatalogProps) {
  const { client, cwd } = p
  const [data, setData] = useState<McpPresetsResponse>()
  const [error, setError] = useState<string>()
  const [cat, setCat] = useState('')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [checks, setChecks] = useState<Record<string, McpPresetCheckResponse>>({})
  const [checking, setChecking] = useState<Set<string>>(new Set())
  const [openTools, setOpenTools] = useState<string | null>(null)
  const [checkAllBusy, setCheckAllBusy] = useState(false)
  /** draftKeys[`${presetId}:${vaultId}`] */
  const [draftKeys, setDraftKeys] = useState<Record<string, string>>({})
  const [vaultOk, setVaultOk] = useState(false)

  const load = useCallback(async () => {
    try {
      setData(await client.mcpPresets(cwd))
      setError(undefined)
    } catch (e: any) {
      setError(String(e?.message ?? e))
    }
  }, [client, cwd])
  useEffect(() => void load(), [load])
  useEffect(() => {
    void window.agent?.keys?.status().then(
      (s) => setVaultOk(!!s?.available),
      () => setVaultOk(false),
    )
  }, [])

  const list = data?.presets ?? []
  const shown = useMemo(() => filterPresets(list, cat, q), [list, cat, q])
  const live = new Map((p.mcp?.servers ?? []).map((s) => [s.name, s]))
  const counts = catalogCounts(list, p.mcp?.servers)
  const have = { npx: !!data?.npx, uvx: !!data?.uvx }

  async function setAdded(pr: McpPresetView, on: boolean) {
    setBusy(pr.id)
    try {
      setData(await client.setMcpPreset(pr.id, on, pr.values))
      p.onNote(on ? t('Added {name}. New chats can use its tools.', { name: t(pr.name) }) : t('Removed {name}', { name: t(pr.name) }))
      p.onChanged()
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }
  async function setWorkspaceOff(pr: McpPresetView, off: boolean) {
    if (!cwd) return
    setBusy(`ws:${pr.id}`)
    try {
      setData(await client.setMcpPresetWorkspace(pr.id, cwd, off))
      p.onNote(off ? t('Off for this folder: {name}', { name: t(pr.name) }) : t('On for this folder: {name}', { name: t(pr.name) }))
      p.onChanged()
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }
  async function test(pr: McpPresetView) {
    setChecking((s) => new Set(s).add(pr.id))
    try {
      const r = await client.checkMcpPreset(pr.id)
      setChecks((c) => ({ ...c, [pr.id]: r }))
      if (r.health) setData((d) => (d ? { ...d, presets: d.presets.map((x) => (x.id === pr.id ? { ...x, health: r.health } : x)) } : d))
      if (r.ok) setOpenTools(pr.id)
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setChecking((s) => {
        const n = new Set(s)
        n.delete(pr.id)
        return n
      })
    }
  }
  async function testAll() {
    setCheckAllBusy(true)
    try {
      const r = await client.checkAllMcpPresets()
      setChecks(Object.fromEntries(r.results.map((x) => [x.id, x])))
      setData((d) => {
        if (!d) return d
        const by = new Map(r.results.map((x) => [x.id, x.health]))
        return { ...d, presets: d.presets.map((x) => (by.get(x.id) ? { ...x, health: by.get(x.id) } : x)) }
      })
      p.onNote(t('Tested {ok} ok · {failed} failed · {skipped} need a key', { ok: r.ok, failed: r.failed, skipped: r.skipped }))
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setCheckAllBusy(false)
    }
  }
  async function saveKey(pr: McpPresetView, vaultId: string) {
    const draftKey = `${pr.id}:${vaultId}`
    const raw = draftKeys[draftKey]?.trim() ?? ''
    if (!raw || !window.agent?.keys) return
    setBusy(`key:${draftKey}`)
    try {
      await window.agent.keys.set(vaultId, raw)
      setDraftKeys((d) => ({ ...d, [draftKey]: '' }))
      await new Promise((r) => setTimeout(r, 120))
      await load()
      p.onNote(t('Key saved for {name} (kept in the OS keychain)', { name: t(pr.name) }))
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }
  async function clearKey(pr: McpPresetView, vaultId: string) {
    if (!window.agent?.keys) return
    const draftKey = `${pr.id}:${vaultId}`
    setBusy(`key:${draftKey}`)
    try {
      await window.agent.keys.clear(vaultId)
      await new Promise((r) => setTimeout(r, 120))
      await load()
      p.onNote(t('Key removed for {name}', { name: t(pr.name) }))
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="skl mcpc" data-testid="mcp-catalog">
      <div className="mkt-head">
        <div className="mkt-head-id">
          <h3>{t('MCP catalog')}</h3>
          <div className="faint xsmall">{t('Well-known MCP servers, one click to add. Versions are pinned; keyed servers keep the key in the vault, never in settings. Every tool call still asks first.')}</div>
        </div>
        <button className="btn sm" data-act="check-all" disabled={checkAllBusy || !list.length} onClick={() => void testAll()} title={t('Start each server once, list its tools, stop it')}>
          {checkAllBusy ? <Spinner /> : <FlaskConical size={13} />} {t('Test all')}
        </button>
        <span className="grow" />
        <label className="search-field mkt-search">
          <Search size={13} />
          <input placeholder={t('Search MCP servers')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('Search MCP servers')} />
          {q && (
            <button className="icon-btn xs" onClick={() => setQ('')} aria-label={t('Clear search')}>
              <X size={12} />
            </button>
          )}
        </label>
      </div>
      <div className="mcpc-bar">
        <div className="mcpc-chips" role="tablist" aria-label={t('Categories')}>
          <button role="tab" aria-selected={!cat} className={`mcpc-chip ${!cat ? 'on' : ''}`} onClick={() => setCat('')}>
            {t('All')} <span className="skl-count">{list.length}</span>
          </button>
          {CATALOG_CATEGORIES.filter((c) => list.some((x) => x.category === c)).map((c) => (
            <button key={c} role="tab" aria-selected={cat === c} data-cat={c} className={`mcpc-chip ${cat === c ? 'on' : ''}`} onClick={() => setCat(c)}>
              {t(CATEGORY_LABEL[c] ?? c)} <span className="skl-count">{list.filter((x) => x.category === c).length}</span>
            </button>
          ))}
        </div>
        <span className="grow" />
        {data && (
          <span className="faint xsmall mcpc-counts" data-testid="mcp-catalog-counts">
            {t('{added} added · {running} running here', { added: counts.added, running: counts.running })}
            {counts.keyed > 0 ? ` · ${t('{n} need a key', { n: counts.keyed })}` : ''}
            {counts.workspaceOff > 0 ? ` · ${t('{n} off in this folder', { n: counts.workspaceOff })}` : ''}
          </span>
        )}
      </div>
      {data && (!data.npx || !data.uvx) && (
        <div className="ext-banner warn mcpc-runner" role="note">
          <CircleAlert size={14} />
          <span>{!data.npx && !data.uvx ? t('Node.js (npx) and uv (uvx) were not found. Install them to start these servers.') : !data.npx ? t('Node.js (npx) was not found. Servers marked npx need it.') : t('uv (uvx) was not found. Servers marked uvx need it (pip install uv).')}</span>
        </div>
      )}
      {error && (
        <div className="ext-banner err" role="alert">
          <CircleAlert size={14} /> <span className="ext-preline">{error}</span>
          <span className="grow" />
          <button className="icon-btn xs" onClick={() => setError(undefined)} aria-label={t('Dismiss')}>
            <X size={12} />
          </button>
        </div>
      )}
      {!data && !error && (
        <div className="ext-empty">
          <Spinner /> {t('Loading…')}
        </div>
      )}
      {data && !shown.length && (
        <div className="ext-empty">
          <Plug size={28} />
          <div>{t('No MCP servers match “{q}”', { q })}</div>
        </div>
      )}
      <div className="mcpc-grid">
        {shown.map((pr) => {
          const st = catalogStatus(pr, { live: live.get(pr.server), runnerOk: runnerOk(pr, have), check: checks[pr.id], checking: checking.has(pr.id) })
          const check = checks[pr.id]
          const liveSrv = live.get(pr.server)
          const keys = presetKeyFields(pr)
          const hist = healthSummary(pr.health ?? check?.health, 5)
          return (
            <article
              key={pr.id}
              className={`mcpc-card tone-${st.tone} ${pr.enabled ? 'added' : ''} ${pr.workspaceOff ? 'workspace-off' : ''}`}
              data-preset={pr.id}
              data-needs-key={pr.needsKey ? '1' : undefined}
              data-has-key={pr.hasKey ? '1' : undefined}
              data-workspace-off={pr.workspaceOff ? '1' : undefined}
            >
              <div className="mcpc-top">
                <span className={`ext-avatar k-mcp t-${(pr.id.charCodeAt(0) % 6) + 1}`} aria-hidden>
                  <Plug size={15} />
                </span>
                <div className="mcpc-id">
                  <div className="mcpc-name">{t(pr.name)}</div>
                  <div className="faint xsmall mono ellipsis" title={pr.runner === 'http' ? pr.package : `${pr.package}@${pr.version}`}>
                    {pr.runner === 'http' ? t('remote HTTP') : `${pr.package} · ${pr.version}`}
                  </div>
                </div>
                <span className={`ext-pill ${st.tone}`} data-status>
                  {st.tone === 'busy' ? <Spinner size={9} /> : <span className="ext-dot" />}
                  {t(st.label, st.vars)}
                </span>
              </div>
              <p className="mcpc-desc clamp3">{t(pr.description)}</p>
              <div className="mcpc-facts">
                <span className="skl-tag">{t(CATEGORY_LABEL[pr.category] ?? pr.category)}</span>
                <span className="skl-tag muted mono">{pr.runner}</span>
                <span className="skl-tag muted">{pr.license}</span>
                {pr.needsKey && (
                  <span className="skl-tag muted">
                    <KeyRound size={11} /> {t('Needs a key')}
                  </span>
                )}
                <span className="mcpc-access faint xsmall" title={t('What it can touch')}>
                  <ShieldCheck size={12} /> {t(pr.access)}
                </span>
              </div>
              {keys.map((s) => {
                const draftKey = `${pr.id}:${s.vaultId}`
                return (
                  <div key={s.vaultId} className="mcpc-key" data-testid={`mcp-key-${pr.id}-${s.vaultId}`}>
                    <label className="faint xsmall">
                      {t(s.label)} <span className="faint">· {t('kept in the OS keychain')}</span>
                    </label>
                    <div className="mcpc-key-row">
                      <input
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={draftKeys[draftKey] ?? ''}
                        onChange={(e) => setDraftKeys((d) => ({ ...d, [draftKey]: e.target.value }))}
                        placeholder={pr.hasKey ? t('Saved — paste a new one to replace') : s.env}
                        aria-label={t(s.label)}
                        disabled={!window.agent?.keys || !vaultOk || busy === `key:${draftKey}`}
                      />
                      <button type="button" className="btn sm" data-act="save-key" data-vault={s.vaultId} disabled={!window.agent?.keys || !vaultOk || !(draftKeys[draftKey] ?? '').trim() || busy === `key:${draftKey}`} onClick={() => void saveKey(pr, s.vaultId)}>
                        {busy === `key:${draftKey}` ? <Spinner /> : t('Save')}
                      </button>
                      {pr.hasKey && (
                        <button type="button" className="btn sm ghost" data-act="clear-key" data-vault={s.vaultId} disabled={busy === `key:${draftKey}`} onClick={() => void clearKey(pr, s.vaultId)}>
                          {t('Remove key')}
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
              {keys.length > 0 && !(window.agent?.keys && vaultOk) && (
                <span className="faint xsmall">{t('Storing secrets needs the desktop app with an OS keychain.')}</span>
              )}
              {hist.length > 0 && (
                <div className="mcpc-health" data-testid={`mcp-health-${pr.id}`} title={t('Recent tests')}>
                  {hist.map((h, i) => (
                    <span key={`${h.at}-${i}`} className={`mcpc-health-dot ${h.ok ? 'ok' : 'err'}`} title={`${h.ok ? 'ok' : 'fail'} · ${(h.ms / 1000).toFixed(1)}s · ${new Date(h.at).toLocaleString()}${h.error ? ` · ${h.error}` : ''}`}>
                      {h.ok ? '✓' : '✗'}
                    </span>
                  ))}
                  <span className="faint xsmall">{t('Last {n} tests', { n: hist.length })}</span>
                </div>
              )}
              {check && !check.ok && check.error && <pre className="out err mcpc-err">{check.error}</pre>}
              {openTools === pr.id && check?.ok && (
                <div className="mcpc-tools" data-testid={`mcp-tools-${pr.id}`}>
                  {check.tools.slice(0, 12).map((x) => (
                    <span key={x.tool} className="ext-tag mono" title={x.description}>
                      {x.tool}
                    </span>
                  ))}
                  {check.tools.length > 12 && <span className="faint xsmall">{t('+{n} more', { n: check.tools.length - 12 })}</span>}
                </div>
              )}
              <div className="mcpc-acts">
                {pr.enabled ? (
                  <button className="btn sm ghost" data-act="remove" disabled={busy === pr.id} onClick={() => void setAdded(pr, false)}>
                    {busy === pr.id ? <Spinner /> : <Trash2 size={13} />} {t('Remove')}
                  </button>
                ) : (
                  <button className="btn sm primary" data-act="add" disabled={busy === pr.id} onClick={() => void setAdded(pr, true)}>
                    {busy === pr.id ? <Spinner /> : <Plus size={13} />} {t('Add')}
                  </button>
                )}
                {pr.enabled && cwd && (
                  <button
                    className={`btn sm ${pr.workspaceOff ? '' : 'ghost'}`}
                    data-act="workspace-off"
                    disabled={busy === `ws:${pr.id}`}
                    onClick={() => void setWorkspaceOff(pr, !pr.workspaceOff)}
                    title={t('Turn off for this project folder without removing it globally')}
                  >
                    {busy === `ws:${pr.id}` ? <Spinner /> : <FolderX size={13} />} {pr.workspaceOff ? t('Enable here') : t('Off in this folder')}
                  </button>
                )}
                <button className="btn sm" data-act="test" disabled={checking.has(pr.id) || !runnerOk(pr, have) || (!!pr.needsKey && !pr.hasKey)} onClick={() => (check?.ok && openTools !== pr.id ? setOpenTools(pr.id) : void test(pr))} title={t('Start it once, list its tools, stop it')}>
                  <FlaskConical size={13} /> {t('Test')}
                </button>
                {pr.enabled && liveSrv && !pr.workspaceOff && (
                  <button className="btn sm ghost" onClick={() => p.onOpenServer(pr.server)}>
                    {t('Tools')}
                  </button>
                )}
                <span className="grow" />
                <a className="icon-btn" href={pr.homepage} target="_blank" rel="noreferrer" title={t('Project page')} aria-label={t('Project page of {name}', { name: t(pr.name) })}>
                  <ExternalLink size={13} />
                </a>
              </div>
            </article>
          )
        })}
      </div>
    </div>
  )
}
