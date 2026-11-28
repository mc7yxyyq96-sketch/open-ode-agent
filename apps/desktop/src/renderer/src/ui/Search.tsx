// BL-106d: workspace "Search in files" side panel — literal/regex search over the folder, results open in the code peek.
import type { AgentClient } from '@ode/client'
import type { SearchFilesResponse } from '@ode/server'
import { CaseSensitive, ChevronRight, ChevronsDownUp, ChevronsUpDown, FileCode2, History, ListFilter, Regex, RotateCw, Search, SearchX, ShieldOff, UnfoldVertical, WholeWord, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { CONTEXT_CHOICES, DEFAULT_CONTEXT, contextRows, flatRows, loadRecents, peekTargetFor, pushRecent, recentBadges, regexError, removeRecent, rowKey, saveRecents, searchKey, searchSummary, segments, setSearchContextPref, skippedNote, splitPath, stepRow, type RecentSearch, type SearchFileRes, type SearchLineRes, type SearchQuery, type SearchState } from '../lib/search'
import type { PeekTarget } from '../lib/file-refs'
import { modKey } from './hooks'
import { Spinner } from './Tool'
import { t as tr } from '../i18n'
import { tj } from '../i18n/react'

const DEBOUNCE_MS = 220
/** BL-106e: a search whose results stay on screen this long counts as a recent search */
const RECENT_IDLE_MS = 1500

export function SearchPanel({ client, cwd, state, onState, onOpen }: { client: AgentClient; cwd: string; state: SearchState; onState(s: SearchState): void; onOpen(t: PeekTarget): void }) {
  const q = state.query
  const key = searchKey(cwd, q)
  const [res, setRes] = useState<{ key: string; data?: SearchFilesResponse; error?: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [again, setAgain] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const localErr = regexError(q)
  useEffect(() => {
    if (!q.q || localErr) return void (setLoading(false), setRes(null))
    let live = true
    setLoading(true)
    // BL-106e: a newer keystroke aborts the request, and the server stops ripgrep with it
    const ac = new AbortController()
    const t = setTimeout(() => {
      client.searchFiles(cwd, q.q, { ...q, signal: ac.signal }).then(
        (data) => live && (setRes({ key, data }), setLoading(false)),
        (e) => live && (setRes({ key, error: e instanceof Error ? e.message : String(e) }), setLoading(false)),
      )
    }, DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(t)
      ac.abort()
    }
  }, [key, again, client, localErr])
  // BL-106e: recent searches of this folder
  const [recents, setRecents] = useState<RecentSearch[]>(() => loadRecents(cwd))
  const [recentSel, setRecentSel] = useState(-1)
  useEffect(() => (setRecents(loadRecents(cwd)), setRecentSel(-1)), [cwd])
  const updateRecents = (f: (l: RecentSearch[]) => RecentSearch[]) =>
    setRecents((l) => {
      const next = f(l)
      if (next !== l) saveRecents(cwd, next)
      return next
    })
  const remember = () => q.q && !localErr && updateRecents((l) => pushRecent(l, q))
  useEffect(() => {
    if (res?.key !== key || !res.data?.total) return
    const t = setTimeout(remember, RECENT_IDLE_MS)
    return () => clearTimeout(t)
  }, [res])
  const applyRecent = (r: RecentSearch) => {
    onState({ ...state, query: { ...r, context: q.context }, filters: state.filters || !!(r.include || r.exclude), sel: undefined, collapsed: [] })
    setRecentSel(-1)
    updateRecents((l) => pushRecent(l, r))
    input.current?.focus()
  }
  const setContext = (n: number) => (setSearchContextPref(n), setQ({ context: n }))
  useEffect(() => {
    requestAnimationFrame(() => (input.current?.focus(), input.current?.select()))
  }, [state.focus])
  // keep the last results on screen while the next search runs (no flicker while typing)
  const data = res?.data
  const files = data?.files ?? []
  const collapsed = useMemo(() => new Set(state.collapsed), [state.collapsed])
  const rows = useMemo(() => flatRows(files, state.collapsed), [files, state.collapsed])
  const set = (p: Partial<SearchState>) => onState({ ...state, ...p })
  const setQ = (p: Partial<SearchQuery>) => onState({ ...state, query: { ...q, ...p }, sel: undefined })
  const toggle = (path: string) => set({ collapsed: collapsed.has(path) ? state.collapsed.filter((x) => x !== path) : [...state.collapsed, path] })
  const open = (path: string, line?: number) => {
    const f = files.find((x) => x.path === path)
    if (!f) return
    set({ sel: rowKey(path, line) })
    remember()
    onOpen(peekTargetFor(f, line === undefined ? undefined : f.lines.find((l) => l.line === line), q))
  }
  /** a context line: the peek at that line, the file's hits still marked for F8 */
  const openAt = (f: SearchFileRes, line: number) => {
    remember()
    const { col: _col, ...target } = peekTargetFor(f, undefined, q)
    onOpen({ ...target, line })
  }
  useEffect(() => {
    if (!state.sel) return
    list.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(state.sel)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [state.sel])
  const onKey = (e: React.KeyboardEvent) => {
    if (!q.q && recents.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || (e.key === 'Enter' && recentSel >= 0))) {
      e.preventDefault()
      if (e.key === 'Enter') return applyRecent(recents[recentSel]!)
      return setRecentSel((i) => (e.key === 'ArrowDown' ? Math.min(recents.length - 1, i + 1) : Math.max(-1, i - 1)))
    }
    if (e.altKey && e.key.toLowerCase() === 'l') {
      e.preventDefault()
      return setContext(q.context ? 0 : DEFAULT_CONTEXT)
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      set({ sel: stepRow(rows, state.sel, e.key === 'ArrowDown' ? 1 : -1) })
    } else if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
      e.preventDefault()
      const r = rows.find((x) => x.key === state.sel) ?? rows.find((x) => x.kind === 'line')
      if (!r) return
      if (r.kind === 'file' && state.sel === r.key) toggle(r.path)
      else open(r.path, r.kind === 'line' ? r.line : undefined)
    } else if (e.altKey && ['c', 'w', 'r'].includes(e.key.toLowerCase())) {
      e.preventDefault()
      const k = ({ c: 'caseSensitive', w: 'wholeWord', r: 'regex' } as const)[e.key.toLowerCase() as 'c' | 'w' | 'r']
      setQ({ [k]: !q[k] })
    }
  }
  const error = localErr ?? (res?.key === key ? (res.error ?? data?.error) : undefined)
  const skipped = skippedNote(data?.skipped)
  const stale = !!res && res.key !== key
  const allCollapsed = files.length > 0 && files.every((f) => collapsed.has(f.path))
  const hitRow = (f: SearchFileRes, l: SearchLineRes, indent?: number) => {
    const k = rowKey(f.path, l.line)
    // with context, indentation is drawn (relative), so "…" only marks a long line cut at the front
    const cut = indent === undefined ? l.pre > 0 : l.pre > (l.indent ?? 0)
    return (
      <button key={l.line} className={`search-line ${indent !== undefined ? 'search-hit' : ''} ${state.sel === k ? 'sel' : ''}`} data-key={k} onClick={() => open(f.path, l.line)} title={`${f.path}:${l.line}`}>
        <span className="search-ln mono faint">{l.line}</span>
        <span className="search-text mono">
          {!!indent && <span className="search-indent" style={{ width: `${indent}ch` }} />}
          {cut && <span className="faint">…</span>}
          {segments(l.text, l.ranges).map((s, i) => (s.hit ? <mark key={i}>{s.t}</mark> : <span key={i}>{s.t}</span>))}
        </span>
      </button>
    )
  }
  return (
    <div className="search-panel" onKeyDown={onKey}>
      <div className="search-form">
        <div className={`search-q ${error ? 'bad' : ''}`}>
          <Search size={14} className="faint" aria-hidden />
          <input
            ref={input}
            value={q.q}
            placeholder={tr('Search in files')}
            aria-label={tr('Search in files')}
            spellCheck={false}
            aria-invalid={!!error}
            onChange={(e) => setQ({ q: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && q.q) (e.preventDefault(), e.stopPropagation(), setQ({ q: '' }))
            }}
          />
          {q.q && (
            <button className="icon-btn xs" onClick={() => (setQ({ q: '' }), input.current?.focus())} aria-label={tr('Clear search')} title={tr('Clear (Esc)')}>
              <X size={12} />
            </button>
          )}
          {(
            [
              ['caseSensitive', <CaseSensitive size={14} />, 'Match case (Alt+C)'],
              ['wholeWord', <WholeWord size={14} />, 'Whole word (Alt+W)'],
              ['regex', <Regex size={14} />, 'Regular expression (Alt+R)'],
            ] as const
          ).map(([k, icon, title]) => (
            <button key={k} className={`icon-btn xs toggle ${q[k] ? 'on' : ''}`} aria-pressed={!!q[k]} aria-label={tr(title)} title={tr(title)} onClick={() => (setQ({ [k]: !q[k] }), input.current?.focus())}>
              {icon}
            </button>
          ))}
        </div>
        <button className={`icon-btn sm ${state.filters || q.include || q.exclude ? 'on' : ''}`} aria-pressed={state.filters} aria-label={tr('Toggle files to include / exclude')} title={tr('Files to include / exclude')} onClick={() => set({ filters: !state.filters })}>
          <ListFilter size={14} />
          {!state.filters && (q.include || q.exclude) ? <span className="search-dot" aria-hidden /> : null}
        </button>
      </div>
      {state.filters && (
        <div className="search-filters">
          <label>
            <span className="faint small">{tr('Include')}</span>
            <input className="mono" value={q.include ?? ''} placeholder={tr('e.g. {globs}', { globs: 'src/**, *.ts' })} aria-label={tr('Files to include')} spellCheck={false} onChange={(e) => setQ({ include: e.target.value })} />
          </label>
          <label>
            <span className="faint small">{tr('Exclude')}</span>
            <input className="mono" value={q.exclude ?? ''} placeholder={tr('e.g. {globs}', { globs: 'test/**, *.min.js' })} aria-label={tr('Files to exclude')} spellCheck={false} onChange={(e) => setQ({ exclude: e.target.value })} />
          </label>
        </div>
      )}
      {q.q && (
        <div className="search-sum" aria-live="polite">
          {loading ? <Spinner /> : null}
          <span className={`small ${error ? 'err' : 'faint'}`}>{error ? tr('Bad pattern: {error}', { error }) : data && !stale ? searchSummary(data) : loading ? tr('Searching…') : ''}</span>
          <span className="grow" />
          <span className={`search-ctx-ctl ${q.context ? 'on' : ''}`}>
            <button className={`icon-btn xs toggle ${q.context ? 'on' : ''}`} aria-pressed={!!q.context} aria-label={tr('Context lines (Alt+L)')} title={tr('Show lines around each match (Alt+L)')} onClick={() => setContext(q.context ? 0 : DEFAULT_CONTEXT)}>
              <UnfoldVertical size={13} />
            </button>
            {!!q.context && (
              <select className="search-ctx-n" value={q.context} aria-label={tr('Lines before and after')} title={tr('Lines before and after each match')} onChange={(e) => setContext(Number(e.target.value))}>
                {CONTEXT_CHOICES.map((n) => (
                  <option key={n} value={n}>
                    ±{n}
                  </option>
                ))}
              </select>
            )}
          </span>
          {files.length > 1 && (
            <button className="icon-btn xs" onClick={() => set({ collapsed: allCollapsed ? [] : files.map((f) => f.path) })} aria-label={allCollapsed ? tr('Expand all') : tr('Collapse all')} title={allCollapsed ? tr('Expand all') : tr('Collapse all')}>
              {allCollapsed ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />}
            </button>
          )}
          <button className="icon-btn xs" onClick={() => setAgain((n) => n + 1)} aria-label={tr('Search again')} title={tr('Search again (files changed)')}>
            <RotateCw size={12} />
          </button>
        </div>
      )}
      {skipped && !error && (
        <div className="search-skipped small" title={tr('Search uses the same limits as the code peek and the Read tool')}>
          <ShieldOff size={12} aria-hidden />
          {skipped}
        </div>
      )}
      <div className={`search-results ${stale ? 'stale' : ''}`} ref={list} role="tree" aria-label={tr('Search results')}>
        {!q.q ? (
          <>
          {recents.length > 0 && (
            <div className="search-recent" role="listbox" aria-label={tr('Recent searches')}>
              <div className="search-recent-head">
                <History size={12} aria-hidden />
                <span className="small faint">{tr('Recent searches')}</span>
                <span className="grow" />
                <button className="search-recent-clear small" onClick={() => (updateRecents(() => []), setRecentSel(-1), input.current?.focus())}>
                  {tr('Clear')}
                </button>
              </div>
              {recents.map((r, i) => (
                <div key={`${i}:${r.q}`} className={`search-recent-row ${i === recentSel ? 'sel' : ''}`} role="option" aria-selected={i === recentSel}>
                  <button className="search-recent-item" onClick={() => applyRecent(r)} title={tr('Search again')}>
                    <Search size={12} className="faint" aria-hidden />
                    <span className="mono ellipsis">{r.q}</span>
                    {recentBadges(r).map((b) => (
                      <span key={b} className="search-badge mono">
                        {b}
                      </span>
                    ))}
                  </button>
                  <button className="icon-btn xs search-recent-x" onClick={() => updateRecents((l) => removeRecent(l, r))} aria-label={tr('Remove {query} from recent searches', { query: r.q })} title={tr('Remove')}>
                    <X size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className={`panel-empty search-hint ${recents.length ? 'compact' : ''}`}>
            <Search size={22} className="faint" />
            <div>{tr('Search the text of every file in this folder.')}</div>
            <div className="faint small">{tr('Respects .gitignore. Secret-looking files and Read deny rules are left out. ↑↓ to move, Enter to open in the code peek.')}</div>
            <div className="faint small">{tr("{key} from anywhere, or from the peek's find bar.", { key: `${modKey()}+Shift+F` })}</div>
          </div>
          </>
        ) : !error && data && !stale && !files.length ? (
          <div className="panel-empty search-hint">
            <SearchX size={22} className="faint" />
            <div>{tj('No results for {query}', { query: <span className="mono">“{q.q}”</span> })}</div>
            {(q.include || q.exclude || q.wholeWord || q.caseSensitive) && <div className="faint small">{tr('Filters are on: {list}', { list: [q.include && tr('include {globs}', { globs: q.include }), q.exclude && tr('exclude {globs}', { globs: q.exclude }), q.caseSensitive && tr('match case'), q.wholeWord && tr('whole word')].filter(Boolean).join(' · ') })}</div>}
          </div>
        ) : (
          files.map((f) => {
            const withCtx = !!q.context && f.lines.some((l) => l.indent !== undefined)
            const { dir, base } = splitPath(f.path)
            const isOpen = !collapsed.has(f.path)
            const fk = rowKey(f.path)
            return (
              <div key={f.path} className="search-file" data-path={f.path} role="treeitem" aria-expanded={isOpen}>
                <button className={`search-file-head ${state.sel === fk ? 'sel' : ''}`} data-key={fk} onClick={() => (set({ sel: fk }), toggle(f.path))} onDoubleClick={() => open(f.path)} title={tr('{path} · double-click to open', { path: f.path })}>
                  <ChevronRight size={13} className={`chev ${isOpen ? 'rot' : ''}`} />
                  <FileCode2 size={13} className="faint" />
                  <span className="search-base">{base}</span>
                  <span className="search-dir faint mono ellipsis">{dir}</span>
                  <span className="grow" />
                  <span className="pill search-count">{f.count > f.lines.length ? `${f.lines.length}/${f.count}` : f.count}</span>
                </button>
                {isOpen && (
                  <div className={`search-lines ${withCtx ? 'with-ctx' : ''}`} role="group">
                    {withCtx
                      ? contextRows(f.lines).map((r) =>
                          r.kind === 'gap' ? (
                            <div key={`g${r.line}`} className="search-gap faint" aria-hidden title={tr('{n} lines not shown', { n: r.skipped })}>
                              ⋯
                            </div>
                          ) : r.kind === 'ctx' ? (
                            <button key={r.line} className="search-line search-ctx" tabIndex={-1} onClick={() => openAt(f, r.line)} title={`${f.path}:${r.line}`}>
                              <span className="search-ln mono faint">{r.line}</span>
                              <span className="search-text mono">
                                {r.indent > 0 && <span className="search-indent" style={{ width: `${r.indent}ch` }} />}
                                {r.text}
                              </span>
                            </button>
                          ) : (
                            hitRow(f, r.hit, r.indent)
                          ),
                        )
                      : f.lines.map((l) => hitRow(f, l))}
                    {f.count > f.lines.length && <div className="search-more faint small">{tr('{n} more in this file — open it and use find (F3) to step through all', { n: f.count - f.lines.length })}</div>}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
