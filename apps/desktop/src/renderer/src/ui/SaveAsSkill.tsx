// BL-386: save the current selection / last assistant reply as a skill
import type { AgentClient } from '@ode/client'
import { BookmarkPlus, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '../i18n'
import { Spinner } from './Tool'

export interface SaveAsSkillProps {
  client: AgentClient
  cwd: string
  /** prefilled source text (selection or last reply) */
  text: string
  onClose(): void
  onSaved(name: string): void
  onOpenLibrary?(): void
  /** BL-395: which place is picked first (bot view: 'user' too, so the skill is shared unless you narrow it) */
  defaultScope?: 'user' | 'project'
  /** BL-395: label for the 'project' place (bot view: "Only this bot (its folder)") */
  placeLabel?: string
  /** BL-395: the hint line under the title */
  hint?: string
  /** BL-395: called with the scope the skill was saved to */
  onSavedScope?(scope: 'user' | 'project'): void
}

export function SaveAsSkillDialog(p: SaveAsSkillProps) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [body, setBody] = useState(p.text)
  const [scope, setScope] = useState<'user' | 'project'>(p.defaultScope ?? 'user')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string>()

  useEffect(() => {
    let live = true
    setBusy(true)
    void p.client
      .skillFromChat({ cwd: p.cwd, text: p.text, save: false })
      .then((r) => {
        if (!live) return
        setName(r.draft.name)
        setDescription(r.draft.description)
        setBody(r.draft.body)
        setError(undefined)
      })
      .catch((e: any) => live && setError(String(e?.message ?? e)))
      .finally(() => live && setBusy(false))
    return () => {
      live = false
    }
  }, [p.client, p.cwd, p.text])

  return (
    <div className="modal-backdrop skl-save-back" data-testid="save-as-skill" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="modal skl-save-modal" role="dialog" aria-labelledby="save-as-skill-title">
        <header className="modal-h">
          <BookmarkPlus size={16} />
          <h3 id="save-as-skill-title">{t('Save as skill')}</h3>
          <span className="grow" />
          <button className="icon-btn" onClick={p.onClose} aria-label={t('Close')}>
            <X size={14} />
          </button>
        </header>
        <p className="faint xsmall skl-save-hint">{p.hint ?? t('Turns the selected chat text (or the last reply) into a reusable skill in your library.')}</p>
        {error && (
          <div className="ext-banner err" role="alert">
            {error}
          </div>
        )}
        <form
          className="skl-form"
          onSubmit={(e) => {
            e.preventDefault()
            setBusy(true)
            void p.client
              .skillFromChat({ cwd: p.cwd, scope, text: body, name: name.trim(), description: description.trim(), save: true })
              .then((r) => {
                const n = r.saved?.name ?? name.trim()
                p.onSavedScope?.(scope)
                p.onSaved(n)
              })
              .catch((err: any) => setError(String(err?.message ?? err)))
              .finally(() => setBusy(false))
          }}
        >
          <div className="skl-form-row">
            <label>
              {t('Name')}
              <input value={name} onChange={(e) => setName(e.target.value)} required pattern="[a-z0-9][a-z0-9\-]{0,63}" autoFocus />
            </label>
            <label>
              {t('Where')}
              <select value={scope} onChange={(e) => setScope(e.target.value as 'user' | 'project')}>
                <option value="user">{t('Your skills (~/.ode/skills)')}</option>
                <option value="project">{p.placeLabel ?? t('This project (.agent/skills)')}</option>
              </select>
            </label>
          </div>
          <label>
            {t('Description')}
            <input value={description} onChange={(e) => setDescription(e.target.value)} required maxLength={240} />
          </label>
          <label>
            {t('Instructions')}
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={10} required />
          </label>
          <div className="skl-form-acts">
            {p.onOpenLibrary && (
              <button type="button" className="btn sm ghost" onClick={p.onOpenLibrary}>
                {t('Open library')}
              </button>
            )}
            <span className="grow" />
            <button type="button" className="btn sm ghost" onClick={p.onClose}>
              {t('Cancel')}
            </button>
            <button type="submit" className="btn sm primary" disabled={busy || !name.trim() || !description.trim() || !body.trim()}>
              {busy ? <Spinner /> : <BookmarkPlus size={13} />} {t('Save skill')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
