// BL-081 Extensions page: plugins, skills, MCP servers and sub-agent roles in one place, with a detail page per plugin.
import type { AgentClient } from '@ode/client'
import type { McpResponse, PluginOp, PluginPreviewResponse, PluginSummary, PluginsResponse, RoleSummary, SkillSummary } from '@ode/server'
import { ArrowLeft, Blocks, BookMarked, Boxes, Bot, Check, CircleAlert, ClipboardCopy, Download, FolderGit2, KeyRound, LayoutGrid, MessageSquareText, Package, Plug, Plus, RefreshCw, RotateCw, Search, Sparkles, SquareSlash, Trash2, TriangleAlert, Webhook, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { relTime } from '../lib/dates'
import { attentionItems, buildCatalog, CATEGORIES, cliHints, countByCategory, displayName, filterCatalog, monogram, opProgress, opSteps, opSummary, parseSourceInput, pluginState, previewFacts, previewNotice, shortSource, skillDiff, tintOf, toggleNote, withSkillToggled, type ExtCategory, type ExtItem, type ExtKind } from '../lib/extensions'
import { installTrustLabel } from '../lib/plugin-hooks'
import { SkillsLibraryView } from './SkillsLibrary'
import { McpCatalogView } from './McpCatalog'
import { PluginHooks } from './PluginHooks'
import { Spinner } from './Tool'
import { t, tn } from '../i18n'
import { tj } from '../i18n/react'
import { pluginError } from '../lib/plugin-errors'
import { baseName } from '../lib/paths'
import { capabilitiesSummary } from '../lib/plugin-caps'

const KIND_ICON: Record<ExtKind, (s: number) => ReactNode> = {
  plugin: (s) => <Package size={s} />,
  skill: (s) => <Sparkles size={s} />,
  mcp: (s) => <Plug size={s} />,
  agent: (s) => <Bot size={s} />,
}
const CAT_ICON: Record<ExtCategory, ReactNode> = { all: <LayoutGrid size={15} />, plugins: <Package size={15} />, skills: <Sparkles size={15} />, mcp: <Plug size={15} />, agents: <Bot size={15} /> }
export const SECTION: Record<ExtKind, string> = { plugin: 'Plugins', skill: 'Skills', mcp: 'MCP servers', agent: 'Agents' }
export const KIND_LABEL: Record<ExtKind, string> = { plugin: 'Plugin', skill: 'Skill', mcp: 'MCP server', agent: 'Agent' }

export interface ExtensionsProps {
  client: AgentClient
  cwd?: string
  home?: string
  mcp?: McpResponse
  skills?: SkillSummary[]
  used?: Set<string>
  initialCategory?: ExtCategory
  /** BL-386: open directly on the Skills library pane */
  initialLibrary?: boolean
  /** put text in the composer and close the page */
  onUse(text: string): void
  /** plugin or skill switches changed what sessions load: reload the skills list */
  onChanged(): void
  onRestartMcp?(name: string): void
  onClose(): void
}

export function ExtensionsPage(p: ExtensionsProps) {
  const { client, cwd } = p
  const [cat, setCat] = useState<ExtCategory>(p.initialCategory ?? 'all')
  const [q, setQ] = useState('')
  const [plugins, setPlugins] = useState<PluginsResponse>()
  const [roles, setRoles] = useState<RoleSummary[]>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string>()
  const [adding, setAdding] = useState(false)
  // the source the installer was opened with
  const [library, setLibrary] = useState(!!p.initialLibrary)
  // BL-383: MCP catalog view
  const [catalog, setCatalog] = useState(false)
  const [installFrom, setInstallFrom] = useState<string>()
  const searchRef = useRef<HTMLInputElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  useEffect(() => {
    // scroll methods return a promise in recent Chromium: never hand it to React as a cleanup
    void mainRef.current?.scrollTo?.({ top: 0 })
  }, [open, adding])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [pl, ro] = await Promise.all([client.plugins(cwd), cwd ? client.roles(cwd).then((r) => r.roles) : Promise.resolve([] as RoleSummary[])])
      setPlugins(pl)
      setRoles(ro)
      setError(undefined)
    } catch (e: any) {
      setError(pluginError(e.message))
    } finally {
      setLoading(false)
    }
  }, [client, cwd])
  useEffect(() => void load(), [load])
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (adding) (setAdding(false), setInstallFrom(undefined))
        else if (open) setOpen(null)
        else if (library) setLibrary(false)
        else if (catalog) setCatalog(false)
        else p.onClose()
      } else if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault()
        setOpen(null)
        setAdding(false)
        setLibrary(false)
        setCatalog(false)
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [open, adding, library, catalog, p.onClose])
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(undefined), 5000)
    return () => clearTimeout(t)
  }, [note])

  const items = useMemo(() => buildCatalog({ plugins, skills: p.skills, mcp: p.mcp, roles, cwd, home: p.home, used: p.used }), [plugins, p.skills, p.mcp, roles, cwd, p.home, p.used])
  const counts = countByCategory(items)
  const shown = filterCatalog(items, cat, q)
  const attention = attentionItems(items)
  const openItem = open ? items.find((i) => i.id === open) : undefined
  const openPlugin = openItem?.kind === 'plugin' ? plugins?.installed.find((x) => x.name === openItem.name) : undefined

  async function toggle(pl: PluginSummary, enabled: boolean, skill?: string) {
    const key = skill ? `${pl.name}/${skill}` : pl.name
    setBusy(key)
    // optimistic, then the server's answer
    const apply = (next: PluginSummary) => setPlugins((r) => r && { ...r, installed: r.installed.map((x) => (x.name === next.name ? next : x)) })
    if (skill) apply(withSkillToggled(pl, skill, enabled))
    else apply({ ...pl, enabled, status: enabled ? 'enabled' : 'disabled' })
    try {
      const r = await client.setPluginEnabled(pl.name, enabled, skill)
      if (r.plugin) apply(r.plugin)
      if (!skill) await load()
      setNote(toggleNote(pl, enabled, skill))
      p.onChanged()
    } catch (e: any) {
      apply(pl)
      setError(pluginError(e.message))
    } finally {
      setBusy(null)
    }
  }

  /** an install / update / remove finished: reload the page and the skills list */
  async function changed(msg?: string) {
    await load()
    if (msg) setNote(msg)
    p.onChanged()
  }
  const goto = (id: string | null) => (setAdding(false), setInstallFrom(undefined), setOpen(id))
  const addPlugin = (from?: string) => (setOpen(null), setInstallFrom(from), setAdding(true))
  /** BL-387b: one-click Update from the Plugins list (runs updatePlugin). */
  async function quickUpdate(name: string) {
    setBusy(`update:${name}`)
    try {
      const started = await client.updatePlugin(name)
      const fin = await client.waitPluginOp(started)
      if (fin.status === 'done') await changed(opSummary(fin))
      else setError(pluginError(fin.error || t('Update failed')))
    } catch (e: any) {
      setError(pluginError(e.message))
    } finally {
      setBusy(null)
    }
  }

  const folder = cwd ? baseName(cwd) : undefined
  return (
    <div className="overlay ext-overlay" onPointerDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="ext-page pop-in" role="dialog" aria-label={t('Extensions')} aria-modal="true">
        <header className="ext-head">
          <div className="ext-title">
            <span className="ext-title-icon">
              <Blocks size={16} />
            </span>
            <div>
              <h2>{t('Extensions')}</h2>
              <div className="faint xsmall">{folder ? tj('What sessions in {folder} can use', { folder: <span className="mono">{folder}</span> }) : t('Installed plugins')}</div>
            </div>
          </div>
          <span className="grow" />
          <label className="search-field ext-search">
            <Search size={13} />
            <input ref={searchRef} placeholder={t('Search extensions')} value={q} onChange={(e) => (setQ(e.target.value), setLibrary(false), setCatalog(false), goto(null))} aria-label={t('Search extensions')} />
            {q ? (
              <button className="icon-btn xs" onClick={() => setQ('')} aria-label={t('Clear search')}>
                <X size={12} />
              </button>
            ) : (
              <kbd className="kbd">/</kbd>
            )}
          </label>
          <button className={`btn sm primary ext-add-btn ${adding ? 'on' : ''}`} onClick={() => addPlugin()} aria-pressed={adding && !installFrom}>
            <Plus size={14} /> {t('Add plugin')}
          </button>
          <button className="icon-btn sm" onClick={() => void load()} title={t('Reload')} aria-label={t('Reload extensions')} disabled={loading}>
            {loading ? <Spinner /> : <RotateCw size={14} />}
          </button>
          <button className="icon-btn sm" onClick={p.onClose} title={t('Close (Esc)')} aria-label={t('Close extensions')}>
            <X size={15} />
          </button>
        </header>
        <div className="ext-body">
          <nav className="ext-nav" aria-label={t('Extension categories')}>
            {CATEGORIES.map((c) => (
              <button key={c.id} data-cat={c.id} className={cat === c.id && !open && !adding && !library && !catalog ? 'on' : ''} aria-current={cat === c.id && !library && !catalog} onClick={() => (setCat(c.id), setLibrary(false), setCatalog(false), goto(null))}>
                {CAT_ICON[c.id]}
                <span>{t(c.label)}</span>
                <span className="grow" />
                <span className="ext-count">{counts[c.id]}</span>
              </button>
            ))}
            <div className="ext-nav-sep" role="presentation" />
            <button data-cat="library" className={library && !open && !adding ? 'on' : ''} aria-current={library} onClick={() => (setLibrary(true), setCatalog(false), goto(null))}>
              <BookMarked size={15} />
              <span>{t('Library')}</span>
            </button>
            <button data-cat="mcp-catalog" className={catalog && !open && !adding ? 'on' : ''} aria-current={catalog} onClick={() => (setCatalog(true), setLibrary(false), goto(null))}>
              <Boxes size={15} />
              <span>{t('MCP catalog')}</span>
            </button>
            <button className={`ext-install ${adding ? 'on' : ''}`} onClick={() => addPlugin()}>
              <span className="ext-install-icon">
                <Download size={14} />
              </span>
              <span>
                <span className="ext-install-title">{t('Add a plugin')}</span>
                <span className="faint xsmall">{t('From a folder or a git URL. Previewed before anything is installed.')}</span>
              </span>
            </button>
          </nav>
          <main ref={mainRef} className="ext-main" aria-live="polite">
            {note && (
              <div className="ext-note" role="status">
                <Check size={13} /> {note}
              </div>
            )}
            {error && (
              <div className="ext-banner err" role="alert">
                <TriangleAlert size={14} /> {error}
                <span className="grow" />
                <button className="icon-btn xs" onClick={() => setError(undefined)} aria-label={t('Dismiss')}>
                  <X size={12} />
                </button>
              </div>
            )}
            {adding ? (
              <Installer key={installFrom ?? ''} client={client} home={p.home} initialSource={installFrom} backLabel={t('All extensions')} onCancel={() => (setAdding(false), setInstallFrom(undefined))} onInstalled={() => void changed()} onOpen={(name) => (goto(`plugin:${name}`))} />
            ) : openPlugin ? (
              <PluginDetail key={openPlugin.name} client={client} plugin={openPlugin} res={plugins} mcp={p.mcp} home={p.home} busy={busy} onBack={() => setOpen(null)} onToggle={toggle} onUse={p.onUse} onOpen={setOpen} onChanged={(msg) => void changed(msg)} onRemoved={(msg) => (setOpen(null), void changed(msg))} onError={setError} />
            ) : openItem ? (
              <ItemDetail item={openItem} skills={p.skills} mcp={p.mcp} roles={roles} home={p.home} onBack={() => setOpen(null)} onUse={p.onUse} onOpen={setOpen} onRestartMcp={p.onRestartMcp} />
            ) : catalog ? (
              <McpCatalogView client={client} cwd={cwd} mcp={p.mcp} onNote={setNote} onChanged={p.onChanged} onOpenServer={(name) => (setCatalog(false), setOpen(`mcp:${name}`))} />
            ) : library ? (
              <SkillsLibraryView client={client} cwd={cwd} onChanged={() => void changed()} onNote={setNote} onUse={p.onUse} />
            ) : !plugins && !error ? (
              <div className="ext-empty">
                <Spinner /> {t('Loading extensions…')}
              </div>
            ) : (
              <>
                {cat === 'all' && !q && attention.length > 0 && (
                  <div className="ext-attn">
                    <TriangleAlert size={14} />
                    <span>
                      {tn(attention.length, '{n} needs attention:', '{n} need attention:')}
                    </span>
                    {attention.map((i) => (
                      <button key={i.id} className={`ext-attn-chip ${i.tone}`} onClick={() => setOpen(i.id)}>
                        {i.title} · {i.status}
                      </button>
                    ))}
                  </div>
                )}
                {!shown.length && (
                  <div className="ext-empty">
                    {q ? (
                      <>{t('No extensions match “{q}”.', { q })}</>
                    ) : cat === 'plugins' ? (
                      <>
                        {t('No plugins installed yet.')}
                        <div className="ext-empty-actions">
                          <button className="btn sm primary" onClick={() => setAdding(true)}>
                            <Plus size={13} /> {t('Add plugin')}
                          </button>
                        </div>
                      </>
                    ) : cat === 'mcp' ? (
                      <>
                        {t('No MCP servers yet.')}
                        <button className="btn sm primary" data-act="open-mcp-catalog" onClick={() => setCatalog(true)}>
                          <Boxes size={13} /> {t('Browse the MCP catalog')}
                        </button>
                      </>
                    ) : (
                      <>{t('Nothing here yet.')}</>
                    )}
                  </div>
                )}
                {(['plugin', 'skill', 'mcp', 'agent'] as const).map((k) => {
                  const list = shown.filter((i) => i.kind === k)
                  if (!list.length) return null
                  return (
                    <section key={k} className="ext-section">
                      {(cat === 'all' || q) && (
                        <h3 className="ext-section-head">
                          {t(SECTION[k])} <span className="faint">{list.length}</span>
                        </h3>
                      )}
                      <div className="ext-grid">
                        {list.map((i) => {
                          const pl = i.kind === 'plugin' ? plugins?.installed.find((x) => x.name === i.name) : undefined
                          return (
                            <Card
                              key={i.id}
                              item={i}
                              onOpen={() => setOpen(i.id)}
                              toggle={pl && !['modified', 'missing', 'invalid'].includes(pl.status) ? { on: pl.enabled, busy: busy === pl.name, set: (v) => void toggle(pl, v) } : undefined}
                              onUpdate={pl?.updateAvailable ? () => void quickUpdate(pl.name) : undefined}
                              updating={pl ? busy === `update:${pl.name}` : false}
                              updateLabel={pl?.catalogVersion ? t('Update to v{version}', { version: pl.catalogVersion }) : t('Update')}
                            />
                          )
                        })}
                      </div>
                    </section>
                  )
                })}
              </>
            )}
          </main>
        </div>
      </div>
    </div>
  )
}

