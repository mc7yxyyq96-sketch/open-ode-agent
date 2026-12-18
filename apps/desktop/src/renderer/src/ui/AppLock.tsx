// 应用锁: Settings → About & updates → 应用锁 (set / change / remove the password, auto-lock time, lock with
// the computer) and the lock screen. The lock screen lives in its own React root next to #root (main.tsx), so the
// app keeps running underneath (turns, streams, drafts) while #root is hidden and inert: nothing of your chats is
// visible, focusable or reachable with the keyboard until the password is right. The password check is in main.
import { Lock, LockKeyhole, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { FREE_TRIES, IDLE_CHOICES, isLockShortcut, lockShortcutLabel, waitText, type AppLockError, type AppLockRequest, type AppLockResult, type AppLockState } from '../../../shared/app-lock'
import { t } from '../i18n'
import { useLocale } from '../i18n/react'
import { OdeMark } from './OdeMark'
import { useFold } from '../lib/fold-mode'
import { FoldSprite } from './FoldSprite'
import './app-lock.css'

export const LOCK_ROOT_ID = 'app-lock-root'
const platform = () => (typeof window === 'undefined' ? 'linux' : (window.agent?.platform ?? 'linux'))

export function appLockErrorText(e: AppLockError, s?: AppLockState, now = Date.now()): string {
  if (e === 'short') return t('Use at least 4 characters.')
  if (e === 'long') return t('That’s too long (128 characters at most).')
  if (e === 'mismatch') return t('The two passwords don’t match.')
  if (e === 'wrong') {
    const left = FREE_TRIES - (s?.fails ?? 0)
    if (s?.waitUntil) return t('Wrong password. Too many tries — wait {time} before the next one.', { time: waitText(s.waitUntil - now) })
    return left > 0 ? t('Wrong password ({n} more tries before a wait).', { n: left }) : t('Wrong password.')
  }
  if (e === 'wait') return s?.waitUntil ? t('Too many wrong tries. Try again in {time}.', { time: waitText(s.waitUntil - now) }) : t('Unlock Open Ode Agent first.')
  if (e === 'bad') return t('The lock file is damaged, so Open Ode Agent stays locked. Quit Open Ode Agent, delete app-lock.json in its data folder, then open it again.')
  if (e === 'already-set') return t('A password is already set.')
  return t('No password is set.')
}

export function idleLabel(m: number): string {
  if (m === 0) return t('Don’t lock on idle')
  if (m === 60) return t('After 1 hour')
  return m === 1 ? t('After 1 minute') : t('After {n} minutes', { n: m })
}

export function appLockDataFileHint(plat: string): string {
  if (plat === 'darwin') return '~/Library/Application Support/Ode Agent/app-lock.json'
  if (plat === 'win32') return '%APPDATA%\\Ode Agent\\app-lock.json'
  return '~/.config/Ode Agent/app-lock.json'
}

/** state + live updates from main (undefined outside the desktop app) */
function useAppLockState(): [AppLockState | undefined, (s: AppLockState) => void] {
  const bridge = window.agent?.appLock
  const [s, setS] = useState<AppLockState | undefined>(() => bridge?.initialState?.())
  useEffect(() => {
    if (!bridge) return
    let live = true
    void bridge.state().then((v) => live && setS(v), () => {})
    const off = bridge.onState((v) => live && setS(v))
    return () => ((live = false), off())
  }, [bridge])
  return [s, setS]
}

// ---------------------------------------------------------------- lock screen

export function AppLockHost() {
  useLocale()
  const [s, setS] = useAppLockState()
  const locked = !!s?.locked
  useEffect(() => {
    document.documentElement.toggleAttribute('data-app-locked', locked)
    if (!locked) return
    // #root and anything rendered straight into <body> (menus in portals) go inert, including ones added while locked
    const touched = new Set<HTMLElement>()
    const hold = () => {
      for (const el of document.body.children) if (el instanceof HTMLElement && el.id !== LOCK_ROOT_ID && !el.inert) (el.inert = true), touched.add(el)
    }
    hold()
    if (document.activeElement instanceof HTMLElement && !document.getElementById(LOCK_ROOT_ID)?.contains(document.activeElement)) document.activeElement.blur()
    const mo = new MutationObserver(hold)
    mo.observe(document.body, { childList: true })
    return () => {
      mo.disconnect()
      for (const el of touched) el.inert = false
    }
  }, [locked])
  useEffect(() => {
    if (!s?.enabled || s.locked) return
    const onKey = (e: KeyboardEvent) => {
      if (!isLockShortcut(e, platform())) return
      e.preventDefault()
      void window.agent?.appLock?.do({ op: 'lock' }).then((r) => setS(r.state), () => {})
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [s?.enabled, s?.locked, setS])
  if (!s?.locked) return null
  return <AppLockScreen s={s} onTry={(password) => window.agent!.appLock!.do({ op: 'unlock', password })} onState={setS} />
}

export function AppLockScreen({ s, onTry, onState, now: fixedNow }: { s: AppLockState; onTry(password: string): Promise<AppLockResult>; onState(s: AppLockState): void; now?: number }) {
  const fold = useFold()
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<AppLockError>()
  const [forgot, setForgot] = useState(false)
  const [tick, setTick] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  void tick // a second's tick re-renders the wait countdown
  const now = fixedNow ?? Date.now()
  const waiting = s.waitUntil > now
  useEffect(() => {
    if (!waiting || fixedNow) return
    const id = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [waiting, fixedNow])
  useEffect(() => input.current?.focus(), [busy, waiting])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!pw || busy || waiting) return
    setBusy(true)
    void onTry(pw)
      .then((r) => {
        onState(r.state)
        setPw('')
        setErr(r.ok ? undefined : r.error)
      })
      .finally(() => setBusy(false))
  }
  const broken = err === 'bad'
  const shown: AppLockError | undefined = waiting ? 'wait' : err
  return (
    <div className="al-screen" role="dialog" aria-modal="true" aria-labelledby="al-title" data-testid="app-lock-screen" data-waiting={waiting ? 'yes' : 'no'}>
      <form className="al-card" onSubmit={submit}>
        <div className="al-mark">
          {fold ? <FoldSprite size={75} /> : <OdeMark size={40} />}
          <span className="al-badge">
            <Lock size={12} />
          </span>
        </div>
        <h1 id="al-title" className="al-title">
          {t('Open Ode Agent is locked')}
        </h1>
        <p className="al-lead">{t('Enter your password to continue. Running tasks keep going while it’s locked.')}</p>
        <input
          ref={input}
          className="al-input"
          type="password"
          autoComplete="current-password"
          value={pw}
          disabled={busy || waiting || broken}
          onChange={(e) => (setPw(e.target.value), err !== 'bad' && setErr(undefined))}
          placeholder={t('Password')}
          aria-label={t('Password')}
          aria-invalid={!!shown}
          aria-describedby={shown ? 'al-password-error' : undefined}
          data-testid="app-lock-input"
        />
        {shown && (
          <div className="al-error" id="al-password-error" role="alert" data-testid="app-lock-error" data-error={shown}>
            {appLockErrorText(shown, s, now)}
          </div>
        )}
        <button type="submit" className="btn primary al-go" disabled={!pw || busy || waiting || broken} data-testid="app-lock-unlock">
          <LockKeyhole size={14} /> {busy ? t('Checking…') : t('Unlock')}
        </button>
        <button type="button" className="al-link" onClick={() => setForgot((v) => !v)} aria-expanded={forgot} data-testid="app-lock-forgot">
          {t('Forgot the password?')}
        </button>
        {forgot && (
          <p className="al-forgot" data-testid="app-lock-forgot-text">
            {t('The lock is a privacy screen on this computer, not encryption. To start over: quit Open Ode Agent, delete app-lock.json in its data folder, and open it again — your chats and settings stay.')}
            <br />
            <code className="faint xsmall">{appLockDataFileHint(platform())}</code>
          </p>
        )}
      </form>
    </div>
  )
}

// ---------------------------------------------------------------- settings card

type Form = 'set' | 'change' | 'remove' | undefined

export function AppLockSection() {
  const bridge = window.agent?.appLock
  const [s, setS] = useAppLockState()
  if (!bridge || !s) return null
  return <AppLockCard s={s} onDo={(r) => bridge.do(r).then((res) => (setS(res.state), res))} />
}

export function AppLockCard({ s, onDo, form: initialForm }: { s: AppLockState; onDo(r: AppLockRequest): Promise<AppLockResult>; form?: Form }) {
  const [form, setForm] = useState<Form>(initialForm)
  const [cur, setCur] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<AppLockError>()
  const [done, setDone] = useState<string>()
  // before a password exists the two options are picked locally and sent with it
  const [idleNew, setIdleNew] = useState(s.idleMinutes)
  const [sleepNew, setSleepNew] = useState(s.lockOnSleep)
  const idleV = s.enabled ? s.idleMinutes : idleNew
  const sleepV = s.enabled ? s.lockOnSleep : sleepNew
  const open = (f: Form) => (setForm(f), setCur(''), setPw(''), setPw2(''), setErr(undefined), setDone(undefined))
  const run = (r: AppLockRequest, ok?: string) => {
    setBusy(true)
    setErr(undefined)
    void onDo(r)
      .then(
        (res) => {
          if (!res.ok) return setErr(res.error)
          open(undefined)
          setDone(ok)
        },
        () => setErr('bad'),
      )
      .finally(() => setBusy(false))
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (form === 'set') run({ op: 'set', password: pw, confirm: pw2, idleMinutes: idleV, lockOnSleep: sleepV }, t('App lock is on.'))
    else if (form === 'change') run({ op: 'change', current: cur, password: pw, confirm: pw2 }, t('Password changed.'))
    else if (form === 'remove') run({ op: 'remove', current: cur }, t('App lock is off.'))
  }
  const key = lockShortcutLabel(platform())
  return (
    <div className="app-lock" data-testid="app-lock" data-enabled={s.enabled ? 'on' : 'off'}>
      <div className="sbx-net">
        <span className="sbx-net-icon">
          <ShieldCheck size={15} />
        </span>
        <div className="sbx-net-text">
          <div className="sbx-net-title">{t('App lock')}</div>
          <div className="faint xsmall" data-testid="app-lock-detail">
            {s.enabled ? t('Locks on its own and when you press {key}. A password opens it again.', { key }) : t('Off: anyone at this computer can open your chats.')}
          </div>
        </div>
        <span className="grow" />
        {s.enabled ? (
          <button type="button" className="btn small" disabled={busy} onClick={() => run({ op: 'lock' })} data-testid="app-lock-now" title={key}>
            <Lock size={13} /> {t('Lock now')}
          </button>
        ) : (
          form !== 'set' && (
            <button type="button" className="btn small" onClick={() => open('set')} data-testid="app-lock-set">
              {t('Set a password…')}
            </button>
          )
        )}
      </div>
      {(s.enabled || form === 'set') && (
        <div className="al-opts">
          <label className="al-opt small">
            <span>{t('Lock when idle')}</span>
            <select
              value={idleV}
              disabled={busy}
              onChange={(e) => (s.enabled ? run({ op: 'settings', idleMinutes: Number(e.target.value) }) : setIdleNew(Number(e.target.value)))}
              data-testid="app-lock-idle"
            >
              {IDLE_CHOICES.map((m) => (
                <option key={m} value={m}>
                  {idleLabel(m)}
                </option>
              ))}
            </select>
          </label>
          <label className="al-opt small">
            <input type="checkbox" checked={sleepV} disabled={busy} onChange={(e) => (s.enabled ? run({ op: 'settings', lockOnSleep: e.target.checked }) : setSleepNew(e.target.checked))} data-testid="app-lock-sleep" />
            <span>{t('Lock when the computer locks or sleeps')}</span>
          </label>
          {s.enabled && !form && (
            <span className="al-actions">
              <button type="button" className="al-link" onClick={() => open('change')} data-testid="app-lock-change">
                {t('Change password')}
              </button>
              <button type="button" className="al-link danger" onClick={() => open('remove')} data-testid="app-lock-remove">
                {t('Turn off')}
              </button>
            </span>
          )}
        </div>
      )}
      {form && (
        <form className="al-form" onSubmit={submit} data-testid={`app-lock-form-${form}`}>
          {form !== 'set' && (
            <input type="password" autoComplete="current-password" className="al-field" placeholder={t('Current password')} aria-label={t('Current password')} value={cur} onChange={(e) => setCur(e.target.value)} autoFocus />
          )}
          {form !== 'remove' && (
            <>
              <input type="password" autoComplete="new-password" className="al-field" placeholder={t('New password (at least 4 characters)')} aria-label={t('New password')} value={pw} onChange={(e) => setPw(e.target.value)} autoFocus={form === 'set'} />
              <input type="password" autoComplete="new-password" className="al-field" placeholder={t('Type it again')} aria-label={t('Type it again')} value={pw2} onChange={(e) => setPw2(e.target.value)} />
            </>
          )}
          <span className="al-form-row">
            <button type="submit" className={`btn small ${form === 'remove' ? 'danger' : 'primary'}`} disabled={busy || (form === 'remove' ? !cur : !pw || !pw2 || (form === 'change' && !cur))} data-testid="app-lock-submit">
              {form === 'set' ? t('Turn on app lock') : form === 'change' ? t('Change password') : t('Turn off app lock')}
            </button>
            <button type="button" className="btn small ghost" onClick={() => open(undefined)}>
              {t('Cancel')}
            </button>
          </span>
          {form === 'set' && <p className="faint xsmall al-note">{t('A privacy screen for when you step away, not encryption: files on this computer stay readable to anyone signed in as you. The password can’t be recovered.')}</p>}
        </form>
      )}
      {err && (
        <div className="autostart-note tone-warn xsmall" role="alert" data-testid="app-lock-card-error" data-error={err}>
          {appLockErrorText(err, s)}
        </div>
      )}
      {done && !err && (
        <div className="autostart-note tone-ok xsmall" data-testid="app-lock-done">
          {done}
        </div>
      )}
    </div>
  )
}
