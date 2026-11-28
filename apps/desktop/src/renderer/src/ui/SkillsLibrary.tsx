// BL-382a / BL-386: skills library — layers, create / edit / import / export / remove, switch built-ins
import type { AgentClient } from '@ode/client'
import type { LibrarySkillSummary, SkillImportPreview, SkillLibraryResponse, SkillTrashEntry, SkillTrashResponse } from '@ode/server'
import { CircleAlert, Download, FolderInput, FolderOpen, Info, Pencil, Plus, Search, Sparkles, Trash2, Upload, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { t } from '../i18n'
import { filterLibrary, groupByLayer, importPreviewLine, libraryBulk, LAYER_HINT, LAYER_LABEL, LAYER_PRECEDENCE, NEW_SKILL_BODY, skillMetaLine } from '../lib/skills-library'
import { SkillsTrashSection } from './SkillsTrash'
import { Spinner } from './Tool'

export interface SkillsLibraryProps {
  client: AgentClient
  cwd?: string
  onChanged(): void
  onNote(msg: string): void
  onUse(text: string): void
}

export function SkillsLibraryView(p: SkillsLibraryProps) {
  const { client, cwd } = p
  const [data, setData] = useState<SkillLibraryResponse>()
  const [error, setError] = useState<string>()
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [importing, setImporting] = useState(false)
  const [editing, setEditing] = useState<LibrarySkillSummary | null>(null)
  // BL-395j: removed / replaced skills + the last removal's Undo
  const [trash, setTrash] = useState<SkillTrashResponse>()
  const [trashOpen, setTrashOpen] = useState(false)
  const [undo, setUndo] = useState<{ id: string; name: string } | null>(null)

  const load = useCallback(async () => {
    if (!cwd) return setData(undefined)
    try {
      const [lib, tr] = await Promise.all([client.skillLibrary(cwd), client.skillTrash(cwd).catch(() => undefined)])
      setData(lib)
      setTrash(tr)
      setError(undefined)
    } catch (e: any) {
      setError(String(e?.message ?? e))
    }
  }, [client, cwd])
  useEffect(() => void load(), [load])

  const shown = useMemo(() => filterLibrary(data?.skills ?? [], q, (l) => t(LAYER_LABEL[l])), [data, q])
  const groups = useMemo(() => groupByLayer(shown), [shown])
  const bulk = useMemo(() => libraryBulk(shown, !!q.trim()), [shown, q])

  async function remove(s: LibrarySkillSummary) {
    if (!cwd || !s.removable) return
    const scope = s.layer === 'project' ? 'project' : 'user'
    setBusy(`rm:${s.name}`)
    try {
      const r = await client.removeSkill(cwd, scope, s.name)
      p.onNote(t('Removed skill {name}', { name: s.name }))
      setUndo(r.trashed ?? null)
      if (r.trashed) setTrashOpen(true)
      await load()
      p.onChanged()
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }
  /** BL-395j: put a trashed skill back where it was */
  async function restore(x: { id: string; name: string }) {
    if (!cwd) return
    setBusy(`rs:${x.id}`)
    try {
      await client.restoreSkill(cwd, x.id)
      p.onNote(t('Restored skill {name}', { name: x.name }))
      setUndo((u) => (u?.id === x.id ? null : u))
      await load()
      p.onChanged()
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }
  async function purge(x: SkillTrashEntry) {
    if (!cwd) return
    setBusy(`pg:${x.id}`)
    try {
      await client.purgeTrashedSkill(cwd, x.id)
      setUndo((u) => (u?.id === x.id ? null : u))
      await load()
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }
  async function toggleBuiltin(s: LibrarySkillSummary, enabled: boolean) {
    setBusy(`bi:${s.name}`)
    try {
      await client.setBuiltinSkill(s.name, enabled)
      p.onNote(enabled ? t('Turned on {name}', { name: s.name }) : t('Turned off {name}', { name: s.name }))
      await load()
      p.onChanged()
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }
  /** BL-395g: the shown built-ins in one save */
  async function bulkBuiltins(names: string[], enabled: boolean) {
    if (!names.length) return
    setBusy('bulk')
    try {
      await client.setBuiltinSkills(names, enabled)
      p.onNote(enabled ? t('Turned on {n} built-in skills', { n: names.length }) : t('Turned off {n} built-in skills', { n: names.length }))
      await load()
      p.onChanged()
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }
  async function exportOne(s: LibrarySkillSummary) {
    if (!cwd) return
    const dest = await window.agent?.pickDirectory?.()
    if (!dest) return
    setBusy(`ex:${s.name}`)
    try {
      const r = await client.exportSkill({ cwd, name: s.name, dest })
      p.onNote(t('Exported {name} to {dir} ({n} files)', { name: s.name, dir: r.dir, n: r.files }))
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }

  if (!cwd) {
    return (
      <div className="ext-empty">
        <Sparkles size={28} />
        <div>{t('Open a folder to manage skills')}</div>
      </div>
    )
  }

  return (
    <div className="skl" data-testid="skills-library">
      <div className="mkt-head">
        <div className="mkt-head-id">
          <h3>{t('Skills library')}</h3>
          <div className="faint xsmall">{t('Your skills, this project’s, Claude Code’s, built-ins and plugins — first name wins')}</div>
        </div>
        <span className="grow" />
        <label className="search-field mkt-search">
          <Search size={13} />
          <input placeholder={t('Search skills')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('Search skills')} />
          {q && (
            <button className="icon-btn xs" onClick={() => setQ('')} aria-label={t('Clear search')}>
              <X size={12} />
            </button>
          )}
        </label>
        <button className={`btn sm ${importing ? 'on' : ''}`} data-act="import-skill" onClick={() => (setImporting((v) => !v), setCreating(false))}>
          <FolderInput size={13} /> {t('Import')}
        </button>
        <button className={`btn sm primary ${creating ? 'on' : ''}`} data-act="new-skill" onClick={() => (setCreating((v) => !v), setImporting(false))}>
          <Plus size={13} /> {t('New skill')}
        </button>
      </div>
      <div className="skl-precedence" data-testid="skl-precedence" role="note">
        <Info size={13} />
        <span>{t(LAYER_PRECEDENCE)}</span>
      </div>
      {creating && <CreateSkillForm client={client} cwd={cwd} onCancel={() => setCreating(false)} onDone={async (name) => (setCreating(false), p.onNote(t('Created skill {name}', { name })), await load(), p.onChanged())} onError={setError} />}
      {importing && <ImportSkillForm client={client} cwd={cwd} onCancel={() => setImporting(false)} onDone={async (name) => (setImporting(false), p.onNote(t('Imported skill {name}', { name })), await load(), p.onChanged())} onError={setError} />}
      {editing && editing.editable && (
        <EditSkillForm
          client={client}
          cwd={cwd}
          skill={editing}
          onCancel={() => setEditing(null)}
          onDone={async (name, version) => (setEditing(null), p.onNote(t('Updated skill {name} to v{version}', { name, version })), await load(), p.onChanged())}
          onError={setError}
        />
      )}
      {undo && (
        <div className="ext-banner skl-undo" role="status" data-testid="skl-undo">
          <Trash2 size={14} /> <span>{t('Removed {name} — it is in Recently removed below', { name: undo.name })}</span>
          <span className="grow" />
          <button type="button" className="btn sm" data-act="undo-remove" disabled={!!busy} onClick={() => void restore(undo)}>
            {t('Undo')}
          </button>
          <button className="icon-btn xs" onClick={() => setUndo(null)} aria-label={t('Dismiss')}>
            <X size={12} />
          </button>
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
          <Spinner /> {t('Loading skills…')}
        </div>
      )}
      {data && !shown.length && (
        <div className="ext-empty">
          <Sparkles size={28} />
          <div>{q ? t('No skills match “{q}”', { q }) : t('No skills yet')}</div>
        </div>
      )}
      {/* BL-395j: above the layers so it is seen right after a removal (collapsed otherwise) */}
      {trash && <SkillsTrashSection items={trash.items} days={trash.days} busy={busy} open={trashOpen} onToggle={() => setTrashOpen((v) => !v)} onRestore={(x) => void restore(x)} onPurge={(x) => void purge(x)} />}
      {groups.map(({ layer, skills }) => (
        <section key={layer} className="skl-group" data-layer={layer}>
          <header className="skl-group-h">
            <h4>{t(LAYER_LABEL[layer])}</h4>
            <span className="faint xsmall">{t(LAYER_HINT[layer])}</span>
            <span className="skl-count">{skills.length}</span>
            {layer === 'builtin' && bulk && (
              <span className="skl-bulk" data-testid="skl-bulk" title={t('Only the built-ins listed below change')}>
                {!!bulk.off.length && (
                  <button type="button" className="btn sm ghost" data-testid="skl-bulk-off" disabled={!!busy} onClick={() => void bulkBuiltins(bulk.off, false)}>
                    {busy === 'bulk' ? <Spinner /> : null} {t('Turn these {n} off', { n: bulk.off.length })}
                  </button>
                )}
                {!!bulk.on.length && (
                  <button type="button" className="btn sm ghost" data-testid="skl-bulk-on" disabled={!!busy} onClick={() => void bulkBuiltins(bulk.on, true)}>
                    {busy === 'bulk' ? <Spinner /> : null} {t('Turn these {n} on', { n: bulk.on.length })}
                  </button>
                )}
              </span>
            )}
          </header>
          <ul className="skl-list">
            {skills.map((s) => (
              <li key={`${s.layer}:${s.name}`} className={`skl-row ${s.enabled ? '' : 'off'} ${s.shadowedBy ? 'shadowed' : ''}`} data-skill={s.name} data-layer={s.layer}>
                <span className={`ext-avatar sm k-skill t-${(s.name.charCodeAt(0) % 6) + 1}`} aria-hidden>
                  <Sparkles size={14} />
                </span>
                <div className="ext-row-main">
                  <div className="skl-title">
                    <button className="link" onClick={() => p.onUse(`/${s.name} `)} title={t('Put /{name} in the composer', { name: s.name })}>
                      {s.name}
                    </button>
                    {s.shadowedBy && <span className="skl-tag muted">{t('Hidden by {layer}', { layer: t(LAYER_LABEL[s.shadowedBy]) })}</span>}
                    {!s.enabled && <span className="skl-tag muted">{t('Off')}</span>}
                  </div>
                  <div className="faint xsmall ellipsis" title={s.description}>
                    {s.description || t('(no description)')}
                  </div>
                  {skillMetaLine(s) && (
                    <div className="faint xsmall skl-meta" data-testid={`skl-meta-${s.name}`}>
                      {skillMetaLine(s)}
                    </div>
                  )}
                </div>
                <div className="skl-acts">
                  {s.editable && (
                    <button
                      className="icon-btn"
                      title={t('Edit')}
                      aria-label={t('Edit {name}', { name: s.name })}
                      disabled={!!busy}
                      data-act="edit-skill"
                      onClick={() => (setEditing(s), setCreating(false), setImporting(false))}
                    >
                      <Pencil size={14} />
                    </button>
                  )}
                  {s.layer === 'builtin' && (
                    <button className="btn sm ghost" disabled={busy === `bi:${s.name}`} onClick={() => void toggleBuiltin(s, !s.enabled)}>
                      {busy === `bi:${s.name}` ? <Spinner /> : t(s.enabled ? 'Turn off' : 'Turn on')}
                    </button>
                  )}
                  {s.enabled && s.path && (
                    <button className="icon-btn" title={t('Export')} aria-label={t('Export {name}', { name: s.name })} disabled={!!busy} onClick={() => void exportOne(s)}>
                      {busy === `ex:${s.name}` ? <Spinner /> : <Upload size={14} />}
                    </button>
                  )}
                  {s.removable && (
                    <button className="icon-btn danger" title={t('Remove')} aria-label={t('Remove {name}', { name: s.name })} disabled={!!busy} onClick={() => void remove(s)}>
                      {busy === `rm:${s.name}` ? <Spinner /> : <Trash2 size={14} />}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!!data?.importable.length && (
        <section className="skl-group" data-layer="importable">
          <header className="skl-group-h">
            <h4>{t('Found elsewhere')}</h4>
            <span className="faint xsmall">{t('Skills of other agents on this computer that are not here yet')}</span>
            <span className="skl-count">{data.importable.length}</span>
          </header>
          <ul className="skl-list">
            {data.importable.map((s) => (
              <li key={`${s.from}:${s.dir}`} className="skl-row" data-skill={s.name}>
                <span className="ext-avatar sm k-skill t-3" aria-hidden>
                  <FolderOpen size={14} />
                </span>
                <div className="ext-row-main">
                  <div className="skl-title">
                    {s.name} <span className="skl-tag muted">{s.from}</span>
                  </div>
                  <div className="faint xsmall ellipsis">{s.description}</div>
                </div>
                <button
                  className="btn sm"
                  disabled={!!busy}
                  onClick={() => void (async () => {
                    setBusy(`imp:${s.name}`)
                    try {
                      const r = await client.importSkill({ cwd, src: s.dir })
                      p.onNote(t('Imported skill {name}', { name: r.name }))
                      await load()
                      p.onChanged()
                    } catch (e: any) {
                      setError(String(e?.message ?? e))
                    } finally {
                      setBusy(null)
                    }
                  })()}
                >
                  {busy === `imp:${s.name}` ? <Spinner /> : <Download size={13} />} {t('Import')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function CreateSkillForm({ client, cwd, onCancel, onDone, onError }: { client: AgentClient; cwd: string; onCancel(): void; onDone(name: string): void; onError(e: string): void }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [body, setBody] = useState(NEW_SKILL_BODY)
  const [scope, setScope] = useState<'user' | 'project'>('user')
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="skl-form"
      data-testid="new-skill-form"
      onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        void client
          .createSkill({ cwd, scope, name: name.trim(), description: description.trim(), body })
          .then((r) => onDone(r.name))
          .catch((err: any) => onError(String(err?.message ?? err)))
          .finally(() => setBusy(false))
      }}
    >
      <div className="skl-form-row">
        <label>
          {t('Name')}
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="weekly-report" required pattern="[a-z0-9][a-z0-9\-]{0,63}" autoFocus />
        </label>
        <label>
          {t('Where')}
          <select value={scope} onChange={(e) => setScope(e.target.value as 'user' | 'project')}>
            <option value="user">{t('Your skills (~/.ode/skills)')}</option>
            <option value="project">{t('This project (.agent/skills)')}</option>
          </select>
        </label>
      </div>
      <label>
        {t('Description')}
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('What it does and when to use it')} required maxLength={240} />
      </label>
      <label>
        {t('Instructions')}
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={8} required />
      </label>
      <div className="skl-form-acts">
        <button type="button" className="btn sm ghost" onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button type="submit" className="btn sm primary" disabled={busy || !name.trim() || !description.trim()}>
          {busy ? <Spinner /> : <Plus size={13} />} {t('Create')}
        </button>
      </div>
    </form>
  )
}

function ImportSkillForm({ client, cwd, onCancel, onDone, onError }: { client: AgentClient; cwd: string; onCancel(): void; onDone(name: string): void; onError(e: string): void }) {
  const [src, setSrc] = useState('')
  const [scope, setScope] = useState<'user' | 'project'>('user')
  const [preview, setPreview] = useState<SkillImportPreview>()
  const [busy, setBusy] = useState(false)
  async function pick() {
    const d = await window.agent?.pickDirectory?.()
    if (d) setSrc(d)
  }
  async function doPreview() {
    setBusy(true)
    try {
      setPreview(await client.previewSkillImport({ cwd, src }))
    } catch (e: any) {
      setPreview(undefined)
      onError(String(e?.message ?? e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="skl-form" data-testid="import-skill-form">
      <div className="skl-form-row">
        <label className="grow">
          {t('Skill folder')}
          <span className="skl-path">
            <input value={src} onChange={(e) => (setSrc(e.target.value), setPreview(undefined))} placeholder="/path/to/skill" />
            <button type="button" className="btn sm" onClick={() => void pick()}>
              <FolderOpen size={13} /> {t('Choose…')}
            </button>
          </span>
        </label>
        <label>
          {t('Where')}
          <select value={scope} onChange={(e) => setScope(e.target.value as 'user' | 'project')}>
            <option value="user">{t('Your skills')}</option>
            <option value="project">{t('This project')}</option>
          </select>
        </label>
      </div>
      <div className="skl-form-acts">
        <button type="button" className="btn sm ghost" onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button type="button" className="btn sm" disabled={!src.trim() || busy} onClick={() => void doPreview()}>
          {busy && !preview ? <Spinner /> : null} {t('Preview')}
        </button>
        {preview && (
          <button
            type="button"
            className="btn sm primary"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              void client
                .importSkill({ cwd, src, scope, force: preview.exists.includes(scope) })
                .then((r) => onDone(r.name))
                .catch((e: any) => onError(String(e?.message ?? e)))
                .finally(() => setBusy(false))
            }}
          >
            {busy ? <Spinner /> : <Download size={13} />} {t('Import as {name}', { name: preview.name })}
          </button>
        )}
      </div>
      {preview && (
        <div className="skl-preview" data-testid="import-preview">
          <div>
            <strong>{preview.name}</strong> — {preview.description || t('(no description)')}
          </div>
          <div className="faint xsmall">{importPreviewLine(preview)}</div>
          {!!preview.scripts.length && <div className="warn xsmall">{t('Contains scripts: {list}', { list: preview.scripts.join(', ') })}</div>}
          {preview.warnings.map((w) => (
            <div key={w} className="warn xsmall">
              {w}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function EditSkillForm({
  client,
  cwd,
  skill,
  onCancel,
  onDone,
  onError,
}: {
  client: AgentClient
  cwd: string
  skill: LibrarySkillSummary
  onCancel(): void
  onDone(name: string, version: number): void
  onError(e: string): void
}) {
  const scope = skill.layer === 'project' ? 'project' : 'user'
  const [name, setName] = useState(skill.name)
  const [description, setDescription] = useState(skill.description)
  const [body, setBody] = useState('')
  const [version, setVersion] = useState(skill.version ?? 1)
  const [busy, setBusy] = useState(true)
  const [loadErr, setLoadErr] = useState<string>()
  useEffect(() => {
    let live = true
    setBusy(true)
    void client
      .readSkill(cwd, scope, skill.name)
      .then((d) => {
        if (!live) return
        setName(d.name)
        setDescription(d.description)
        setBody(d.body)
        setVersion(d.version)
        setLoadErr(undefined)
      })
      .catch((e: any) => live && setLoadErr(String(e?.message ?? e)))
      .finally(() => live && setBusy(false))
    return () => {
      live = false
    }
  }, [client, cwd, scope, skill.name])
  return (
    <form
      className="skl-form"
      data-testid="edit-skill-form"
      onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        void client
          .editSkill({
            cwd,
            scope,
            name: skill.name,
            description: description.trim(),
            body,
            ...(name.trim() !== skill.name ? { newName: name.trim() } : {}),
          })
          .then((r) => onDone(r.name, r.version))
          .catch((err: any) => onError(String(err?.message ?? err)))
          .finally(() => setBusy(false))
      }}
    >
      <div className="skl-form-row">
        <label>
          {t('Name')}
          <input value={name} onChange={(e) => setName(e.target.value)} required pattern="[a-z0-9][a-z0-9\-]{0,63}" autoFocus />
        </label>
        <div className="faint xsmall" style={{ alignSelf: 'end', paddingBottom: 6 }}>
          {t('Editing v{version} · {scope}', { version, scope: scope === 'project' ? t('This project') : t('Your skills') })}
        </div>
      </div>
      {loadErr && (
        <div className="warn xsmall" role="alert">
          {loadErr}
        </div>
      )}
      <label>
        {t('Description')}
        <input value={description} onChange={(e) => setDescription(e.target.value)} required maxLength={240} />
      </label>
      <label>
        {t('Instructions')}
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={8} required disabled={!!loadErr && !body} />
      </label>
      <div className="skl-form-acts">
        <button type="button" className="btn sm ghost" onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button type="submit" className="btn sm primary" disabled={busy || !!loadErr || !name.trim() || !description.trim() || !body.trim()}>
          {busy ? <Spinner /> : <Pencil size={13} />} {t('Save as v{version}', { version: version + 1 })}
        </button>
      </div>
    </form>
  )
}