function Avatar({ name, kind, size = 'md' }: { name: string; kind: ExtKind; size?: 'md' | 'lg' }) {
  return (
    <span className={`ext-avatar ${size} k-${kind} t-${tintOf(name)}`} aria-hidden>
      {kind === 'plugin' ? monogram(name) : KIND_ICON[kind](size === 'lg' ? 20 : 15)}
    </span>
  )
}

function Switch({ on, busy, label, onChange, className = '' }: { on: boolean; busy?: boolean; label: string; onChange(v: boolean): void; className?: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      disabled={busy}
      className={`switch ext-switch ${on ? 'on' : ''} ${busy ? 'busy' : ''} ${className}`}
      onClick={(e) => (e.stopPropagation(), onChange(!on))}
    >
      <span className="knob" />
    </button>
  )
}

function Card({ item, onOpen, toggle, onUpdate, updating, updateLabel }: { item: ExtItem; onOpen(): void; toggle?: { on: boolean; busy: boolean; set(v: boolean): void }; onUpdate?(): void; updating?: boolean; updateLabel?: string }) {
  return (
    <div className={`ext-card tone-${item.tone}`} data-id={item.id} role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget && (e.preventDefault(), onOpen())}>
      <div className="ext-card-top">
        <Avatar name={item.plugin ?? item.name} kind={item.kind} />
        <div className="ext-card-id">
          <div className="ext-card-title ellipsis">{item.title}</div>
          <div className="faint xsmall ellipsis">{item.origin}</div>
        </div>
        {toggle ? <Switch on={toggle.on} busy={toggle.busy} label={t(toggle.on ? 'Turn off {name}' : 'Turn on {name}', { name: item.name })} onChange={toggle.set} /> : item.status ? <StatusPill tone={item.kind === 'agent' ? 'off' : item.tone} label={item.status} /> : null}
      </div>
      <div className="ext-card-desc clamp2">{item.description || <span className="faint">{t('No description')}</span>}</div>
      <div className="ext-card-foot">
        {item.facts.map((f) => (
          <span key={f} className="ext-fact">
            {f}
          </span>
        ))}
        <span className="grow" />
        {onUpdate && (
          <button
            type="button"
            className="btn xs primary"
            data-act="update"
            disabled={updating}
            title={t('Update in place without re-browsing')}
            onClick={(e) => (e.stopPropagation(), onUpdate())}
          >
            {updating ? <Spinner /> : <RefreshCw size={12} />} {updateLabel ?? t('Update')}
          </button>
        )}
        {toggle && item.tone !== 'ok' && item.tone !== 'off' && <StatusPill tone={item.tone} label={item.status} />}
      </div>
    </div>
  )
}

