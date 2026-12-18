// the first-run tour, the About page's "Crash reports & feedback" section and the feedback box.
// Crash reports are off until the user turns them on; feedback is saved as a file on this computer. Nothing here
// uploads anything: sharing is the user's own Copy / Save as file.
import type { ConfigResponse } from '@ode/server'
import { ArrowLeft, ArrowRight, Bug, Cpu, Check, CircleCheck, ClipboardCopy, FileDown, FolderOpen, KeyRound, Languages, Lightbulb, MessageSquareText, Monitor, Moon, Brain, Plug, RotateCcw, ShieldCheck, Sparkles, Sun, Trash2, Undo2, Wallet, X } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent as ReactKey } from 'react'
import { feedbackText, type DiagState, type FeedbackEntry, type FeedbackKind } from '../../../shared/diagnostics'
import { LOCALE_NAME, LOCALES, t, type LangPref } from '../i18n'
import { connectStatus, crashLine, diagSummary, dumpLine, dumpSummary, feedbackLine, TOUR_STEPS } from '../lib/onboarding'
import { relTime } from '../lib/dates'
import type { ThemePref } from '../lib/theme'
import { useFold } from '../lib/fold-mode'
import { FoldSprite } from './FoldSprite'
import { OdeMark } from './OdeMark'

/** The bridge's diagnostics state, kept fresh (undefined outside the desktop app). */
export function useDiagnostics(): DiagState | undefined {
  const [s, setS] = useState<DiagState>()
  useEffect(() => {
    const d = window.agent?.diagnostics
    if (!d) return
    void d.state().then(setS, () => {})
    return d.onState(setS)
  }, [])
  return s
}

function Switch({ on, label, onChange, testid }: { on: boolean; label: string; onChange(v: boolean): void; testid?: string }) {
  return (
    <label className="xa-switch" title={label} data-testid={testid}>
      <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span className="xa-track" aria-hidden>
        <span className="xa-thumb" />
      </span>
    </label>
  )
}

/** Keep keyboard navigation within the active tour, feedback or notices sheet. */
export function keepSystemFocus(e: ReactKey<HTMLDivElement>) {
  if (e.key !== 'Tab' || e.defaultPrevented) return
  const stops = e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, textarea:enabled')
  const first = stops[0], last = stops[stops.length - 1]
  if (first && last && (e.shiftKey ? e.target === first || e.target === e.currentTarget.querySelector('.onb-main') : e.target === last)) {
    e.preventDefault()
    const next = e.shiftKey ? last : first
    next.focus()
  }
}

type TourProps = {
  step: number
  config?: ConfigResponse
  diag?: DiagState
  theme: { pref: ThemePref; set(p: ThemePref): void }
  lang: { pref: LangPref; set(p: LangPref): void }
  onStep(n: number): void
  /** finished (done) or closed early (skip) */
  onClose(how: 'done' | 'skip'): void
  onConnect(): void
  onOpenFolder(): void
}

