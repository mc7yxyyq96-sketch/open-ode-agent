// BL-097b: Permissions side panel — every permission decision of this session (and its sub-agents), newest first.
import type { PermissionAuditAllResponse, PermissionAuditResponse } from '@ode/server'
import type { AgentClient, AuditPageQuery } from '@ode/client'
import { ArrowUpRight, Ban, Bot, CalendarDays, ChevronDown, ChevronUp, ChevronsDown, CircleCheck, CirclePause, History, Layers, ListChecks, MessageSquare, RotateCw, Search, ShieldAlert, ShieldCheck, X } from 'lucide-react'
import { Fragment, useEffect, useRef, useState } from 'react'
import { AUDIT_MAX, AUDIT_PAGE, AUDIT_RANGES, auditCounts, dayLabel, earlierButton, earlierInRange, earlierLeft, earlierNote, earlierOverlap, earlierUntil, loadAllLimit, mergeAudit, mergeChats, type AuditPages, auditKey, focusMatch, auditSeen, auditViewKey, freshSince, type AuditSeen, freshLabel, hiddenMatch, hlParts, auditTime, auditWhen, chatName, filterAudit, fmtWait, groupByChat, groupByDay, narrowAudit, narrowEmpty, outcomeChip, rangeCounts, ruleOf, safetyNote, shortSubject, summarize, visibleFilters, whoLabel, type AuditEntry, type AuditFilter, type AuditRange, type AuditScope } from '../lib/audit-panel'
import { Menu } from './Menu'
import { Collapse } from './Collapse'
import { PermRules } from './PermRules'
import { ChatAutoReview } from './ChatAutoReview'
import type { OutsideRulesEvent } from '../lib/perm-rules'
import { Spinner, toolIcon } from './Tool'
import { t as tr, tn } from '../i18n'
import { tj, useLocale } from '../i18n/react'
import { permReason } from '../lib/transcript-text'

export const KIND: Record<AuditEntry['kind'], string> = { read: 'read', edit: 'edit', exec: 'command' }

function OutcomeIcon({ e }: { e: AuditEntry }) {
  if (e.outcome === 'interrupted') return <CirclePause size={11} />
  if (e.outcome === 'denied') return <Ban size={11} />
  return <CircleCheck size={11} />
}

/** BL-229: the search text marked inside `text` (every match, case-insensitive). */
export function Hl({ text, q }: { text: string; q?: string }) {
  const parts = hlParts(text, q)
  if (parts.length === 1 && !parts[0].hit) return <>{text}</>
  return (
    <>
      {parts.map((p, i) => (p.hit ? <mark key={i} className="audit-hl">{p.text}</mark> : <Fragment key={i}>{p.text}</Fragment>))}
    </>
  )
}