const StatusPill = ({ tone, label }: { tone: string; label: string }) => (
  <span className={`ext-pill ${tone}`}>
    {tone === 'busy' ? <Spinner size={9} /> : <span className="ext-dot" />}
    {label}
  </span>
)

function CopyCode({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="ext-code"
      title={t('Copy')}
      onClick={(e) => {
        e.stopPropagation()
        void navigator.clipboard?.writeText(text).catch(() => {})
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      }}
    >
      <code>{text}</code>
      {copied ? <Check size={12} /> : <ClipboardCopy size={12} />}
    </button>
  )
}

function Section({ title, icon, count, children }: { title: string; icon: ReactNode; count?: number; children: ReactNode }) {
  return (
    <section className="ext-dsec">
      <h3>
        {icon} {title} {count !== undefined && <span className="faint">{count}</span>}
      </h3>
      {children}
    </section>
  )
}

interface PluginDetailProps {
  client: AgentClient
  plugin: PluginSummary
  res?: PluginsResponse
  mcp?: McpResponse
  home?: string
  busy: string | null
  onBack(): void
  onToggle(p: PluginSummary, enabled: boolean, skill?: string): void
  onUse(t: string): void
  onOpen(id: string): void
  onChanged(note?: string): void
  onRemoved(note: string): void
  onError(msg: string): void
}

