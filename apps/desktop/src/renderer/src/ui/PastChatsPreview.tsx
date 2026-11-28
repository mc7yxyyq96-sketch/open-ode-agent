// BL-183: Settings → Memory "Look back at earlier chats" — how many earlier chats the agent can search from this
// folder, which stay private, and a search box that shows exactly what the PastChats tool would find.
import type { AgentClient } from '@ode/client'
import type { PastChatRecapEntry, PastChatsRecentResponse, PastChatsResponse } from '@ode/server'
import { Clock, EyeOff, FilePen, FolderGit2, Globe, Lock, MessagesSquare, Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { t, tn } from '../i18n'
import { serverError } from '../lib/core-text'
import { dayLabel } from '../lib/usage'
import { PastChatDone, PastChatMeta, PastChatOpenButton, Spinner } from './Tool'
import { baseName } from '../lib/paths'

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const folder = baseName

/** "{n} earlier chats can be searched ({here} in this folder)" (+ how many stay private) */
export function pastChatsCountsText(c: (Omit<PastChatsResponse['counts'], 'memoryOff' | 'keptOut'> & { memoryOff?: number; keptOut?: number }) | undefined): { line: string; private?: string } | undefined {
  if (!c) return
  const line = c.searchable ? tn(c.searchable, '{n} earlier chat can be searched ({here} in this folder).', '{n} earlier chats can be searched ({here} in this folder).', { here: c.here }) : t('No earlier chats to search yet.')
  // BL-184: memory-off chats and chats the user kept out are told apart (older servers only sent `private`)
  const off = c.memoryOff ?? c.private
  const kept = c.keptOut ?? 0
  const parts = [...(off ? [tn(off, '{n} chat had memory off and stays private.', '{n} chats had memory off and stay private.')] : []), ...(kept ? [tn(kept, '{n} chat you kept out of past chats stays private.', '{n} chats you kept out of past chats stay private.')] : [])]
  return { line, ...(parts.length ? { private: parts.join(' ') } : {}) }
}

/** BL-185: "shop · kept out yesterday" for a row of the kept-out list */
export function keptOutMeta(k: { cwd: string; keptOutAt: string }, cwd: string | undefined, today = localDay(new Date())): string {
  const where = cwd && k.cwd === cwd ? t('this folder') : folder(k.cwd)
  const d = localDay(new Date(k.keptOutAt))
  return [where, d === today ? t('kept out today') : t('kept out {day}', { day: dayLabel(d, today) })].join(' · ')
}

/** BL-187: a server recap → the files/commands chips the transcript rows use */
export const recapDone = (r: PastChatRecapEntry | undefined) => (r ? { changed: r.changed, more: Math.max(0, r.changedCount - r.changed.length), commands: r.commands } : undefined)

/** BL-187: the note over a Recent / Changed this file list */
export function pastChatsListHead(r: Pick<PastChatsRecentResponse, 'chats' | 'scope' | 'widened' | 'scanned' | 'file'>, kind: 'recent' | 'file'): string {
  const n = r.chats.length
  if (kind === 'file') {
    const file = r.file ?? ''
    if (!n) return t('No earlier chat changed {file} (looked at the latest {scanned} chats). Edits and shell commands that clearly change files count, not other scripts.', { file, scanned: r.scanned })
    if (r.widened) return tn(n, 'None in this folder; {n} chat in another folder changed {file}:', 'None in this folder; {n} chats in other folders changed {file}:', { file })
    return tn(n, 'The agent would find {n} chat that changed {file}:', 'The agent would find {n} chats that changed {file}:', { file })
  }
  if (!n) return t('No earlier chats to look back at yet.')
  if (r.widened) return t('No earlier chats in this folder, so the agent would list these from every folder:')
  return r.scope === 'here' ? t('What the agent sees when you say “continue where we left off” here:') : t('The latest chats in every folder:')
}

/** BL-187: one earlier chat as a recap card — what was asked, what changed, how it ended */
export function PastChatRecapCard({ c, today, onOpen }: { c: PastChatsRecentResponse['chats'][number]; today: string; onOpen?: (id: string) => void }) {
  const done = recapDone(c.recap)
  return (
    <li className="mem-past-hit mem-recap" data-id={c.id}>
      <PastHitHead id={c.id} title={c.title} onOpen={onOpen} />
      <PastChatMeta className="faint xsmall mem-past-hit-meta" parts={[dayLabel(localDay(new Date(c.when)), today), c.here ? t('this folder') : folder(c.cwd), tn(c.recap.messages, '{n} message', '{n} messages')]} {...(c.edits ? { edits: c.edits } : {})} {...(c.commandEdits ? { commandEdits: c.commandEdits } : {})} />
      {c.recap.asked && (
        <div className="mem-recap-line xsmall">
          <span className="mem-recap-k">{t('Asked')}</span>
          <span className="mem-recap-v">{c.recap.asked}</span>
        </div>
      )}
      {done && <PastChatDone d={done} />}
      {c.recap.outcome && (
        <div className="mem-recap-line xsmall">
          <span className="mem-recap-k">{t('Ended')}</span>
          <span className="mem-recap-v">{c.recap.outcome}</span>
        </div>
      )}
    </li>
  )
}

/** BL-189: a card's title, with "Open" on the right when the page can open chats */
function PastHitHead({ id, title, onOpen }: { id: string; title?: string; onOpen?: ((id: string) => void) | undefined }) {
  return (
    <div className="mem-past-hit-head">
      <div className="mem-past-hit-title">{title || t('(untitled chat)')}</div>
      {onOpen && <PastChatOpenButton id={id} className="mem-open" onOpen={(x) => onOpen(x)} {...(title ? { title } : {})} />}
    </div>
  )
}

type PreviewTab = 'search' | 'recent' | 'file'

export function PastChatsPreview({
  client,
  cwd,
  debounceMs = 250,
  refreshKey = 0,
  currentId,
  onLetIn,
  onOpen,
}: {
  client: AgentClient
  cwd?: string
  debounceMs?: number
  /** BL-185: bump to reload counts and the kept-out list (a chat was kept out or let back in elsewhere) */
  refreshKey?: number
  /** the open chat, marked in the kept-out list (BL-187: and left out of Recent / Changed this file, as the agent leaves it out) */
  currentId?: string
  /** BL-185: "Let back in" on a kept-out chat; unset = the preview asks the server itself */
  onLetIn?: (id: string) => Promise<unknown>
  /** BL-189: "Open" on each found chat (the app closes the page and opens it); unset = no button */
  onOpen?: ((id: string) => void) | undefined
}) {
  const [bump, setBump] = useState(0)
  const [letting, setLetting] = useState<string>()
  const [q, setQ] = useState('')
  const [scope, setScope] = useState<'here' | 'all'>('here')
  // BL-187: Search · Recent · Changed this file
  const [tab, setTab] = useState<PreviewTab>('search')
  const [file, setFile] = useState('')
  const [list, setList] = useState<PastChatsRecentResponse & { kind: 'recent' | 'file' }>()
  const [listLoading, setListLoading] = useState(false)
  const listSeq = useRef(0)
  const lastFile = useRef(file)
  const [res, setRes] = useState<PastChatsResponse>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const seq = useRef(0)
  const lastQ = useRef(q)
  useEffect(() => {
    const n = ++seq.current
    const go = async () => {
      setLoading(true)
      try {
        // BL-188: the open chat is left out of the hits and counts, as the agent leaves it out
        const r = await client.pastChats(q.trim(), { ...(cwd ? { cwd } : {}), scope, ...(currentId ? { exclude: currentId } : {}) })
        if (n === seq.current) (setRes(r), setError(undefined))
      } catch (e: any) {
        if (n === seq.current) setError(serverError(e.message))
      } finally {
        if (n === seq.current) setLoading(false)
      }
    }
    // the counts and a scope change load at once; a search waits for a pause in typing
    const typed = lastQ.current !== q
    lastQ.current = q
    if (!q.trim() || !typed) {
      void go()
      return
    }
    const h = setTimeout(() => void go(), debounceMs)
    return () => clearTimeout(h)
  }, [client, cwd, q, scope, debounceMs, refreshKey, bump, currentId])
  useEffect(() => {
    const n = ++listSeq.current
    const typed = lastFile.current !== file
    lastFile.current = file
    if (tab === 'search' || (tab === 'file' && !file.trim())) {
      setList(undefined)
      setListLoading(false)
      return
    }
    const kind = tab
    const go = async () => {
      setListLoading(true)
      try {
        const r = await client.recentPastChats({ ...(cwd ? { cwd } : {}), scope, ...(kind === 'file' ? { file: file.trim() } : {}), ...(currentId ? { exclude: currentId } : {}) })
        if (n === listSeq.current) (setList({ ...r, kind }), setError(undefined))
      } catch (e: any) {
        if (n === listSeq.current) setError(serverError(e.message))
      } finally {
        if (n === listSeq.current) setListLoading(false)
      }
    }
    if (kind === 'file' && typed) {
      const h = setTimeout(() => void go(), debounceMs)
      return () => clearTimeout(h)
    }
    void go()
  }, [client, cwd, tab, file, scope, debounceMs, refreshKey, bump, currentId])
  const letIn = async (id: string) => {
    setLetting(id)
    try {
      if (onLetIn) await onLetIn(id)
      else await client.keepOutOfPastChats(id, false)
      setBump((b) => b + 1)
    } catch (e: any) {
      setError(serverError(e.message))
    } finally {
      setLetting(undefined)
    }
  }
  const kept = res?.keptOut ?? []
  const counts = pastChatsCountsText(res?.counts)
  const today = localDay(new Date())
  const searched = tab === 'search' && !!q.trim() && res && res.terms.length > 0
  const tabs: Array<{ id: PreviewTab; label: string; icon: typeof Search }> = [
    { id: 'search', label: t('Search'), icon: Search },
    { id: 'recent', label: t('Recent'), icon: Clock },
    { id: 'file', label: t('Changed this file'), icon: FilePen },
  ]
  return (
    <div className="mem-past" data-testid="mem-past">
      {counts && (
        <div className="mem-past-counts xsmall">
          <MessagesSquare size={13} aria-hidden /> <span>{counts.line}</span>
          {counts.private && (
            <span className="mem-past-private">
              <Lock size={12} aria-hidden /> {counts.private}
            </span>
          )}
        </div>
      )}
      <div className="mem-past-tabs" role="tablist" aria-label={t('What to preview')}>
        {tabs.map((x) => (
          <button key={x.id} role="tab" aria-selected={tab === x.id} className={tab === x.id ? 'on' : ''} data-tab={x.id} onClick={() => setTab(x.id)}>
            <x.icon size={12} aria-hidden /> {x.label}
          </button>
        ))}
      </div>
      <div className="mem-past-bar">
        {tab === 'search' && (
          <label className="mem-past-search">
            <Search size={13} aria-hidden />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Try a search to see what the agent would find')} aria-label={t('Search earlier chats')} spellCheck={false} />
            {q && (
              <button className="icon-btn" onClick={() => setQ('')} aria-label={t('Clear search')}>
                <X size={12} />
              </button>
            )}
          </label>
        )}
        {tab === 'file' && (
          <label className="mem-past-search mem-past-file">
            <FilePen size={13} aria-hidden />
            <input value={file} onChange={(e) => setFile(e.target.value)} placeholder={t('A file in this folder, e.g. src/upload.ts')} aria-label={t('File to look up')} spellCheck={false} className="mono" />
            {file && (
              <button className="icon-btn" onClick={() => setFile('')} aria-label={t('Clear file')}>
                <X size={12} />
              </button>
            )}
          </label>
        )}
        {tab === 'recent' && <span className="mem-past-tabhint faint xsmall">{t('The latest chats with a recap each — what the agent reads to continue where you left off.')}</span>}
        <div className="seg mem-past-scope" role="radiogroup" aria-label={t('Where to look')}>
          {(['here', 'all'] as const).map((s) => (
            <button key={s} role="radio" aria-checked={scope === s} className={scope === s ? 'on' : ''} data-scope={s} onClick={() => setScope(s)}>
              {s === 'here' ? <FolderGit2 size={12} aria-hidden /> : <Globe size={12} aria-hidden />} {s === 'here' ? t('This folder first') : t('Every folder')}
            </button>
          ))}
        </div>
        {(tab === 'search' ? loading : listLoading) && <Spinner />}
      </div>
      {error && <div className="mem-past-err xsmall">{error}</div>}
      {searched && (
        <div className="mem-past-results" aria-live="polite">
          {res.hits.length ? (
            <>
              <div className="faint xsmall mem-past-head">
                {res.partial
                  ? t('No chat has all of these words; these have some of them.')
                  : res.widened
                    ? t('Nothing in this folder, so the agent would look in every folder:')
                    : tn(res.hits.length, 'The agent would find {n} chat:', 'The agent would find {n} chats:')}
              </div>
              <ol className="mem-past-hits">
                {res.hits.map((h) => (
                  <li key={h.id} className="mem-past-hit" data-id={h.id}>
                    <PastHitHead id={h.id} title={h.title} onOpen={onOpen} />
                    <div className="faint xsmall mem-past-hit-meta">
                      {[dayLabel(localDay(new Date(h.when)), today), h.here ? t('this folder') : folder(h.cwd), h.matchCount ? tn(h.matchCount, '{n} matching message', '{n} matching messages') : t('title matches')].join(' · ')}
                      {res.partial &&
                        h.matched.map((w) => (
                          <span key={w} className="pc-word">
                            {w}
                          </span>
                        ))}
                    </div>
                    {h.snippet && <div className="mem-past-hit-snippet xsmall">{h.snippet}</div>}
                    {h.recap && recapDone(h.recap) && <PastChatDone d={recapDone(h.recap)!} />}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <div className="faint xsmall mem-past-none">{t('No earlier chat mentions “{q}”.', { q: q.trim() })}</div>
          )}
        </div>
      )}
      {tab === 'file' && !file.trim() && <div className="faint xsmall mem-past-none mem-past-file-hint">{t('Type a file path to see which earlier chats changed it (edits, and commands like sed -i, mv or > file).')}</div>}
      {tab !== 'search' && list && list.kind === tab && (
        <div className="mem-past-results" aria-live="polite" data-testid="mem-past-list">
          <div className={`faint xsmall ${list.chats.length ? 'mem-past-head' : 'mem-past-none'}`}>{pastChatsListHead(list, list.kind)}</div>
          {list.chats.length > 0 && (
            <ol className="mem-past-hits">
              {list.chats.map((c) => (
                <PastChatRecapCard key={c.id} c={c} today={today} onOpen={onOpen} />
              ))}
            </ol>
          )}
        </div>
      )}
      {/* BL-185: the chats you kept out, each with "Let back in" */}
      {kept.length > 0 && (
        <section className="mem-kept" data-testid="mem-kept" aria-label={t('Kept out of past chats')}>
          <div className="mem-kept-head xsmall">
            <EyeOff size={12} aria-hidden /> <span>{t('Kept out of past chats')}</span>
            <span className="mem-count">{kept.length}</span>
            <span className="faint">{t('Other chats can’t find or read these. The chats themselves are unchanged.')}</span>
          </div>
          <ul className="mem-kept-list">
            {kept.map((k) => (
              <li key={k.id} className="mem-kept-row" data-id={k.id}>
                <span className="mem-kept-text">
                  <span className="mem-kept-title">
                    <span className="mem-kept-name" title={k.title || undefined}>{k.title || t('(untitled chat)')}</span>
                    {k.id === currentId && <span className="mem-kept-this">{t('this chat')}</span>}
                  </span>
                  <span className="faint xsmall">{keptOutMeta(k, cwd, today)}</span>
                </span>
                <button className="btn xs ghost" disabled={letting === k.id} onClick={() => void letIn(k.id)} aria-label={t('Let “{title}” back into past chats', { title: k.title || t('(untitled chat)') })}>
                  {t('Let back in')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="faint xsmall mem-past-privacy">{t('The agent sees what you and it said — never tool output. Secrets are hidden, sub-agent work is left out, and chats with memory off stay private.')}</div>
    </div>
  )
}