function Row({ e, cwd, open, onToggle, when, q, fresh }: { e: AuditEntry; cwd?: string; open: boolean; onToggle(): void; when?: string; q?: string; fresh?: boolean }) {
  const chip = outcomeChip(e)
  const wait = e.asked ? fmtWait(e.waitedMs) : undefined
  const rule = ruleOf(e)
  const subject = shortSubject(e.subject, cwd)
  const note = safetyNote(e)
  // BL-229: a match late in a long command is brought into view; a match only in the hidden reason/note gets its own line
  const shownSubject = focusMatch(subject, q)
  const hidden = open ? undefined : hiddenMatch(e, q, { reasonText: permReason, subject })
  return (
    <div className={`audit-row ${e.outcome} ${e.asked ? 'asked' : ''} ${e.safety ? 'safety' : ''} ${open ? 'open' : ''} ${fresh ? 'fresh' : ''}`} data-safety={e.safety ? 'true' : undefined} data-fresh={fresh ? 'true' : undefined}>
      <button className="audit-head" onClick={onToggle} aria-expanded={open} title={new Date(e.at).toLocaleString()}>
        <span className="audit-icon">
          {toolIcon(e.tool, 13)}
          {e.safety && (
            <span className="audit-icon-badge" aria-hidden>
              <ShieldAlert size={9} />
            </span>
          )}
        </span>
        <span className="audit-main">
          <span className="audit-line">
            <span className="audit-tool">
              <Hl text={e.tool} q={q} />
            </span>
            <code className="audit-subject" title={e.subject}>
              {subject ? <Hl text={shownSubject} q={q} /> : '—'}
            </code>
            {fresh && <span className="audit-new">{tr('New')}</span>}
          </span>
          <span className="audit-meta">
            {e.safety && (
              <span className="audit-safety-tag" title={tr('Built-in safety check: asked every time, even in Auto. Rules can’t turn it off, so “always” isn’t offered.')}>
                <ShieldAlert size={10} /> {tr('Safety check')}
              </span>
            )}
            <span className={`audit-who ${e.by}`}>{whoLabel(e)}</span>
            {rule && (
              <code className="audit-rule">
                <Hl text={rule} q={q} />
              </code>
            )}
            {wait && <span title={tr('Time the call waited for your answer')}>{tr('waited {wait}', { wait })}</span>}
            {e.agent && (
              <span className="audit-agent">
                <Bot size={10} /> <Hl text={e.agent} q={q} />
              </span>
            )}
          </span>
          {hidden && (
            <span className="audit-match" data-testid="audit-match" data-field={hidden.field}>
              <Search size={10} />
              <span className="audit-match-label">{hidden.field === 'reason' ? tr('Matched in reason') : tr('Matched in your note')}</span>
              <span className="audit-match-text">
                <Hl text={hidden.text} q={q} />
              </span>
            </span>
          )}
        </span>
        <span className="audit-side">
          <span className={`audit-chip ${chip.tone}`}>
            <OutcomeIcon e={e} />
            {chip.label}
          </span>
          <span className="audit-time">{when ?? auditTime(e.at)}</span>
        </span>
      </button>
      <Collapse open={open}>
        <div className="audit-body">
          <div className="audit-reason">
            <Hl text={permReason(e.reason)} q={q} />
          </div>
          {note && (
            <div className="audit-safety-note" data-testid="audit-safety-note">
              <ShieldAlert size={12} />
              <span>{note}</span>
            </div>
          )}
          {e.message && (
            <div className="audit-msg">
              “<Hl text={e.message} q={q} />”
            </div>
          )}
          <div className="audit-facts">
            {e.rule && (
              <span>{tj('added {rule} for this session', { rule: <code>{e.rule}</code> })}</span>
            )}
            <span>{KIND[e.kind] ? tr(KIND[e.kind]) : e.kind}</span>
            <span>{tr('mode {mode}', { mode: e.mode })}</span>
            <span className="mono">{e.toolCallId.slice(0, 12)}</span>
          </div>
        </div>
      </Collapse>
    </div>
  )
}

/**
 * BL-234: the oldest end of the list — how many older decisions aren't loaded, "Load 500 earlier" / "Load all", and
 * once everything is loaded, where the record begins.
 */
function EarlierFooter({ left, page, oldest, now, locale, searching, state, onLoad }: { left: number; page: number; oldest?: string; now: number; locale?: string; searching: boolean; state: { loading?: boolean; error?: string }; onLoad(all?: boolean): void }) {
  const date = oldest ? dayLabel(oldest, now, locale) : ''
  if (!left)
    return (
      <div className="audit-earlier end" data-testid="audit-earlier-end">
        <History size={12} />
        <span>{tr('That’s the whole record — the oldest decision kept is from {date}.', { date })}</span>
      </div>
    )
  return (
    <div className="audit-earlier" data-testid="audit-earlier" data-left={left} aria-busy={state.loading || undefined}>
      <div className="audit-earlier-note">
        <History size={12} />
        <span>
          <b>{earlierNote(left)}</b>
          {date ? <span className="audit-earlier-date"> · {tr('Oldest shown: {date}', { date })}</span> : null}
        </span>
      </div>
      {searching && <div className="audit-earlier-hint">{tr('Search covers the loaded decisions only.')}</div>}
      {state.error && (
        <div className="audit-earlier-error" role="alert">
          {tr('Couldn’t load earlier decisions: {error}', { error: state.error })}
        </div>
      )}
      <div className="audit-earlier-actions">
        <button className="btn sm audit-earlier-btn" onClick={() => onLoad()} disabled={state.loading}>
          {state.loading ? <Spinner /> : <ChevronsDown size={12} />}
          {state.loading ? tr('Loading earlier decisions…') : state.error ? tr('Try again') : earlierButton(left, page)}
        </button>
        {left > page && !state.loading && (
          <button className="btn sm ghost audit-earlier-all" data-testid="audit-earlier-all" onClick={() => onLoad(true)} title={tn(Math.min(left, 5000), 'Load {n} earlier decision', 'Load {n} earlier decisions')}>
            {tr('Load all')}
          </button>
        )}
      </div>
    </div>
  )
}