function PluginDetail({ client, plugin: pl, res, mcp, home, busy, onBack, onToggle, onUse, onOpen, onChanged, onRemoved, onError }: PluginDetailProps) {
  const [op, setOp] = useState<PluginOp>()
  const [confirm, setConfirm] = useState(false)
  const [removing, setRemoving] = useState(false)
  const before = useRef<string[]>([])
  const [diff, setDiff] = useState<{ added: string[]; removed: string[] }>()
  const shown = usePacedOp(op)
  const running = !!op && (op.status === 'running' || shown !== op)
  const abort = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => abort.current?.abort(), [])
  async function update() {
    setConfirm(false)
    setDiff(undefined)
    before.current = pl.skills
    abort.current = new AbortController()
    try {
      const started = await client.updatePlugin(pl.name)
      setOp(started)
      const fin = await client.waitPluginOp(started, setOp, { signal: abort.current.signal })
      setOp(fin)
      if (fin.status === 'done') {
        setDiff(skillDiff(before.current, fin.plugin?.skills ?? []))
        onChanged()
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') onError(e.message)
    }
  }
  async function remove() {
    setRemoving(true)
    try {
      await client.removePlugin(pl.name)
      onRemoved(t('{name} removed. Its source was not touched; sessions stop loading it on their next turn.', { name: pl.name }))
    } catch (e: any) {
      setRemoving(false)
      setConfirm(false)
      onError(e.message)
    }
  }
  const st = pluginState(pl, res)
  const broken = ['modified', 'missing', 'invalid'].includes(pl.status)
  const servers = new Map((mcp?.servers ?? []).map((s) => [s.name, s]))
  const onCount = pl.skillInfo.filter((s) => s.enabled).length
  return (
    <div className="ext-detail">
      <button className="btn sm ghost ext-back" onClick={onBack}>
        <ArrowLeft size={13} /> {t('All extensions')}
      </button>
      <div className="ext-hero">
        <Avatar name={pl.name} kind="plugin" size="lg" />
        <div className="ext-hero-id">
          <h2>{displayName(pl.name)}</h2>
          <div className="faint small ext-hero-meta">
            <span className="mono">{pl.name}</span>
            {pl.version && <span>v{pl.version}</span>}
            {pl.author && <span>{t('by {author}', { author: pl.author })}</span>}
            {pl.license && <span>{pl.license}</span>}
            <span title={pl.installedAt}>{t('installed {when}', { when: relTime(pl.installedAt) })}</span>
          </div>
        </div>
        <span className="grow" />
        <StatusPill tone={st.tone} label={st.label} />
        {!broken && <Switch on={pl.enabled} busy={busy === pl.name} label={t(pl.enabled ? 'Turn off {name}' : 'Turn on {name}', { name: pl.name })} onChange={(v) => onToggle(pl, v)} className="lg" />}
      </div>
      <div className="ext-actions ext-plugin-actions">
        <button className={`btn sm ${broken || pl.updateAvailable ? 'primary' : ''}`} data-act="update" onClick={() => void update()} disabled={running || removing} title={pl.updateAvailable ? t('Update in place without re-browsing') : t('Fetch {source} again and replace the installed copy if it changed', { source: shortSource(pl.source, home) })}>
          {running ? <Spinner /> : <RefreshCw size={13} />} {broken ? t('Reinstall') : pl.updateAvailable ? (pl.catalogVersion ? t('Update to v{version}', { version: pl.catalogVersion }) : t('Update')) : t('Check for update')}
        </button>
        <button className="btn sm ghost danger-text" data-act="remove" onClick={() => setConfirm(true)} disabled={running || removing || confirm}>
          <Trash2 size={13} /> {t('Remove')}
        </button>
        <span className="grow" />
        <span className="faint xsmall ext-src-chip" title={pl.source}>
          {isGitLike(pl.source) ? <FolderGit2 size={12} /> : <Package size={12} />} {shortSource(pl.source, home)}
          {pl.commit && <span className="mono"> @ {pl.commit.slice(0, 7)}</span>}
        </span>
      </div>
      {confirm && (
        <div className="ext-confirm" role="alertdialog" aria-label={t('Remove {name}', { name: pl.name })}>
          <Trash2 size={16} className="ext-confirm-icon" />
          <div className="ext-row-main">
            <div className="ext-confirm-title">{t('Remove {name}?', { name: displayName(pl.name) })}</div>
            <div className="faint small">
              {tj(pl.skills.length ? (pl.skills.length === 1 ? 'Deletes the installed copy and its skill. The source {src} is not touched, so you can add it again later.' : 'Deletes the installed copy and its {n} skills. The source {src} is not touched, so you can add it again later.') : 'Deletes the installed copy. The source {src} is not touched, so you can add it again later.', { n: pl.skills.length, src: <span className="mono">{shortSource(pl.source, home)}</span> })}
            </div>
          </div>
          <button className="btn sm ghost" onClick={() => setConfirm(false)} disabled={removing} autoFocus>
            {t('Cancel')}
          </button>
          <button className="btn sm danger" data-act="confirm-remove" onClick={() => void remove()} disabled={removing}>
            {removing ? <Spinner /> : <Trash2 size={13} />} {t('Remove')}
          </button>
        </div>
      )}
      {shown && (
        <OpPanel op={shown} className="ext-op" onDismiss={running ? undefined : () => (setOp(undefined), setDiff(undefined))}>
          {!running && op?.status === 'done' && diff && (diff.added.length > 0 || diff.removed.length > 0) && (
            <div className="ext-diff">
              {diff.added.map((x) => (
                <span key={x} className="ext-tag mono add">
                  + {x}
                </span>
              ))}
              {diff.removed.map((x) => (
                <span key={x} className="ext-tag mono del">
                  − {x}
                </span>
              ))}
              <span className="faint xsmall">{t('New turns pick up the change.')}</span>
            </div>
          )}
        </OpPanel>
      )}
      {st.note && !(op?.status === 'done' && !running) && (
        <div className={`ext-banner ${st.tone}`}>
          <TriangleAlert size={14} /> {st.note}
        </div>
      )}
      {pl.description && <p className="ext-lede">{pl.description}</p>}
      {pl.keywords.length > 0 && (
        <div className="ext-tags">
          {pl.keywords.map((k) => (
            <span key={k} className="ext-tag">
              {k}
            </span>
          ))}
        </div>
      )}
      <div className="ext-cols">
        <div className="ext-col">
          {pl.examples.length > 0 && (
            <Section title={t('Try it')} icon={<MessageSquareText size={14} />}>
              <div className="ext-examples">
                {pl.examples.map((x) => (
                  <button key={x} className="ext-example" onClick={() => onUse(x)} disabled={!pl.enabled || broken} title={t('Put this prompt in the composer')}>
                    <span>{x}</span>
                    <ArrowLeft size={13} className="ext-example-go" />
                  </button>
                ))}
              </div>
            </Section>
          )}
          <Section title={t('Skills')} icon={<Sparkles size={14} />} count={pl.skillInfo.length ? onCount : undefined}>
            {pl.skillInfo.length === 0 && <div className="faint small">{t('No skills.')}</div>}
            <div className="ext-rows">
              {pl.skillInfo.map((s) => (
                <div key={s.name} className={`ext-skill ${s.enabled ? '' : 'off'}`} data-skill={s.name}>
                  <div className="ext-row-main">
                    <div className="mono small">{s.name}</div>
                    <div className="faint small clamp">{s.description}</div>
                  </div>
                  <Switch on={s.enabled} busy={busy === `${pl.name}/${s.name}` || !pl.enabled || broken} label={t(s.enabled ? 'Turn off skill {name}' : 'Turn on skill {name}', { name: s.name })} onChange={(v) => onToggle(pl, v, s.name)} />
                </div>
              ))}
            </div>
          </Section>
          {pl.commandInfo.length > 0 && (
            <Section title={t('Commands')} icon={<SquareSlash size={14} />} count={pl.commandInfo.length}>
              <div className="ext-rows">
                {pl.commandInfo.map((c) => (
                  <button key={c.name} className="ext-row ext-cmd" onClick={() => onUse(`/${c.name} `)} disabled={!pl.enabled || broken} title={t('Put this command in the composer')}>
                    <div className="ext-row-main">
                      <div className="mono small">
                        /{c.name} {c.argumentHint && <span className="faint">{c.argumentHint}</span>}
                      </div>
                      {c.description && <div className="faint small clamp">{c.description}</div>}
                    </div>
                  </button>
                ))}
              </div>
            </Section>
          )}
          <PluginHooks client={client} plugin={pl} onChanged={onChanged} onError={onError} />
        </div>
        <div className="ext-col side">
          <Section title={t('Required accounts')} icon={<KeyRound size={14} />}>
            {pl.missingEnv.length ? (
              <div className="ext-rows">
                {pl.missingEnv.map((k) => (
                  <div key={k} className="ext-env">
                    <code>{k}</code>
                    <span className="ext-pill warn">
                      <span className="ext-dot" />
                      {t('Not set')}
                    </span>
                  </div>
                ))}
                <div className="faint xsmall">{t('Set it in the environment and restart the app. Keys are never stored by the app.')}</div>
              </div>
            ) : (
              <div className="faint small">
                <Check size={12} /> {t('Nothing missing.')}
              </div>
            )}
          </Section>
          {pl.agentInfo.length > 0 && (
            <Section title={t('Agents')} icon={<Bot size={14} />} count={pl.agentInfo.length}>
              <div className="ext-rows">
                {pl.agentInfo.map((a) => (
                  <button key={a.name} className="ext-row" onClick={() => onOpen(`agent:${a.name}`)}>
                    <div className="ext-row-main">
                      <div className="mono small">{a.name}</div>
                      <div className="faint small clamp">{a.description}</div>
                    </div>
                  </button>
                ))}
              </div>
            </Section>
          )}
          {pl.mcpServers.length > 0 && (
            <Section title={t('MCP servers')} icon={<Plug size={14} />} count={pl.mcpServers.length}>
              <div className="ext-rows">
                {pl.mcpServers.map((m) => {
                  const s = servers.get(m)
                  return (
                    <button key={m} className="ext-row" onClick={() => s && onOpen(`mcp:${m}`)} disabled={!s}>
                      <div className="ext-row-main">
                        <div className="mono small">{m}</div>
                        <div className="faint xsmall">{s ? `${s.status}${s.tools.length ? ` · ${s.tools.length} tools` : ''}` : t('not running in this workspace')}</div>
                      </div>
                    </button>
                  )
                })}
              </div>
            </Section>
          )}
          <Section title={t('Source')} icon={<Package size={14} />}>
            <div className="mono xsmall ext-src" title={pl.source}>
              {shortSource(pl.source, home)}
            </div>
            {pl.commit && <div className="mono xsmall faint">commit {pl.commit.slice(0, 12)}</div>}
            <div className="faint xsmall">{t('Also from a terminal:')}</div>
            <div className="ext-hints">
              {cliHints(pl).map((h) => (
                <CopyCode key={h} text={h} />
              ))}
            </div>
          </Section>
          {pl.errors.length > 0 && (
            <Section title={t('Problems')} icon={<TriangleAlert size={14} />} count={pl.errors.length}>
              {pl.errors.map((e) => (
                <pre key={e} className="out err">
                  {e}
                </pre>
              ))}
            </Section>
          )}
        </div>
      </div>
    </div>
  )
}

