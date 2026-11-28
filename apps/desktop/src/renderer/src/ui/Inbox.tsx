import { Bell, BellOff, Undo2, CircleCheck, CircleX, MessageCircleQuestion, Play, ShieldAlert, Volume2, VolumeX, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { WaitingResponse } from '@ode/server'
import { askLine, openNow, waitingLine } from '../lib/waiting-bell'
import { relTime } from '../lib/dates'
import { t } from '../i18n'
import { SwipeRow } from './SwipeRow'
import { modKey } from './hooks'
import { UNDO_MS, focusAfter, quote, withoutPending, type PendingRemoval, type RemovalKind } from '../lib/swipe-remove'
import { durationLabel, kindTitle, playChime, type InboxItem, type NoticeKind, type NotifySettings, type Waiting } from '../lib/notify'
import { maskReply } from '../lib/mask' // INV-7i

export type InboxTab = 'activity' | 'settings'

const ICON: Record<NoticeKind, ReactNode> = {
  approval: <ShieldAlert size={15} />,
  question: <MessageCircleQuestion size={15} />,
  done: <CircleCheck size={15} />,
  failed: <CircleX size={15} />,
}

/** BL-084: the bell in the header. Badge = sessions waiting on you + finished runs you haven't seen. */
export function BellButton({ count, waiting, muted, open, onClick }: { count: number; waiting: boolean; muted: boolean; open: boolean; onClick(): void }) {
  return (
    <button
      className={`bell-btn ${open ? 'on' : ''} ${waiting ? 'waiting' : ''}`}
      onClick={onClick}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={count ? t('Notifications, {n} new', { n: count }) : t('Notifications')}
      title={muted ? t('Notifications (system notifications off)') : t('Notifications')}
    >
      {muted ? <BellOff size={15} /> : <Bell size={15} />}
      {count > 0 && <span className="bell-count">{count > 99 ? '99+' : count}</span>}
    </button>
  )
}

export function Inbox(p: {
  tab: InboxTab
  onTab(t: InboxTab): void
  items: InboxItem[]
  waiting: Waiting[]
  /** INV-7g: GET /api/waiting — one row per request, masked */
  now?: WaitingResponse
  viewing?: string
  settings: NotifySettings
  onSettings(s: NotifySettings): void
  onOpen(sessionId: string): void
  onReadAll(): void
  onClear(): void
  /** BL-154: take these Activity rows away for good (after their Undo ran out); falls back to onClear for a full clear */
  onRemove?(ids: string[]): void
  onTest(): void
  onClose(): void
  project(cwd: string): string
}) {
  const root = useRef<HTMLDivElement>(null)
  // BL-154: a removal waits UNDO_MS behind an Undo bar before the server (or the local list) is told
  const [pending, setPending] = useState<PendingRemoval>()
  const pendingRef = useRef<PendingRemoval | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const props = useRef(p)
  props.current = p
  const commit = useCallback((x: PendingRemoval | undefined) => {
    if (!x) return
    const q = props.current
    if (q.onRemove) q.onRemove(x.ids)
    else q.onClear()
  }, [])
  const settle = useCallback(() => {
    clearTimeout(timer.current)
    commit(pendingRef.current)
    pendingRef.current = undefined
  }, [commit])
  const arm = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => (settle(), setPending(undefined)), UNDO_MS)
  }, [settle])
  const remove = useCallback(
    (kind: RemovalKind, ids: string[], text: string, focus?: string) => {
      if (!ids.length) return
      settle() // an earlier removal is made for real now
      const next = { kind, ids, text, n: (pendingRef.current?.n ?? 0) + 1 + Math.random() }
      pendingRef.current = next
      setPending(next)
      arm()
      requestAnimationFrame(() => {
        const el = focus ? root.current?.querySelector<HTMLElement>(`[data-swipe-id="${CSS.escape(focus)}"] .swipe-focus`) : undefined
        ;(el ?? root.current?.querySelector<HTMLElement>('.undo-bar .undo-btn'))?.focus()
      })
    },
    [settle, arm],
  )
  const undo = useCallback(() => {
    const x = pendingRef.current
    if (!x) return
    clearTimeout(timer.current)
    pendingRef.current = undefined
    setPending(undefined)
    requestAnimationFrame(() => {
      const el = root.current?.querySelector<HTMLElement>(`[data-swipe-id="${CSS.escape(x.ids[0])}"]`)
      if (!el) return
      el.classList.add('flash')
      setTimeout(() => el.classList.remove('flash'), 900)
      el.querySelector<HTMLElement>('.swipe-focus')?.focus()
    })
  }, [])
  // closing the bell keeps what was removed
  useEffect(() => () => settle(), [settle])
  useEffect(() => {
    if (!pending) return
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || e.shiftKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      e.preventDefault()
      e.stopPropagation()
      undo()
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [pending, undo])
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (root.current && !root.current.contains(t) && !t.closest('.bell-btn')) p.onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      p.onClose()
    }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key, true)
    return () => (document.removeEventListener('mousedown', down), document.removeEventListener('keydown', key, true))
  }, [p.onClose])
  useEffect(() => root.current?.querySelector<HTMLElement>('.inbox-tab.on')?.focus(), [])
  const history = withoutPending(p.items.filter((i) => !(i.requestId && !i.resolved)), pending, 'activity')
  const unread = history.filter((i) => !i.read).length
  return (
    <div className="inbox" role="dialog" aria-label={t('Notifications')} ref={root}>
      <div className="inbox-head">
        <div className="inbox-tabs" role="tablist">
          {(
            [
              ['activity', t('Activity'), (p.now ? openNow(p.now, p.items).length : p.waiting.length) + unread],
              ['settings', t('Settings'), 0],
            ] as const
          ).map(([id, label, n]) => (
            <button key={id} role="tab" data-tab={id} aria-selected={p.tab === id} className={`inbox-tab ${p.tab === id ? 'on' : ''}`} onClick={() => p.onTab(id)}>
              {label}
              {n > 0 && <span className="count">{n}</span>}
            </button>
          ))}
        </div>
        <span className="grow" />
        {p.tab === 'activity' && unread > 0 && (
          <button className="queue-btn" onClick={p.onReadAll}>
            {t('Mark all read')}
          </button>
        )}
        {p.tab === 'activity' && history.length > 0 && (
          <button
            className="queue-btn"
            onClick={() => remove('activity', history.map((i) => i.id), history.length === 1 ? t('Cleared 1 notification') : t('Cleared {n} notifications', { n: history.length }))}
            title={t('Clear the history (requests still waiting stay)')}
          >
            {t('Clear')}
          </button>
        )}
        <button className="icon-btn sm" onClick={p.onClose} aria-label={t('Close')}>
          <X size={14} />
        </button>
      </div>
      {p.tab === 'activity' ? <Activity {...p} history={history} remove={remove} /> : <Settings {...p} />}
      {pending && (
        <div className="undo-bar" role="status" onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={() => (arm(), setPending((x) => x && { ...x, n: x.n + 1 }))}>
          <span className="undo-text ellipsis">{pending.text}</span>
          <button className="undo-btn" onClick={undo} title={t('Undo ({key})', { key: `${modKey()}+Z` })}>
            <Undo2 size={12} /> {t('Undo')}
          </button>
          <span key={pending.n} className="undo-line" aria-hidden />
        </div>
      )}
    </div>
  )
}