/** BL-227: rows shown per chat in "All chats" before "Show n more" (so one busy chat doesn't push the others away). */
export const CHAT_PREVIEW = 4
const toggleSet = (s: Set<string>, id: string) => {
  const n = new Set(s)
  if (n.has(id)) n.delete(id)
  else n.add(id)
  return n
}

/** BL-227: where the "All chats" view gets its data (the server's GET /api/permissions). */
export type AuditAllLoader = (q?: AuditPageQuery) => Promise<PermissionAuditAllResponse>
/** BL-234: where "This chat" gets its older pages (GET /api/sessions/:id/permissions?until=). */
export type AuditChatLoader = (q: AuditPageQuery) => Promise<PermissionAuditResponse>

/** BL-229: how often "All chats" re-reads every chat's decisions while the panel is open (and the window is visible). */
export const AUDIT_POLL_MS = 5000
/** BL-229: how long a decision that arrived while the panel was open stays marked "New". */
export const AUDIT_FRESH_MS = 8000

export function AuditPanel({ data, error, loading, cwd, onRefresh, sid, loadAll, loadChat, onOpenChat, now: nowProp, pollMs = AUDIT_POLL_MS, freshMs = AUDIT_FRESH_MS, page = AUDIT_PAGE }: { data?: PermissionAuditResponse; error?: string; loading?: boolean; cwd?: string; onRefresh(): void; sid?: string; loadAll?: AuditAllLoader; loadChat?: AuditChatLoader; onOpenChat?(id: string): void; now?: number; pollMs?: number; freshMs?: number; page?: number }) {
  const [filter, setFilter] = useState<AuditFilter>('all')
  const [open, setOpen] = useState<string | null>(null)
  const [scope, setScope] = useState<AuditScope>('chat')
  const [range, setRange] = useState<AuditRange>('any')
  const [text, setText] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [all, setAll] = useState<{ data?: PermissionAuditAllResponse; error?: string; loading?: boolean }>({})
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // BL-234: older pages loaded with "Load earlier", per view (kept across the live polls; dropped when the chat changes)
  const [pages, setPages] = useState<{ chat?: AuditPages; all?: AuditPages }>({})
  const [older, setOlder] = useState<{ loading?: boolean; error?: string }>({})
  useEffect(() => setOlder({}), [scope, sid])
  const pagesSid = useRef(sid)
  if (pagesSid.current !== sid) {
    pagesSid.current = sid
    if (pages.chat) setPages((p) => ({ ...p, chat: undefined }))
  }
  const fetchAll = (silent?: boolean) => {
    if (!loadAll) return
    if (!silent) setAll((a) => ({ ...a, loading: true, error: undefined }))
    loadAll().then(
      (d) => setAll({ data: d }),
      // a failed background poll keeps what is on screen
      (e) => setAll((a) => (silent && a.data ? a : { data: a.data, error: a.data ? undefined : (e?.message ?? String(e)) })),
    )
  }
  useEffect(() => {
    if (scope === 'all') fetchAll()
    // refetch when this chat's own list changes (a turn ended) so both views agree
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, data?.entries.length])
  // BL-229: "All chats" follows the other chats live (helpers, scheduled runs, other windows, the CLI)
  useEffect(() => {
    if (scope !== 'all' || !loadAll || !(pollMs > 0)) return
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      fetchAll(true)
    }, pollMs)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, !!loadAll, pollMs])
  // BL-229: decisions that arrive while the panel is open are marked "New" for a few seconds
  const [fresh, setFresh] = useState<Set<string>>(() => new Set())
  // BL-237: remembered per view (This chat per chat id, All chats), so switching chats or a reload that brings older
  // history doesn't mark everything New; coming back to a chat marks only what arrived since you looked at it
  const seen = useRef(new Map<string, AuditSeen>())
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])
  const loaded = scope === 'all' && loadAll ? all.data?.entries : data?.entries
  const viewKey = auditViewKey(scope === 'all' && loadAll ? 'all' : 'chat', sid)
  const shownView = useRef(viewKey)
  useEffect(() => {
    if (!loaded) return
    // the chat list comes from the parent and can lag a chat switch by one render — only trust it for this chat
    if (viewKey !== 'all' && data?.sessionId && sid && data.sessionId !== sid) return
    const prev = seen.current.get(viewKey)
    const add = freshSince(loaded, prev)
    seen.current.delete(viewKey)
    seen.current.set(viewKey, auditSeen(loaded))
    while (seen.current.size > 50) seen.current.delete(seen.current.keys().next().value!)
    const switched = shownView.current !== viewKey
    shownView.current = viewKey
    if (switched) setFresh(new Set())
    if (!add.length) return
    setFresh((f) => new Set([...(switched ? [] : f), ...add]))
    // not cleared when the list changes again (every poll makes a new list); only on unmount
    timers.current.push(setTimeout(() => setFresh((f) => new Set([...f].filter((k) => !add.includes(k)))), freshMs))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, viewKey])
  useEffect(() => () => timers.current.forEach(clearTimeout), [])
  const { locale } = useLocale()
  if (error) return <div className="panel-empty">{error}</div>
  if (!data)
    return (
      <div className="panel-empty">
        <Spinner /> {tr('Loading decisions…')}
      </div>
    )
  const now = nowProp ?? Date.now()
  const isAll = scope === 'all' && !!loadAll
  const viewPages = isAll ? pages.all : pages.chat
  const latest = isAll ? (all.data?.entries ?? []) : data.entries
  const base = mergeAudit(viewPages?.entries, latest)
  const chats = mergeChats(all.data?.chats, pages.all?.chats)
  // BL-234: decisions older than the oldest loaded one, and whether they can matter for the time range picked
  const canLoad = isAll ? !!all.data : !!loadChat
  const left = canLoad ? earlierLeft(isAll ? all.data?.earlier : data.earlier, viewPages) : 0
  const showEarlier = left > 0 && earlierInRange(range, base, nowProp ?? Date.now())
  const loadEarlier = (all_?: boolean) => {
    const until = earlierUntil(base)
    if (until === undefined || older.loading) return
    // the page re-sends the decisions at the oldest shown millisecond (until is exclusive) — ask for that many extra
    const q: AuditPageQuery = { until, limit: Math.min(AUDIT_MAX, (all_ ? loadAllLimit(left) : page) + earlierOverlap(base)) }
    const key = isAll ? 'all' : 'chat'
    setOlder({ loading: true })
    const p: Promise<{ entries: AuditEntry[]; earlier?: number; chats?: PermissionAuditAllResponse['chats'] }> = isAll ? loadAll!(q) : loadChat!(q)
    p.then(
      (r) => {
        setOlder({})
        setPages((x) => {
          const prev = x[key]
          return { ...x, [key]: { entries: mergeAudit(r.entries, prev?.entries ?? []), earlier: r.earlier ?? 0, ...(key === 'all' ? { chats: mergeChats(r.chats, prev?.chats) } : {}) } }
        })
      },
      (e) => setOlder({ error: e?.message ?? String(e) }),
    )
  }
  const titles = new Map(chats.map((c) => [c.id, chatName(c)]))
  const narrowed = narrowAudit(base, { range, text, now, titles, reasonText: permReason })
  const counts = auditCounts(narrowed)
  const shown = filterAudit(narrowed, filter)
  const s = summarize(narrowed)
  const narrowing = range !== 'any' || !!text.trim()
  const rCounts = rangeCounts(base, now)
  const rangeLabel = tr(AUDIT_RANGES.find((r) => r.id === range)!.label)
  const busy = isAll ? all.loading : loading
  const refresh = () => (isAll ? fetchAll() : onRefresh())
  const q = text.trim() || undefined
  const freshShown = fresh.size ? shown.filter((e) => fresh.has(auditKey(e))).length : 0
  const toOldest = () => list.current?.querySelector('[data-testid="audit-earlier"]')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  const toFresh = () => list.current?.querySelector('.audit-row.fresh')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  const row = (e: AuditEntry, i: number, when?: boolean) => {
    const key = `${e.sessionId}-${e.toolCallId}-${e.at}-${i}`
    return <Row key={key} e={e} cwd={cwd} q={q} fresh={fresh.has(auditKey(e))} when={when ? auditWhen(e.at, now, locale) : undefined} open={open === key} onToggle={() => setOpen(open === key ? null : key)} />
  }
  return (
    <div className="audit-panel" data-scope={scope}>
      <div className="panel-sub">
        <span className="audit-sum" data-testid="audit-sum">
          <span className="audit-sum-part">{narrowing ? tn(base.length, '{n} of {total} decision', '{n} of {total} decisions', { n: s.total, total: base.length }) : tn(s.total, '{n} decision', '{n} decisions')}</span>
          {s.denied ? <span className="hp-bad audit-sum-part"> · {tr('{n} denied', { n: s.denied })}</span> : null}
          {s.asked ? <span className="audit-sum-part"> · {tr('{n} asked you', { n: s.asked })}</span> : null}
          {s.safety ? <span className="audit-safety-count audit-sum-part"> · {tn(s.safety, '{n} safety check', '{n} safety checks')}</span> : null}
          {isAll && all.data ? <span className="audit-sum-part"> · {tn(groupByChat(narrowed, chats).length, '{n} chat', '{n} chats')}</span> : null}
          {showEarlier ? (
            <button className="audit-sum-part audit-sum-earlier" data-testid="audit-sum-earlier" onClick={toOldest} title={tr('Scroll to the oldest decisions and load earlier ones')}>
              {' · '}
              {tr('+{n} earlier', { n: left })}
            </button>
          ) : null}
        </span>
        <span className="grow" />
        {freshShown > 0 && (
          <button className="audit-fresh-pill" data-testid="audit-fresh" onClick={toFresh} title={tr('Show the new decisions')}>
            {freshLabel(freshShown)}
          </button>
        )}
        {isAll && all.data && pollMs > 0 && (
          <span className="audit-live" data-testid="audit-live" title={tr('Updates by itself every few seconds while this panel is open')}>
            <span className="audit-live-dot" aria-hidden />
            {tr('Live')}
          </span>
        )}
        <span className="sr-only" aria-live="polite">
          {freshShown > 0 ? freshLabel(freshShown) : ''}
        </span>
        <button className="icon-btn sm" onClick={refresh} title={tr('Reload decisions')} aria-label={tr('Reload permission decisions')} disabled={busy}>
          {busy ? <Spinner /> : <RotateCw size={13} />}
        </button>
      </div>
      {loadAll && (
        <div className="audit-scope" role="radiogroup" aria-label={tr('Which chats')}>
          <button role="radio" aria-checked={scope === 'chat'} className={`audit-scope-btn ${scope === 'chat' ? 'on' : ''}`} data-testid="audit-scope-chat" onClick={() => setScope('chat')}>
            <MessageSquare size={12} /> {tr('This chat')}
          </button>
          <button role="radio" aria-checked={scope === 'all'} className={`audit-scope-btn ${scope === 'all' ? 'on' : ''}`} data-testid="audit-scope-all" onClick={() => setScope('all')} title={tr('Every chat on this computer, newest first')}>
            <Layers size={12} /> {tr('All chats')}
          </button>
        </div>
      )}
      {(base.length > 0 || narrowing) && (
        <div className="audit-tools">
          <label className={`audit-search ${text ? 'has' : ''}`}>
            <Search size={12} />
            <input
              ref={search}
              data-testid="audit-search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && text) (e.preventDefault(), e.stopPropagation(), setText(''))
              }}
              placeholder={tr('Search decisions…')}
              title={isAll ? tr('Search commands, files, rules, reasons and chat names') : tr('Search commands, files, rules and reasons')}
              aria-label={tr('Search decisions')}
              spellCheck={false}
            />
            {text && (
              <button className="audit-search-clear" onClick={() => (setText(''), search.current?.focus())} aria-label={tr('Clear search')} title={tr('Clear search')}>
                <X size={11} />
              </button>
            )}
          </label>
          <Menu
            label={tr('Time range')}
            width={190}
            align="end"
            items={AUDIT_RANGES.map((r) => ({ id: r.id, label: tr(r.label), hint: String(rCounts[r.id]), checked: range === r.id }))}
            onSelect={(id) => setRange(id as AuditRange)}
            trigger={(p) => (
              <button ref={p.ref} aria-haspopup={p['aria-haspopup']} aria-expanded={p['aria-expanded']} aria-controls={p['aria-controls']} onClick={p.toggle} className={`audit-range ${range !== 'any' ? 'on' : ''}`} data-testid="audit-range" data-range={range} title={tr('Time range')}>
                <CalendarDays size={12} />
                <span className="audit-range-label">{rangeLabel}</span>
                <ChevronDown size={11} />
              </button>
            )}
          />
        </div>
      )}
      {narrowed.length > 0 && (
        <div className="audit-filters" role="radiogroup" aria-label={tr('Filter decisions')}>
          {visibleFilters(counts).map((f) => (
            <button key={f.id} role="radio" aria-checked={filter === f.id} data-filter={f.id} className={`audit-filter ${filter === f.id ? 'on' : ''}`} onClick={() => setFilter(f.id)} title={tr(f.title)} disabled={f.id !== 'all' && !counts[f.id]}>
              {f.id === 'safety' && <ShieldAlert size={11} />}
              {tr(f.label)}
              <span className="count">{counts[f.id]}</span>
            </button>
          ))}
        </div>
      )}
      {isAll && all.error && <div className="panel-empty">{all.error}</div>}
      {isAll && !all.data && !all.error && (
        <div className="panel-empty">
          <Spinner /> {tr('Loading decisions…')}
        </div>
      )}
      {!base.length && (!isAll || all.data) && (
        <div className="panel-empty audit-empty">
          <ShieldCheck size={20} />
          <span>{isAll ? tr('No permission decisions in any chat yet.') : tr("No permission decisions yet. Edits, commands and denials show up here with who decided — you, a rule, the mode or a hook. Read-only tools allowed by default aren't listed.")}</span>
        </div>
      )}
      {base.length > 0 && !narrowed.length && (
        <div className="panel-empty audit-narrow-empty" data-testid="audit-narrow-empty">
          <span>{narrowEmpty(range, text)}</span>
          <span className="audit-narrow-actions">
            {text.trim() && (
              <button className="btn sm ghost" onClick={() => setText('')}>
                {tr('Clear search')}
              </button>
            )}
            {range !== 'any' && (
              <button className="btn sm ghost" onClick={() => setRange('any')}>
                {tr('Show all time')}
              </button>
            )}
            {showEarlier && text.trim() && (
              <button className="btn sm audit-earlier-search" data-testid="audit-earlier-search" onClick={() => loadEarlier(true)} disabled={older.loading}>
                {older.loading ? <Spinner /> : <ChevronsDown size={12} />}
                {tn(left, 'Search {n} earlier decision too', 'Search {n} earlier decisions too')}
              </button>
            )}
          </span>
          {showEarlier && text.trim() && older.error && <span className="audit-earlier-error">{tr('Couldn’t load earlier decisions: {error}', { error: older.error })}</span>}
        </div>
      )}
      {narrowed.length > 0 && !shown.length && <div className="panel-empty">{tr('Nothing matches this filter.')}</div>}
      {isAll ? (
        <div className="audit-list" ref={list}>
          {groupByChat(shown, chats).map((g) => {
            const here = g.id === sid
            return (
              <section key={g.id} className={`audit-chat-group ${here ? 'here' : ''} ${g.missing ? 'missing' : ''}`} data-chat={g.id}>
                <header className="audit-chat-head">
                  <MessageSquare size={12} />
                  <span className="audit-chat-title" title={g.cwd ? `${chatName(g)}\n${g.cwd}` : chatName(g)}>
                    <Hl text={chatName(g)} q={q} />
                  </span>
                  {here && <span className="audit-chat-here">{tr('current chat')}</span>}
                  <span className="grow" />
                  {g.denied ? <span className="audit-chat-denied">{tr('{n} denied', { n: g.denied })}</span> : null}
                  <span className="audit-chat-count">{g.entries.length}</span>
                  {!here && !g.missing && onOpenChat && (
                    <button className="icon-btn xs audit-chat-open" onClick={() => onOpenChat(g.id)} title={tr('Open chat')} aria-label={tr('Open chat “{title}”', { title: chatName(g) })}>
                      <ArrowUpRight size={12} />
                    </button>
                  )}
                </header>
                {(expanded.has(g.id) || g.entries.length <= CHAT_PREVIEW ? g.entries : g.entries.slice(0, CHAT_PREVIEW)).map((e, i) => row(e, i, true))}
                {g.entries.length > CHAT_PREVIEW && (
                  <button className="audit-chat-more" data-testid="audit-chat-more" aria-expanded={expanded.has(g.id)} onClick={() => setExpanded((x) => toggleSet(x, g.id))}>
                    {expanded.has(g.id) ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    {expanded.has(g.id) ? tr('Show fewer') : tn(g.entries.length - CHAT_PREVIEW, 'Show {n} more', 'Show {n} more')}
                  </button>
                )}
              </section>
            )
          })}
          {base.length > 0 && narrowed.length > 0 && (showEarlier || (viewPages && !left)) && <EarlierFooter left={showEarlier ? left : 0} page={page} oldest={base[0]?.at} now={now} locale={locale} searching={!!q} state={older} onLoad={loadEarlier} />}
        </div>
      ) : (
        <div className="audit-list" ref={list}>
          {groupByDay(shown, now, locale).map((d) => (
            <section key={d.key} className="audit-day" data-day={d.key}>
              <div className="audit-day-head">
                <span>{d.label}</span>
                <span className="audit-day-count">{d.entries.length}</span>
              </div>
              {d.entries.map((e, i) => row(e, i))}
            </section>
          ))}
          {base.length > 0 && narrowed.length > 0 && (showEarlier || (viewPages && !left)) && <EarlierFooter left={showEarlier ? left : 0} page={page} oldest={base[0]?.at} now={now} locale={locale} searching={!!q} state={older} onLoad={loadEarlier} />}
        </div>
      )}
    </div>
  )
}