function ItemDetail({ item, skills, mcp, roles, home, onBack, onUse, onOpen, onRestartMcp }: { item: ExtItem; skills?: SkillSummary[]; mcp?: McpResponse; roles?: RoleSummary[]; home?: string; onBack(): void; onUse(t: string): void; onOpen(id: string): void; onRestartMcp?(name: string): void }) {
  const skill = item.kind === 'skill' ? skills?.find((s) => s.name === item.name) : undefined
  const server = item.kind === 'mcp' ? mcp?.servers.find((s) => s.name === item.name) : undefined
  const role = item.kind === 'agent' ? roles?.find((r) => r.name === item.name) : undefined
  const file = skill?.path ?? role?.path
  return (
    <div className="ext-detail">
      <button className="btn sm ghost ext-back" onClick={onBack}>
        <ArrowLeft size={13} /> {t('All extensions')}
      </button>
      <div className="ext-hero">
        <Avatar name={item.plugin ?? item.name} kind={item.kind} size="lg" />
        <div className="ext-hero-id">
          <h2>{item.title}</h2>
          <div className="faint small ext-hero-meta">
            <span>{t(KIND_LABEL[item.kind])}</span>
            {item.plugin ? (
              <button className="link" onClick={() => onOpen(`plugin:${item.plugin}`)}>
                {t('from {plugin}', { plugin: item.plugin })}
              </button>
            ) : (
              <span>{item.origin}</span>
            )}
          </div>
        </div>
        <span className="grow" />
        {item.status && <StatusPill tone={item.kind === 'agent' ? 'off' : item.tone} label={item.status} />}
      </div>
      <p className="ext-lede">{item.description}</p>
      {file && (
        <div className="mono xsmall faint ext-src" title={file}>
          {shortSource(file, home)}
        </div>
      )}
      <div className="ext-actions">
        {skill && (
          <button className="btn sm primary" onClick={() => onUse(`/${skill.name} `)}>
            <Sparkles size={13} /> {t('Use in chat')}
          </button>
        )}
        {role && (
          <button className="btn sm primary" onClick={() => onUse(`Use the ${role.name} agent to `)}>
            <Bot size={13} /> {t('Hand a task to it')}
          </button>
        )}
        {server && server.status !== 'disabled' && onRestartMcp && (
          <button className="btn sm" onClick={() => onRestartMcp(server.name)}>
            <RotateCw size={13} /> {t('Restart')}
          </button>
        )}
      </div>
      {server && (
        <>
          <div className="mono xsmall faint ext-src" title={server.target}>
            {server.target}
          </div>
          {server.error && <pre className="out err">{server.error}</pre>}
          <Section title={t('Tools')} icon={<Plug size={14} />} count={server.tools.length}>
            <div className="ext-rows">
              {server.tools.map((tool) => (
                <div key={tool.name} className="ext-row static">
                  <div className="ext-row-main">
                    <div className="mono small">
                      {tool.tool} {tool.readOnly && <span className="ext-tag">{t('read-only')}</span>}
                    </div>
                    {tool.description && <div className="faint small clamp">{tool.description.split('\n')[0]}</div>}
                  </div>
                </div>
              ))}
            </div>
          </Section>
        </>
      )}
      {role && (
        <Section title={t('Tools')} icon={<Bot size={14} />} count={role.tools.length}>
          <div className="ext-tags">
            {role.tools.map((t) => (
              <span key={t} className="ext-tag mono">
                {t}
              </span>
            ))}
            {!role.tools.length && <span className="faint small">{t('Read-only tools')}</span>}
          </div>
          <div className="faint xsmall">{t('Model: {model}', { model: role.model ?? t('same as the session') })}</div>
        </Section>
      )}
    </div>
  )
}