export function OnboardingTour({ step, config, diag, theme, lang, onStep, onClose, onConnect, onOpenFolder }: TourProps) {
  const fold = useFold()
  const id = TOUR_STEPS[step] ?? 'welcome'
  const last = step === TOUR_STEPS.length - 1
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.documentElement.hasAttribute('data-app-locked')) return
      if (e.key === 'Escape') onClose('skip')
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  useEffect(() => {
    const page = box.current?.querySelector<HTMLElement>('.onb-main')
    if (!page) return
    page.scrollTop = 0
    const target = page.scrollHeight > page.clientHeight ? page : page.querySelector<HTMLElement>('[data-autofocus]')
    target?.focus({ preventScroll: true })
  }, [step])
  const titles: Record<(typeof TOUR_STEPS)[number], string> = {
    welcome: t('Welcome to Open Ode Agent'),
    connect: t('Connect a model'),
    control: t('You stay in control'),
    privacy: t('Your data stays here'),
  }
  return (
    <div className="overlay onb-overlay">
      <div className="onb pop-in" role="dialog" aria-modal="true" aria-labelledby="onb-title" data-testid="onboarding" data-step={id} ref={box} onKeyDown={keepSystemFocus}>
        <aside className="onb-rail" aria-hidden>
          <span className="onb-mark">
            {fold ? <FoldSprite size={60} /> : <OdeMark size={30} tone="solid" />}
          </span>
          <div className="onb-rail-name">Open Ode Agent</div>
          <div className="onb-rail-tag">{fold ? t('What would you like to do?') : t('A coding agent that asks first and remembers what you teach it.')}</div>
          <ol className="onb-rail-steps">
            {TOUR_STEPS.map((s, i) => (
              <li key={s} className={i === step ? 'now' : i < step ? 'past' : ''}>
                <span className="onb-rail-dot">{i < step ? <Check size={11} /> : i + 1}</span>
                {titles[s]}
              </li>
            ))}
          </ol>
          {fold && (
            <svg className="onb-hills" viewBox="0 0 248 95" aria-hidden>
              <path fill="currentColor" opacity=".11" d="M0 40 Q55 12 133 55 T248 37 V95 H0Z" />
              <path fill="currentColor" opacity=".21" d="M0 78 C73 106 166 20 248 37 V95 H0Z" />
              <path fill="currentColor" opacity=".22" d="M0 45 Q59 82 140 75 T248 84 V95 H0Z" />
            </svg>
          )}
        </aside>
        <section className="onb-main" tabIndex={-1}>
          <header className="onb-head">
            <div className="faint xsmall onb-count">{t('Step {n} of {total}', { n: step + 1, total: TOUR_STEPS.length })}</div>
            <span className="grow" />
            <button className="link-btn faint small" onClick={() => onClose('skip')} data-testid="onb-skip">
              {t('Skip tour')}
            </button>
            <button className="icon-btn sm" onClick={() => onClose('skip')} title={t('Close (Esc)')} aria-label={t('Close the tour')}>
              <X size={15} />
            </button>
          </header>
          <h2 id="onb-title" className="onb-title">
            {titles[id]}
          </h2>
          <div className="onb-body" key={id}>
            {id === 'welcome' && <WelcomeStep theme={theme} lang={lang} />}
            {id === 'connect' && <ConnectStep config={config} onConnect={onConnect} />}
            {id === 'control' && <ControlStep />}
            {id === 'privacy' && <PrivacyStep diag={diag} />}
          </div>
          <footer className="onb-foot">
            <div className="onb-dots" role="tablist" aria-label={t('Tour steps')}>
              {TOUR_STEPS.map((s, i) => (
                <button key={s} role="tab" aria-selected={i === step} aria-label={titles[s]} className={`onb-dot ${i === step ? 'on' : ''}`} onClick={() => onStep(i)} />
              ))}
            </div>
            <span className="grow" />
            {step > 0 && (
              <button className="btn sm" onClick={() => onStep(step - 1)} data-testid="onb-back">
                <ArrowLeft size={13} /> {t('Back')}
              </button>
            )}
            {last ? (
              <>
                <button className="btn sm" onClick={() => onClose('done')} data-testid="onb-done">
                  {t('Done')}
                </button>
                <button className="btn sm primary" onClick={() => (onClose('done'), onOpenFolder())} data-testid="onb-open" data-autofocus>
                  <FolderOpen size={13} /> {t('Open a project folder')}
                </button>
              </>
            ) : (
              <button className="btn sm primary" onClick={() => onStep(step + 1)} data-testid="onb-next" data-autofocus>
                {t('Next')} <ArrowRight size={13} />
              </button>
            )}
          </footer>
        </section>
      </div>
    </div>
  )
}

function Choice<T extends string>({ value, options, onPick, label }: { value: T; options: Array<{ id: T; label: string; icon?: React.ReactNode }>; onPick(v: T): void; label: string }) {
  return (
    <div className="onb-choice" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} role="radio" aria-checked={value === o.id} className={value === o.id ? 'on' : ''} onClick={() => onPick(o.id)}>
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  )
}

function WelcomeStep({ theme, lang }: Pick<TourProps, 'theme' | 'lang'>) {
  return (
    <>
      <p className="onb-lead">{t('Open a project and say what you want. Open Ode Agent reads the code, shows every change as a diff and asks before it edits a file or runs a command.')}</p>
      <div className="onb-field">
        <div className="onb-label">
          <Languages size={14} /> {t('Language')}
        </div>
        <Choice<LangPref> label={t('Language')} value={lang.pref} onPick={lang.set} options={[{ id: 'system', label: t('Follow system') }, ...LOCALES.map((l) => ({ id: l, label: LOCALE_NAME[l] }))]} />
      </div>
      <div className="onb-field">
        <div className="onb-label">
          <Sun size={14} /> {t('Look')}
        </div>
        <Choice<ThemePref>
          label={t('Look')}
          value={theme.pref}
          onPick={theme.set}
          options={[
            { id: 'system', label: t('Match system'), icon: <Monitor size={13} /> },
            { id: 'dark', label: t('Dark'), icon: <Moon size={13} /> },
            { id: 'light', label: t('Light'), icon: <Sun size={13} /> },
          ]}
        />
      </div>
      <p className="faint xsmall">{t('Both can be changed later from the command palette (Ctrl/⌘ K).')}</p>
    </>
  )
}

