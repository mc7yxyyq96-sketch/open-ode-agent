import type { AgentClient } from '@ode/client'
import type { RewindPreview, RewindResponse, StepRewindPreview } from '@ode/server'
import { AlertTriangle, FileText, History, Loader2, Terminal } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { defaultMode, FILE_BADGE, isNoop, modeOptions, relPath, REWIND_MODES, rewindSummary, STEP_MODES, willKeep, type RewindMode } from '../lib/rewind'
import { Kbd } from './Menu'
import { ShellChangeList } from './ShellChange'
import { RewindDiff } from './RewindDiff'
import { t, tn } from '../i18n'
import { serverError } from '../lib/core-text'

/** Confirm dialog for rewinding a session to before one of the user's messages (BL-024), or (INV-2b `step`) the code to before one tool call. */
export function RewindDialog(props: {
  client: AgentClient
  sessionId: string
  index: number
  /** INV-2b: a tool call id: back to just before that call (code only, or INV-2c code + conversation) */
  step?: string
  cwd?: string
  onClose(): void
  onDone(r: RewindResponse): void
}) {
  const { client, sessionId, index, step, cwd, onClose, onDone } = props
  const [plan, setPlan] = useState<RewindPreview & Partial<Pick<StepRewindPreview, 'step' | 'chat'>>>()
  const [error, setError] = useState<string>()
  const [mode, setMode] = useState<RewindMode>(step ? 'code' : 'both')
  const modes = step ? STEP_MODES : REWIND_MODES
  const [working, setWorking] = useState(false)
  // INV-2a: files changed since the agent's last edit are kept unless this is ticked
  const [overwrite, setOverwrite] = useState(false)

  useEffect(() => {
    let live = true
    setError(undefined)
    // INV-2c: a step's preview depends on the mode (with the conversation the cut can widen to sibling calls)
    ;(step ? client.stepRewindPreview(sessionId, step, mode === 'both') : client.rewindPreview(sessionId, index)).then(
      (p) => live && (setPlan(p), !step && setMode(defaultMode(p))),
      (e) => live && setError(serverError(String(e?.message ?? e))),
    )
    return () => {
      live = false
    }
  }, [client, sessionId, index, step, step && mode])

  const noop = !plan || isNoop(plan, mode, overwrite)
  const confirm = useCallback(async () => {
    if (!plan || noop || working) return
    setWorking(true)
    setError(undefined)
    try {
      onDone(await client.rewind(sessionId, { index, ...modeOptions(mode), ...(overwrite ? { overwriteChanged: true } : {}), ...(step ? { step, conversation: mode === 'both' } : {}) }))
    } catch (e: any) {
      setError(serverError(String(e?.message ?? e)))
      setWorking(false)
    }
  }, [plan, noop, working, onDone, client, sessionId, index, mode, overwrite, step])

  useEffect(() => {
    const isEditable = (n: EventTarget | Element | null): boolean => {
      if (!(n instanceof HTMLElement)) return false
      if (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.isContentEditable) return true
      const ce = n.getAttribute('contenteditable')
      if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true
      return !!n.closest?.('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]')
    }
    const h = (e: KeyboardEvent) => {
      const editable = isEditable(e.target) || isEditable(document.activeElement)
      if (e.key === 'Escape') (e.preventDefault(), onClose())
      else if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !editable && !(e.target instanceof HTMLButtonElement)) (e.preventDefault(), void confirm())
      else if (!editable && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === '1' || e.key === '2' || e.key === '3') && modes[Number(e.key) - 1]) setMode(modes[Number(e.key) - 1]!.id)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose, confirm, modes])

  const o = modeOptions(mode)
  const outside = plan?.files.filter((f) => willKeep(f)) ?? []
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet rewind-dialog pop-in" role="dialog" aria-label={t('Rewind')} aria-modal="true">
        <h2>
          <History size={16} /> {step ? (mode === 'both' ? t('Rewind to before this step') : t('Rewind code to before this step')) : t('Rewind to before this message')}
        </h2>
        {!plan && !error && (
          <div className="rw-loading">
            <Loader2 size={14} className="spin" /> {t('Looking at what changed…')}
          </div>
        )}
        {plan && (
          <>
            {plan.step && (
              <div className="rw-step" data-rw-step>
                <code>{plan.step.label}</code> <span className="rw-kept">{t('step {n} of {total} for this message', { n: plan.step.position, total: plan.step.total })}</span>
              </div>
            )}
            <blockquote className="rw-prompt">{plan.prompt || <em>{t('(empty message)')}</em>}</blockquote>
            <div className="rw-modes" role="radiogroup" aria-label={t('What to rewind')}>
              {modes.map((m, i) => (
                <button key={m.id} data-mode={m.id} role="radio" aria-checked={mode === m.id} className={mode === m.id ? 'on' : ''} onClick={() => setMode(m.id)} title={t(m.hint)}>
                  <span>{t(m.label)}</span>
                  <Kbd>{String(i + 1)}</Kbd>
                </button>
              ))}
            </div>
            <p className="rw-hint">{t(modes.find((m) => m.id === mode)!.hint)}</p>
            {step && mode === 'both' && plan.chat?.widened && (
              <div className="rw-note" data-rw-widened>
                <AlertTriangle size={12} /> {t('Calls the agent made in the same reply are undone too, so the code matches the conversation.')}
              </div>
            )}

            <div className={`rw-section ${o.code ? '' : 'dim'}`}>
              <div className="rw-label">
                {t('Files')} {o.code ? '' : <span className="rw-kept">{t('· kept as they are')}</span>}
              </div>
              {plan.files.length === 0 ? (
                <div className="rw-empty">{t("The agent didn't change any files after this message.")}</div>
              ) : (
                <ul className="rw-files">
                  {plan.files.map((f) => {
                    const keep = o.code && willKeep(f, overwrite)
                    const b = keep ? { label: 'Keep', tone: 'muted' as const } : FILE_BADGE[f.action]
                    return (
                      <li key={f.path} className="rw-file" title={f.path}>
                        <FileText size={13} />
                        <span className="rw-path">{relPath(f.path, cwd)}</span>
                        {f.changedOutside && (
                          <span className="rw-warn" title={t("Changed after the agent's last edit (by you or a command). Kept as it is unless you choose to overwrite it.")}>
                            <AlertTriangle size={12} /> {t('changed since')}
                          </span>
                        )}
                        <span className={`rw-badge ${b.tone}`}>{t(b.label)}</span>
                        {!keep && f.action !== 'unavailable' && <RewindDiff client={client} sessionId={sessionId} at={step ? { step: plan.step?.toolCallId ?? step } : { index }} path={f.path} />}
                      </li>
                    )
                  })}
                </ul>
              )}
              {o.code && outside.length > 0 && (
                <label className="rw-overwrite" data-rw-overwrite>
                  <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
                  <span>
                    {tn(outside.length, "Also overwrite the {n} file changed outside the agent's edits", "Also overwrite the {n} files changed outside the agent's edits")}
                    <br />
                    <span className="rw-kept">{overwrite ? t('Their current content is saved first, so you can still undo this.') : t('Off: they stay exactly as they are now.')}</span>
                  </span>
                </label>
              )}
              {o.code && plan.files.length > 0 && (
                <div className="rw-note" data-rw-undo-hint>
                  <History size={12} /> {t('Every rewind leaves a restore point: you can undo it from the chat.')}
                </div>
              )}
            </div>

            {o.code && plan.shell && (
              <div className="rw-section" data-rw-shell-section>
                <div className="rw-label">{t('Agent shell')}</div>
                <ShellChangeList change={plan.shell} />
                <div className="rw-note">{t('The folder and variables of the agent\'s commands go back too. Secret values are never stored, so a secret can only come back while this app still remembers it.')}</div>
              </div>
            )}

            {plan.irreversible.length > 0 && (
              <div className="rw-section">
                <div className="rw-label">{t('Not undone')}</div>
                <ul className="rw-cmds">
                  {plan.irreversible.map((a, i) => (
                    <li key={i}>
                      <Terminal size={12} />
                      <code>{a.summary}</code>
                    </li>
                  ))}
                </ul>
                <div className="rw-note">{t("Commands may have changed things a rewind can't see (installs, databases, other files).")}</div>
              </div>
            )}
          </>
        )}
        {error && <div className="rw-note danger">{error}</div>}
        <div className="rw-foot">
          <span className="rw-summary">{plan ? rewindSummary(plan, mode, overwrite) : ''}</span>
          <button className="btn ghost" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button className="btn primary" onClick={() => void confirm()} disabled={noop || working} autoFocus>
            {working ? <Loader2 size={13} className="spin" /> : <History size={13} />} {t('Rewind')} <Kbd>↵</Kbd>
          </button>
        </div>
      </div>
    </div>
  )
}