export type PermView = 'decisions' | 'rules'
const VIEW_KEY = 'agent.permView'
const savedView = (): PermView => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'rules' ? 'rules' : 'decisions'
  } catch {
    return 'decisions'
  }
}

/** BL-214: the Permissions side panel — what was decided in this chat, and the rules in force (with a test box). */
export function PermissionsPanel(p: { client?: AgentClient; sid: string; data?: PermissionAuditResponse; error?: string; loading?: boolean; cwd?: string; busy?: boolean; rulesEvent?: { seq: number; e: OutsideRulesEvent }; viewRequest?: { view: PermView; n: number }; onRefresh(): void; onOpenChat?(id: string): void }) {
  const [view, setViewState] = useState<PermView>(() => p.viewRequest?.view ?? savedView())
  useEffect(() => {
    if (p.viewRequest) setView(p.viewRequest.view)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.viewRequest?.n])
  const setView = (v: PermView) => {
    setViewState(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {}
  }
  const n = p.data?.summary.total
  return (
    <div className="perm-panel">
      {p.client ? <ChatAutoReview client={p.client} /> : null}
      <div className="perm-views" role="tablist" aria-label={tr('Permissions view')}>
        <button role="tab" aria-selected={view === 'decisions'} className={`perm-view ${view === 'decisions' ? 'on' : ''}`} data-testid="perm-view-decisions" onClick={() => setView('decisions')}>
          <History size={13} /> {tr('Decisions')}
          {n ? <span className="count">{n}</span> : null}
        </button>
        <button role="tab" aria-selected={view === 'rules'} className={`perm-view ${view === 'rules' ? 'on' : ''}`} data-testid="perm-view-rules" onClick={() => setView('rules')}>
          <ListChecks size={13} /> {tr('Rules & test')}
        </button>
      </div>
      {view === 'decisions' ? <AuditPanel data={p.data} error={p.error} loading={p.loading} cwd={p.cwd} onRefresh={p.onRefresh} sid={p.sid} loadAll={p.client ? (q) => p.client!.permissionAuditAll(q) : undefined} loadChat={p.client ? (q) => p.client!.permissionAudit(p.sid, q) : undefined} onOpenChat={p.onOpenChat} /> : <PermRules client={p.client} sid={p.sid} refreshKey={p.busy} outside={p.rulesEvent} />}
    </div>
  )
}