function ConnectStep({ config, onConnect }: { config?: ConfigResponse; onConnect(): void }) {
  const s = connectStatus(config)
  return (
    <>
      <p className="onb-lead">{t('Open Ode Agent works with DeepSeek, OpenAI, Anthropic, Gemini, Qwen, Kimi, GLM, OpenRouter or a local Ollama. Bring your own key; you pay the provider directly.')}</p>
      <div className={`onb-status tone-${s.tone}`} data-testid="onb-connect-status">
        <span className="onb-status-icon">{s.tone === 'ok' ? <CircleCheck size={16} /> : <KeyRound size={16} />}</span>
        <div className="grow">
          <div className="onb-status-title">{s.title}</div>
          {s.detail && <div className="faint xsmall">{s.detail}</div>}
        </div>
        <button className={`btn sm ${s.tone === 'ok' ? '' : 'primary'}`} onClick={onConnect} data-testid="onb-connect">
          <Plug size={13} /> {s.tone === 'ok' ? t('Manage connections') : t('Connect a provider')}
        </button>
      </div>
      {s.tone !== 'ok' && <p className="faint xsmall">{t('No key yet? You can still look around: the built-in demo model answers offline, for free.')}</p>}
    </>
  )
}

function ControlStep() {
  const cards = [
    { icon: <ShieldCheck size={16} />, title: t('It asks before it acts'), text: t('File edits and commands wait for your OK, one step at a time. Pick Ask, Accept edits, Plan, Auto or Full access in the composer.') },
    { icon: <Undo2 size={16} />, title: t('Every step can be undone'), text: t('Rewind a chat to any earlier message and the files go back with it.') },
    { icon: <Brain size={16} />, title: t('Memory you can read and undo'), text: t('What it remembers and the lessons it learns are listed in Memory and Experience. Edit, forget or undo any of them, even mid-task.') },
    { icon: <Wallet size={16} />, title: t('Costs in plain sight'), text: t('Usage shows what each chat cost. Set a daily spend limit and it stops before going over.') },
  ]
  return (
    <div className="onb-cards">
      {cards.map((c) => (
        <div className="onb-card" key={c.title}>
          <span className="onb-card-icon">{c.icon}</span>
          <div>
            <div className="onb-card-title">{c.title}</div>
            <div className="faint small">{c.text}</div>
          </div>
        </div>
      ))}
    </div>
  )
}

function PrivacyStep({ diag }: { diag?: DiagState }) {
  const bridge = window.agent?.diagnostics
  const on = diag?.crashReports ?? false
  return (
    <>
      <p className="onb-lead">{t('Open Ode Agent sends no usage data. It only talks to the model providers you connect (and an update feed, if this build has one).')}</p>
      <div className={`onb-status ${on ? 'tone-ok' : ''}`}>
        <span className="onb-status-icon">
          <Bug size={16} />
        </span>
        <div className="grow">
          <div className="onb-status-title">{t('Keep crash reports on this computer')}</div>
          <div className="faint xsmall">
            {on
              ? t('On. When something breaks, a short report is saved in {folder}. Keys, tokens and your home folder are hidden.', { folder: diag?.folder ?? '' })
              : t('Off by default. Turn it on to save a short report when something breaks, so you can look at it or share it yourself.')}
          </div>
        </div>
        <Switch on={on} label={t('Keep crash reports on this computer')} onChange={(v) => void bridge?.set(v)} testid="onb-crash" />
      </div>
      <div className="onb-status">
        <span className="onb-status-icon">
          <MessageSquareText size={16} />
        </span>
        <div className="grow">
          <div className="onb-status-title">{t('Feedback, on your terms')}</div>
          <div className="faint xsmall">{t('About → Write feedback saves your note as a file you can copy into an email or an issue. Nothing is sent for you.')}</div>
        </div>
      </div>
      <p className="faint xsmall">{t('You can change this any time in About & updates.')}</p>
    </>
  )
}