const isGitLike = (src: string) => /^(https?|ssh|git|file):\/\//.test(src) || /^[\w.-]+@[\w.-]+:/.test(src) || /\.git(#.*)?$/.test(src)

const STEP_MS = 110
/**
 * Show op steps one at a time (at most one every STEP_MS) so a fast local install still reads as a sequence.
 * Returns the op to display; it is the real op object once the display has caught up.
 */
function usePacedOp(op?: PluginOp): PluginOp | undefined {
  const [n, setN] = useState(0)
  const reduce = useMemo(() => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches, [])
  const id = op?.id
  useEffect(() => setN(0), [id])
  const total = op?.steps.length ?? 0
  useEffect(() => {
    if (!op || reduce || n >= total) return
    const t = setTimeout(() => setN((x) => x + 1), STEP_MS)
    return () => clearTimeout(t)
  }, [op, n, total, reduce])
  if (!op) return undefined
  if (reduce || n >= total) return op
  return { ...op, status: 'running', steps: op.steps.slice(0, Math.max(1, n)) }
}

function OpPanel({ op, className, onDismiss, children }: { op: PluginOp; className: string; onDismiss?(): void; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    void ref.current?.scrollIntoView?.({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' })
  }, [op.id, op.status])
  const rows = opSteps(op)
  const pct = Math.round(opProgress(op) * 100)
  return (
    <div ref={ref} className={`${className} ext-oppanel ${op.status}`} aria-live="polite">
      <div className="ext-op-head">
        {op.status === 'running' ? <Spinner /> : op.status === 'done' ? <Check size={14} className="ok" /> : <CircleAlert size={14} className="err" />}
        <span className="ext-op-title">{opSummary(op)}</span>
        <span className="grow" />
        {op.status === 'running' && <span className="faint xsmall mono">{pct}%</span>}
        {onDismiss && (
          <button className="icon-btn xs" onClick={onDismiss} aria-label={t('Dismiss')}>
            <X size={12} />
          </button>
        )}
      </div>
      <div className="ext-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <ol className="ext-steps">
        {rows.map((r, i) => (
          <li key={r.step} className={`ext-step ${r.state}`} data-step={r.step} data-state={r.state}>
            <span className="ext-step-dot" aria-hidden>
              {r.state === 'done' ? <Check size={11} /> : r.state === 'failed' ? <X size={11} /> : r.state === 'active' ? <Spinner size={10} /> : i + 1}
            </span>
            <span className="ext-step-label">{r.label}</span>
            {r.message && <span className="ext-step-msg faint xsmall ellipsis" title={r.message}>{r.message}</span>}
          </li>
        ))}
      </ol>
      {children}
    </div>
  )
}

const SOURCE_EXAMPLES = ['https://github.com/acme/shop-tools.git#v1.4.0', '~/plugins/docs-kit']

function Installer({ client, home, initialSource, backLabel, onCancel, onInstalled, onOpen }: { client: AgentClient; home?: string; initialSource?: string; backLabel?: string; onCancel(): void; onInstalled(): void; onOpen(name: string): void }) {
  const [text, setText] = useState(initialSource ?? '')
  const [ref, setRef] = useState('')
  const [pv, setPv] = useState<PluginPreviewResponse>()
  const [pvFor, setPvFor] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [force, setForce] = useState(false)
  const [trustHooks, setTrustHooks] = useState(false)
  const [op, setOp] = useState<PluginOp>()
  const inputRef = useRef<HTMLInputElement>(null)
  const abort = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    inputRef.current?.focus()
    return () => abort.current?.abort()
  }, [])
  const shown = usePacedOp(op)
  const src = parseSourceInput(text, ref)
  const key = `${src.source}#${src.ref ?? ''}`
  const stale = !!pv && pvFor !== key
  const notice = pv ? previewNotice(pv) : undefined
  const done = !!op && op.status === 'done' && shown === op
  const running = !!op && !done && (op.status === 'running' || shown !== op)
  const canPreview = (src.kind === 'git' || src.kind === 'path') && !loading && !running
  // opened with a source already filled in: preview right away
  const auto = useRef(!!initialSource)
  useEffect(() => {
    if (auto.current) {
      auto.current = false
      void preview()
    }
  })

  async function preview() {
    if (!canPreview) return
    setLoading(true)
    setError(undefined)
    setOp(undefined)
    setForce(false)
    try {
      const r = await client.previewPlugin({ source: src.source, ...(src.ref ? { ref: src.ref } : {}) })
      setPv(r)
      setPvFor(key)
    } catch (e: any) {
      setPv(undefined)
      setError(pluginError(e.message))
    } finally {
      setLoading(false)
    }
  }
  async function install() {
    if (!pv || stale) return
    setError(undefined)
    abort.current = new AbortController()
    try {
      // pin the exact files that were previewed
      const started = await client.installPlugin({ source: src.source, ...(src.ref ? { ref: src.ref } : {}), digest: pv.digest, ...(force ? { force: true } : {}), ...(trustHooks && pv.hookCommands.length ? { trustHooks: true } : {}) })
      setOp(started)
      const fin = await client.waitPluginOp(started, setOp, { signal: abort.current.signal })
      setOp(fin)
      if (fin.status === 'done') onInstalled()
    } catch (e: any) {
      if (e?.name !== 'AbortError') setError(pluginError(e.message))
    }
  }
  const reset = () => (setText(''), setRef(''), setPv(undefined), setOp(undefined), setError(undefined), setForce(false), inputRef.current?.focus())

  return (
    <div className={`ext-installer ${done ? 'done' : ''}`}>
      <button className="btn sm ghost ext-back" onClick={onCancel}>
        <ArrowLeft size={13} /> {backLabel ?? t('All extensions')}
      </button>
      <div className="ext-hero">
        <span className="ext-avatar lg k-plugin t-3" aria-hidden>
          <Download size={20} />
        </span>
        <div className="ext-hero-id">
          <h2>{t('Add a plugin')}</h2>
          <div className="faint small">{t('Claude Code–style plugins: skills, commands, agents and MCP servers. You see what is inside before anything is installed.')}</div>
        </div>
      </div>
      <form
        className="ext-source"
        onSubmit={(e) => {
          e.preventDefault()
          if (pv && !stale && !op) void install()
          else void preview()
        }}
      >
        <label className="ext-field grow">
          <span className="ext-field-label">{t('Source')}</span>
          <span className={`ext-input ${src.kind === 'invalid' ? 'bad' : ''}`}>
            {src.kind === 'git' ? <FolderGit2 size={14} /> : <Package size={14} />}
            <input ref={inputRef} name="source" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('Git URL (#branch, tag or commit) or a folder path')} spellCheck={false} autoComplete="off" disabled={running} aria-invalid={src.kind === 'invalid'} />
            {src.label && <span className="ext-kind-chip">{src.label}</span>}
          </span>
        </label>
        {src.kind === 'git' && (
          <label className="ext-field ext-ref">
            <span className="ext-field-label">{t('Ref')}</span>
            <span className="ext-input">
              <input name="ref" value={ref} onChange={(e) => setRef(e.target.value)} placeholder={t('optional')} spellCheck={false} autoComplete="off" disabled={running} />
            </span>
          </label>
        )}
        <button type="button" className="btn primary" data-act="preview" onClick={() => void preview()} disabled={!canPreview}>
          {loading ? <Spinner /> : <Search size={14} />} {pv && !stale ? t('Preview again') : t('Preview')}
        </button>
      </form>
      {src.error && <div className="ext-field-error small">{src.error}</div>}
      {!text && (
        <div className="ext-examples-row faint xsmall">
          {t('Examples:')}
          {SOURCE_EXAMPLES.map((x) => (
            <code key={x}>{x}</code>
          ))}
        </div>
      )}
      {error && (
        <div className="ext-banner err" role="alert">
          <CircleAlert size={14} /> <span className="ext-preline">{error}</span>
        </div>
      )}
      {pv && <PreviewCard pv={pv} home={home} stale={stale} installed={done} />}
      {pv && !stale && !op && (
        <div className="ext-install-bar">
          {notice && (
            <label className={`ext-check ${notice.tone}`}>
              <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
              <span>{notice.text} {t('Replace it.')}</span>
            </label>
          )}
          {installTrustLabel(pv.hookCommands) && (
            <label className="ext-check ext-install-trust">
              <input type="checkbox" name="trust-hooks" checked={trustHooks} onChange={(e) => setTrustHooks(e.target.checked)} />
              <span>{installTrustLabel(pv.hookCommands)}</span>
            </label>
          )}
          <span className="grow" />
          <button className="btn ghost" onClick={reset}>
            {t('Cancel')}
          </button>
          <button className="btn primary" data-act="install" onClick={() => void install()} disabled={!!notice?.needsForce && !force}>
            <Download size={14} /> {notice ? t('Replace') : t('Install')} {pv.name}
          </button>
        </div>
      )}
      {shown && (
        <OpPanel op={shown} className="ext-install-op">
          {done && (
            <div className="ext-actions">
              <button className="btn sm primary" data-act="open" onClick={() => onOpen(op!.plugin?.name ?? pv!.name)}>
                <Package size={13} /> {t('Open')}{' '}{op!.plugin ? displayName(op!.plugin.name) : 'plugin'}
              </button>
              <button className="btn sm ghost" onClick={reset}>
                <Plus size={13} /> {t('Add another')}
              </button>
            </div>
          )}
          {op?.status === 'failed' && shown === op && (
            <div className="ext-actions">
              <button className="btn sm" onClick={() => void preview()}>
                <RotateCw size={13} /> {t('Preview again')}
              </button>
            </div>
          )}
        </OpPanel>
      )}
    </div>
  )
}