type Remove = (kind: RemovalKind, ids: string[], text: string, focus?: string) => void


function Activity(p: Parameters<typeof Inbox>[0] & { history: InboxItem[]; remove: Remove }) {
  const order = p.history.map((i) => i.id)
  const drop = (i: InboxItem, how: 'swipe' | 'key' | 'button') => p.remove('activity', [i.id], t('Removed “{title}”', { title: quote(i.title || kindTitle(i.kind)) }), how === 'swipe' ? undefined : focusAfter(order, i.id))
  const now = p.now && openNow(p.now, p.items)
  if (!(now ? now.length : p.waiting.length) && !p.history.length)
    return (
      <div className="inbox-empty">
        <Bell size={22} />
        <div className="inbox-empty-title">{t("You're all caught up")}</div>
        <div className="inbox-empty-sub">{t('Approvals, questions and finished runs from every session land here, so you can work elsewhere while agents run.')}</div>
      </div>
    )
  return (
    <div className="inbox-body">
      {now && now.length > 0 && <WaitingNow {...p} list={now} />}
      {!now && p.waiting.length > 0 && (
        <section>
          <div className="inbox-sec">{t('Waiting on you · {n}', { n: p.waiting.length })}</div>
          <ol className="inbox-list">
            {p.waiting.map((w) => (
              <li key={w.sessionId}>
                <button className={`inbox-item k-${w.kind} open ${w.sessionId === p.viewing ? 'here' : ''}`} onClick={() => p.onOpen(w.sessionId)}>
                  <span className="inbox-ico">{ICON[w.kind]}</span>
                  <span className="inbox-main">
                    <span className="inbox-line">
                      <span className="inbox-kind">{kindTitle(w.kind)}</span>
                      <span className="inbox-title ellipsis">{w.title}</span>
                    </span>
                    <span className="inbox-text ellipsis">
                      {w.agent && <span className="inbox-agent">{w.agent}</span>}
                      {w.text ?? (w.kind === 'approval' ? t('Waiting for your approval') : t('Waiting for your answer'))}
                    </span>
                    <span className="inbox-meta">
                      {p.project(w.cwd)}
                      {w.at && ` · ${relTime(w.at)}`}
                      {w.sessionId === p.viewing && ` · ${t('on screen')}`}
                    </span>
                  </span>
                  <span className="inbox-go">{w.sessionId === p.viewing ? t('Here') : w.kind === 'approval' ? t('Review') : t('Answer')}</span>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
      {p.history.length > 0 && (
        <section>
          <div className="inbox-sec">{t('Recent')}</div>
          <ol className="inbox-list">
            {p.history.map((i) => (
              <SwipeRow
                key={i.id}
                id={i.id}
                className="inbox-row"
                onRemove={(how) => drop(i, how)}
                extra={
                  <button className="icon-btn xs inbox-x" tabIndex={-1} onClick={() => drop(i, 'button')} aria-label={t('Remove this notification')} title={t('Remove this notification')}>
                    <X size={12} />
                  </button>
                }
              >
                <button className={`inbox-item swipe-focus k-${i.kind} ${i.read ? 'read' : 'unread'} ${i.resolved ? 'resolved' : ''}`} onClick={() => p.onOpen(i.sessionId)}>
                  <span className="inbox-ico">{ICON[i.kind]}</span>
                  <span className="inbox-main">
                    <span className="inbox-line">
                      <span className="inbox-kind">
                        {i.resolved ? (
                          i.kind === 'approval' ? t('Approval answered') : t('Question answered')
                        ) : (
                          i.head ?? kindTitle(i.kind)
                        )}
                      </span>
                      <span className="inbox-title ellipsis">{i.title}</span>
                    </span>
                    <span className="inbox-text ellipsis">{i.text ? maskReply(i.requestId ? askLine(i.text) : i.text) /* INV-7i: a reply's start can quote a key */ : ''}</span>
                    <span className="inbox-meta">
                      {p.project(i.cwd)} · {relTime(i.at)}
                      {i.durationMs !== undefined && i.durationMs >= 1000 && ` · ${t('took {time}', { time: durationLabel(i.durationMs) })}`}
                    </span>
                  </span>
                  {!i.read && <span className="inbox-unread" aria-label={t('Unread')} />}
                </button>
              </SwipeRow>
            ))}
          </ol>
          <div className="swipe-hint">{t('Drag a row left or press Delete to remove it · you can undo')}</div>
        </section>
      )}
    </div>
  )
}

/** INV-7g: 待处理 — GET /api/waiting, one row per approval / question */
function WaitingNow(p: Parameters<typeof Inbox>[0] & { list: WaitingResponse['items'] }) {
  return (
    <section data-testid="bell-waiting">
      <div className="inbox-sec">
        {t('Waiting on you · {n}', { n: p.list.length })}
      </div>
      <ol className="inbox-list">
        {p.list.map((w) => {
          const here = w.sessionId === p.viewing
          const line = waitingLine(w, p.items.find((i) => i.requestId === w.requestId)?.text)
          const agent = w.kind === 'approval' ? w.agent?.role : undefined
          return (
            <li key={w.requestId}>
              <button className={`inbox-item k-${w.kind} open ${here ? 'here' : ''}`} data-request={w.requestId} data-testid="bell-waiting-row" onClick={() => p.onOpen(w.sessionId)}>
                <span className="inbox-ico">{ICON[w.kind]}</span>
                <span className="inbox-main">
                  <span className="inbox-line">
                    <span className="inbox-kind">{kindTitle(w.kind)}</span>
                    <span className="inbox-title ellipsis">{w.title || t('New session')}</span>
                  </span>
                  <span className="inbox-text ellipsis">
                    {agent && <span className="inbox-agent">{agent}</span>}
                    {line}
                  </span>
                  {w.kind === 'approval' && w.review ? (
                    <span className="inbox-review" data-testid="bell-waiting-review">
                      {t('Auto-review still asks you: {why}', { why: w.review })}
                    </span>
                  ) : null}
                  <span className="inbox-meta">
                    {w.place}
                    {` · ${relTime(w.askedAt)}`}
                    {here && ` · ${t('on screen')}`}
                  </span>
                </span>
                <span className="inbox-go">{here ? t('Here') : w.kind === 'approval' ? t('Review') : t('Answer')}</span>
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}


function Toggle({ on, onChange, label, sub, icon, disabled }: { on: boolean; onChange(v: boolean): void; label: string; sub?: string; icon?: ReactNode; disabled?: boolean }) {
  return (
    <label className={`ntf-row ${disabled ? 'disabled' : ''}`}>
      {icon && <span className="ntf-ico">{icon}</span>}
      <span className="ntf-text">
        <span className="ntf-label">{label}</span>
        {sub && <span className="ntf-sub">{sub}</span>}
      </span>
      <button role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`switch ${on ? 'on' : ''}`} onClick={(e) => (e.preventDefault(), onChange(!on))}>
        <span className="knob" />
      </button>
    </label>
  )
}

function Settings({ settings: s, onSettings, onTest }: Parameters<typeof Inbox>[0]) {
  const CHIME = { done: t('done'), attention: t('needs you'), error: t('failed') }
  const set = (o: Partial<NotifySettings>) => onSettings({ ...s, ...o })
  return (
    <div className="inbox-body ntf">
      <div className="inbox-sec">{t('System notifications')}</div>
      <Toggle on={s.enabled} onChange={(v) => set({ enabled: v })} label={t('Show system notifications')} sub={t('Clicking one brings the app forward and opens that session')} icon={<Bell size={14} />} />
      <div className={`ntf-when ${s.enabled ? '' : 'disabled'}`} role="radiogroup" aria-label={t('When to notify')}>
        {(
          [
            ['background', t('When the app is in the background')],
            ['away', t('Also for other sessions while I’m here')],
          ] as const
        ).map(([v, label]) => (
          <button key={v} role="radio" aria-checked={s.when === v} disabled={!s.enabled} className={`ntf-opt ${s.when === v ? 'on' : ''}`} onClick={() => set({ when: v })}>
            {label}
          </button>
        ))}
      </div>
      <div className="inbox-sec">{t('Tell me when')}</div>
      <Toggle on={s.approval} onChange={(v) => set({ approval: v })} label={t('A tool needs approval')} icon={<span className="k-approval">{ICON.approval}</span>} />
      <Toggle on={s.question} onChange={(v) => set({ question: v })} label={t('The agent asks a question')} icon={<span className="k-question">{ICON.question}</span>} />
      <Toggle on={s.done} onChange={(v) => set({ done: v })} label={t('A run finishes')} sub={t('Not for runs you stopped yourself')} icon={<span className="k-done">{ICON.done}</span>} />
      <Toggle on={s.failed} onChange={(v) => set({ failed: v })} label={t('A run fails or hits the step limit')} icon={<span className="k-failed">{ICON.failed}</span>} />
      <div className="inbox-sec">{t('Sound')}</div>
      <Toggle on={s.sound} onChange={(v) => set({ sound: v })} label={t('Play a chime')} sub={t('Different chimes for “done”, “needs you” and “failed”')} icon={s.sound ? <Volume2 size={14} /> : <VolumeX size={14} />} />
      <div className={`ntf-volume ${s.sound ? '' : 'disabled'}`}>
        <input type="range" min={0} max={100} step={5} value={Math.round(s.volume * 100)} disabled={!s.sound} aria-label={t('Chime volume')} onChange={(e) => set({ volume: Number(e.target.value) / 100 })} />
        <span className="ntf-vol-n">{Math.round(s.volume * 100)}%</span>
        {(['done', 'attention', 'error'] as const).map((c) => (
          <button key={c} className="queue-btn" disabled={!s.sound} onClick={() => playChime(c, s.volume)} title={t('Preview the “{name}” chime', { name: CHIME[c] })}>
            <Play size={10} /> {CHIME[c]}
          </button>
        ))}
      </div>
      <div className="ntf-foot">
        <button className="btn sm" onClick={onTest}>
          {t('Send a test notification')}
        </button>
        <span className="ntf-sub">{t('Settings are saved on this device.')}</span>
      </div>
    </div>
  )
}