/** About page: the switch, what's saved, open / export / clear, write feedback, show the tour again. */
export function DiagnosticsSection({ diag, onFeedback, onTour }: { diag?: DiagState; onFeedback(): void; onTour?(): void }) {
  const bridge = window.agent?.diagnostics
  const s = diagSummary(diag)
  const [confirm, setConfirm] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)
  const list = [...(diag?.crashes ?? [])].reverse().slice(0, 4)
  return (
    <div className="diag" data-testid="diag-section">
      <div className="diag-head">
        <span className="sbx-net-icon">
          <Bug size={15} />
        </span>
        <div className="sbx-net-text">
          <div className="sbx-net-title">{t('Crash reports & feedback')}</div>
          <div className="faint xsmall" data-testid="diag-status">
            <b className="diag-state">{s.title}</b> · {s.detail}
          </div>
        </div>
        <span className="grow" />
        {diag && <Switch on={diag.crashReports} label={t('Keep crash reports on this computer')} onChange={(v) => void bridge?.set(v)} testid="diag-switch" />}
      </div>
      {list.length > 0 && (
        <ul className="diag-list" aria-label={t('Recent crash reports')}>
          {list.map((c) => {
            const l = crashLine(c)
            return (
              <li key={c.at + c.message}>
                <span className="diag-src">{l.source}</span>
                <span className="diag-msg mono" title={c.stack ?? c.message}>
                  {l.message}
                </span>
                <span className="faint xsmall diag-when" title={new Date(l.at).toLocaleString()}>
                  {relTime(l.at)}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <RecentFeedback diag={diag} />
      <NativeDumps diag={diag} onSaved={setSaved} />
      <div className="diag-actions">
        <button className="btn sm primary" onClick={onFeedback} data-testid="diag-feedback">
          <MessageSquareText size={13} /> {t('Write feedback…')}
        </button>
        {diag && (
          <button className="btn sm" onClick={() => void bridge?.open()}>
            <FolderOpen size={13} /> {t('Show folder')}
          </button>
        )}
        {!!diag?.crashes.length && (
          <button className="btn sm" onClick={() => void bridge?.exportFile().then((p) => p && setSaved(p))}>
            <FileDown size={13} /> {t('Save as a file…')}
          </button>
        )}
        {!!diag?.crashes.length &&
          (confirm ? (
            <span className="diag-confirm">
              {t('Delete the saved crash reports?')}
              <button className="btn sm danger" onClick={() => void bridge?.clear('crashes').then(() => setConfirm(false))}>
                <Trash2 size={13} /> {t('Delete')}
              </button>
              <button className="btn sm" onClick={() => setConfirm(false)}>
                {t('Cancel')}
              </button>
            </span>
          ) : (
            <button className="btn sm" onClick={() => setConfirm(true)}>
              <Trash2 size={13} /> {t('Clear')}
            </button>
          ))}
        <span className="grow" />
        {onTour && (
          <button className="link-btn small" onClick={onTour} data-testid="diag-tour">
            <RotateCcw size={12} /> {t('Show the welcome tour again')}
          </button>
        )}
      </div>
      {saved && <div className="faint xsmall">{t('Saved to {path}', { path: saved })}</div>}
    </div>
  )
}

/** the newest saved notes, each with Copy. */
function RecentFeedback({ diag }: { diag?: DiagState }) {
  const [copied, setCopied] = useState<string | null>(null)
  const list = diag?.recentFeedback ?? []
  if (!list.length) return null
  const more = (diag?.feedback ?? 0) - list.length
  const copy = (f: FeedbackEntry) =>
    void navigator.clipboard?.writeText(feedbackText(f, t)).then(
      () => (setCopied(f.at), setTimeout(() => setCopied((c) => (c === f.at ? null : c)), 1600)),
      () => {},
    )
  return (
    <div className="diag-fb" data-testid="diag-recent-feedback">
      <div className="diag-fb-head faint xsmall">
        {t('Recent feedback')}
        {more > 0 && <span> · {t('{n} more in the folder', { n: more })}</span>}
      </div>
      <ul className="diag-list" aria-label={t('Recent feedback')}>
        {list.map((f) => {
          const l = feedbackLine(f)
          return (
            <li key={f.at + f.text.slice(0, 20)} data-testid="diag-fb-row">
              <span className="diag-fb-kind">{l.kind}</span>
              <span className="diag-msg" title={f.text}>
                {l.preview}
              </span>
              <span className="faint xsmall diag-when" title={new Date(l.at).toLocaleString()}>
                {relTime(l.at)}
              </span>
              <button className="icon-btn sm diag-fb-copy" onClick={() => copy(f)} aria-label={t('Copy')} title={copied === f.at ? t('Copied') : t('Copy')}>
                {copied === f.at ? <Check size={13} /> : <ClipboardCopy size={13} />}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** minidumps from hard crashes (the app, a window, graphics), kept in diagnostics/native. */
function NativeDumps({ diag, onSaved }: { diag?: DiagState; onSaved(path: string): void }) {
  const bridge = window.agent?.diagnostics
  const [confirm, setConfirm] = useState(false)
  const s = dumpSummary(diag)
  if (!s.show) return null
  const dumps = diag?.dumps ?? []
  return (
    <div className={`diag-dumps tone-${s.tone}`} data-testid="dumps">
      <div className="diag-dumps-head">
        <span className="diag-dumps-icon" aria-hidden>
          <Cpu size={14} />
        </span>
        <div className="grow">
          <div className="diag-dumps-title">
            {t('Native crash dumps')} <span className="faint">·</span> <span data-testid="dumps-status">{s.title}</span>
          </div>
          <div className="faint xsmall">{s.detail}</div>
        </div>
      </div>
      {dumps.length > 0 && (
        <ul className="diag-list" aria-label={t('Native crash dumps')}>
          {dumps.slice(0, 5).map((x) => {
            const l = dumpLine(x)
            return (
              <li key={x.id} data-testid="dump-row">
                <span className={`diag-src dump-src-${x.process}`}>{l.process}</span>
                <span className="diag-msg mono" title={x.id}>
                  {t('Crash dump')} · {l.size}
                </span>
                <span className="faint xsmall diag-when" title={new Date(l.at).toLocaleString()}>
                  {relTime(l.at)}
                </span>
                <button className="btn sm ghost" onClick={() => void bridge?.saveDump(x.id).then((p) => p && onSaved(p))} title={t('Save this dump as a file…')} data-testid="dump-save">
                  <FileDown size={13} /> {t('Save as…')}
                </button>
              </li>
            )
          })}
          {dumps.length > 5 && <li className="faint xsmall">{t('{n} more in the folder', { n: dumps.length - 5 })}</li>}
        </ul>
      )}
      {dumps.length > 0 && (
        <div className="diag-actions">
          <span className="faint xsmall grow diag-dumps-note">
            <ShieldCheck size={12} /> {t('A dump is a snapshot of memory, so it can hold bits of what you were working on and can’t be cleaned like the reports above. It never leaves this computer: only share it with someone you trust.')}
          </span>
          {confirm ? (
            <span className="diag-confirm">
              {t('Delete all crash dumps?')}
              <button className="btn sm danger" onClick={() => void bridge?.deleteDumps('all').then(() => setConfirm(false))} data-testid="dumps-clear-yes">
                <Trash2 size={13} /> {t('Delete')}
              </button>
              <button className="btn sm" onClick={() => setConfirm(false)}>
                {t('Cancel')}
              </button>
            </span>
          ) : (
            <button className="btn sm" onClick={() => setConfirm(true)} data-testid="dumps-clear">
              <Trash2 size={13} /> {t('Delete dumps')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

const KINDS: Array<{ id: FeedbackKind; label: string; icon: React.ReactNode }> = [
  { id: 'bug', label: 'Something broke', icon: <Bug size={14} /> },
  { id: 'idea', label: 'Idea', icon: <Lightbulb size={14} /> },
  { id: 'other', label: 'Other', icon: <Sparkles size={14} /> },
]

/** The feedback box: kind + text (+ recent crash reports), saved on this computer; then Copy / Show folder. */
export function FeedbackDialog({ diag, version, onClose }: { diag?: DiagState; version?: string; onClose(): void }) {
  const bridge = window.agent?.diagnostics
  const fold = useFold()
  const savingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  const [kind, setKind] = useState<FeedbackKind>('bug')
  const [text, setText] = useState('')
  const [withCrashes, setWithCrashes] = useState(true)
  const [saved, setSaved] = useState<FeedbackEntry | null>(null)
  const [copied, setCopied] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || document.documentElement.hasAttribute('data-app-locked')) return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [onClose])
  const crashes = diag?.crashes.length ?? 0
  const save = async () => {
    if (savingRef.current || saved || !text.trim()) return
    savingRef.current = true
    setSaving(true)
    setErr('')
    try {
      const r = await bridge?.feedback({ kind, text, includeCrashes: withCrashes && crashes > 0 })
      if (r) setSaved(r)
      else setErr(t('Write a few words first.'))
    } catch {
      setErr(t('Couldn’t save it. Try again.'))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  const copy = (f: FeedbackEntry) => void navigator.clipboard?.writeText(feedbackText(f, t)).then(() => setCopied(true), () => {})
  return (
    <div className="overlay fb-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fb pop-in" role="dialog" aria-modal="true" aria-labelledby="fb-title" data-testid="feedback" onKeyDown={keepSystemFocus}>
        <header className="onb-head">
          {fold ? <FoldSprite size={32} /> : <MessageSquareText size={16} className="fb-icon" />}
          <h2 id="fb-title" className="fb-title">
            {t('Feedback')}
          </h2>
          <span className="grow" />
          <button className="icon-btn sm" onClick={onClose} title={t('Close (Esc)')} aria-label={t('Close feedback')}>
            <X size={15} />
          </button>
        </header>
        {saved ? (
          <div className="fb-done" data-testid="feedback-saved" role="status">
            <span className="fb-done-icon">
              <CircleCheck size={22} />
            </span>
            <div className="fb-done-title">{t('Saved on this computer. Nothing was sent.')}</div>
            <p className="faint small">{t('To share it, copy it into an email or an issue, or send the file from the folder. Anything that looked like a key or token was hidden.')}</p>
            <pre className="fb-preview mono">{feedbackText(saved, t)}</pre>
            <div className="diag-actions">
              <button className="btn sm primary" onClick={() => copy(saved)} data-testid="feedback-copy">
                {copied ? <Check size={13} /> : <ClipboardCopy size={13} />} {copied ? t('Copied') : t('Copy')}
              </button>
              <button className="btn sm" onClick={() => void bridge?.open()}>
                <FolderOpen size={13} /> {t('Show folder')}
              </button>
              <span className="grow" />
              <button className="btn sm" onClick={onClose}>
                {t('Done')}
              </button>
            </div>
          </div>
        ) : (
          <div className="fb-body" aria-busy={saving}>
            <div className="onb-choice" role="radiogroup" aria-label={t('What is it about?')}>
              {KINDS.map((k) => (
                <button key={k.id} role="radio" disabled={saving} aria-checked={kind === k.id} className={kind === k.id ? 'on' : ''} onClick={() => setKind(k.id)} data-kind={k.id}>
                  {k.icon}
                  {t(k.label)}
                </button>
              ))}
            </div>
            <textarea
              className="fb-text"
              readOnly={saving}
              value={text}
              autoFocus
              maxLength={4000}
              rows={6}
              placeholder={kind === 'bug' ? t('What happened, and what did you expect?') : kind === 'idea' ? t('What would make Open Ode Agent better for you?') : t('Tell us anything')}
              onChange={(e) => setText(e.target.value)}
              aria-label={t('Your feedback')}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void save()
                }
              }}
            />
            <div className="fb-meta faint xsmall">
              <span>{t('Adds the app version ({v}) and your system. Keys and tokens are hidden.', { v: version ?? '?' })}</span>
              <span className="grow" />
              <span>{text.length}/4000</span>
            </div>
            {crashes > 0 && (
              <label className="fb-check small">
                <input type="checkbox" disabled={saving} checked={withCrashes} onChange={(e) => setWithCrashes(e.target.checked)} />
                {t('Include the last {n} crash reports (message only)', { n: Math.min(crashes, 5) })}
              </label>
            )}
            {err && (
              <div className="fb-err small" role="alert">
                {err}
              </div>
            )}
            <div className="diag-actions">
              <span className="faint xsmall">{t('Saved on this computer only.')}</span>
              <span className="grow" />
              <button className="btn sm" onClick={onClose}>
                {t('Cancel')}
              </button>
              <button className="btn sm primary" onClick={() => void save()} disabled={saving || !text.trim()} data-testid="feedback-save">
                <Check size={13} /> {saving ? t('Saving…') : t('Save feedback')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