function PreviewCard({ pv, home, stale, installed }: { pv: PluginPreviewResponse; home?: string; stale: boolean; installed?: boolean }) {
  const facts = previewFacts(pv)
  const caps = capabilitiesSummary({
    skills: pv.skills.length,
    commands: pv.commands.length,
    agents: pv.agents.length,
    mcp: pv.mcpServers.length,
    hooks: pv.hookCommands.length,
    skillNames: pv.skills.map((s) => s.name),
    commandNames: pv.commands.map((c) => c.name),
    mcpNames: pv.mcpServers,
    hasHooks: pv.hookCommands.length > 0,
    digest: pv.digest,
    inspected: true,
  })
  return (
    <div className={`ext-preview ${stale ? 'stale' : ''}`}>
      <div className="ext-preview-head">
        <Avatar name={pv.name} kind="plugin" size="lg" />
        <div className="ext-hero-id">
          <div className="ext-preview-title">
            {displayName(pv.name)} {pv.version && <span className="faint">v{pv.version}</span>}
          </div>
          <div className="faint small ext-hero-meta">
            <span className="mono">{pv.name}</span>
            {pv.author && <span>{t('by {author}', { author: pv.author })}</span>}
            {pv.license && <span>{pv.license}</span>}
          </div>
        </div>
        <span className="grow" />
        {installed || pv.installed?.sameDigest ? <StatusPill tone="ok" label={t('Installed')} /> : pv.installed ? <StatusPill tone="warn" label={pv.installed.version ? t('Replaces v{version}', { version: pv.installed.version }) : t('Replaces the installed copy')} /> : stale ? <StatusPill tone="off" label={t('Source changed')} /> : pv.errors.length ? <StatusPill tone="err" label={t('Has problems')} /> : <StatusPill tone="ok" label={t('Ready to install')} />}
      </div>
      {pv.description && <p className="ext-lede">{pv.description}</p>}
      {caps && (
        <div className="ext-caps" data-testid="ext-caps-summary">
          <div className="ext-caps-title small">{t('Capabilities before install')}</div>
          <div className="ext-card-foot">
            {(caps.facts.length ? caps.facts : facts).map((f) => (
              <span key={f} className="ext-fact">
                {f}
              </span>
            ))}
          </div>
          {caps.detail && <div className="ext-caps-detail small">{caps.detail}</div>}
          {caps.trust && <div className="ext-caps-trust faint xsmall">{caps.trust}</div>}
        </div>
      )}
      {!caps && (
      <div className="ext-card-foot">
        {facts.map((f) => (
          <span key={f} className="ext-fact">
            {f}
          </span>
        ))}
      </div>
      )}
      <div className="ext-preview-grid">
        {pv.skills.length > 0 && (
          <Section title={t('Skills')} icon={<Sparkles size={14} />} count={pv.skills.length}>
            <div className="ext-rows">
              {pv.skills.map((x) => (
                <div key={x.name} className="ext-row static">
                  <div className="ext-row-main">
                    <div className="mono small">{x.name}</div>
                    <div className="faint small clamp">{x.description}</div>
                  </div>
                </div>
              ))}
            </div>
          </Section>
        )}
        <div className="ext-col">
          {pv.commands.length > 0 && (
            <Section title={t('Commands')} icon={<SquareSlash size={14} />} count={pv.commands.length}>
              <div className="ext-tags">
                {pv.commands.map((c) => (
                  <span key={c.name} className="ext-tag mono" title={c.description}>
                    /{c.name}
                  </span>
                ))}
              </div>
            </Section>
          )}
          {(pv.agents.length > 0 || pv.mcpServers.length > 0) && (
            <Section title={t('Agents & MCP')} icon={<Bot size={14} />}>
              <div className="ext-tags">
                {pv.agents.map((x) => (
                  <span key={x.name} className="ext-tag mono" title={x.description}>
                    <Bot size={11} /> {x.name}
                  </span>
                ))}
                {pv.mcpServers.map((m) => (
                  <span key={m} className="ext-tag mono">
                    <Plug size={11} /> {m}
                  </span>
                ))}
              </div>
            </Section>
          )}
          {pv.missingEnv.length > 0 && (
            <div className="ext-banner warn">
              <KeyRound size={14} />
              <span>
                {tj('Needs {vars} in the environment. You can install now and set it later.', {
                  vars: pv.missingEnv.map((k, i) => (
                    <span key={k}>
                      {i > 0 && ', '}
                      <code>{k}</code>
                    </span>
                  )),
                })}
              </span>
            </div>
          )}
          {pv.hookCommands.length > 0 && (
            <div className="ext-banner info ext-hooks">
              <Webhook size={14} />
              <div>
                <div>{tn(pv.hookCommands.length, 'Ships a hook. They only run after you trust them, here or later on the plugin page.', 'Ships {n} hooks. They only run after you trust them, here or later on the plugin page.')}</div>
                {pv.hookCommands.map((h, i) => (
                  <div key={i} className="mono xsmall ext-hook-cmd">
                    <span className="faint">
                      {h.event}
                      {h.matcher ? ` · ${h.matcher}` : ''}
                    </span>{' '}
                    {h.command}
                  </div>
                ))}
              </div>
            </div>
          )}
          {pv.errors.map((e) => (
            <pre key={e} className="out err">
              {e}
            </pre>
          ))}
        </div>
      </div>
      <div className="ext-preview-src faint xsmall mono">
        <span title={pv.source}>{shortSource(pv.source, home)}</span>
        {pv.commit && <span>commit {pv.commit.slice(0, 12)}</span>}
        <span title={pv.digest}>{pv.digest.slice(0, 19)}…</span>
      </div>
    </div>
  )
}
