// BL-257: an open Symbols row — a file's symbol tree (fold/unfold, kind badges, click to peek) or a project search
// grouped by file. The plain text (what the model read) is one click away.
import { ChevronRight, Database, FileCode2 } from 'lucide-react'
import { useContext, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { t as tr, tn } from '../i18n'
import { fileMarks, foldable, nameHits, symbolKindStyle, treeMarks, visibleNodes, type SymbolHit, type SymbolNode, type SymbolSearchView, type SymbolsView, type SymbolTreeView } from '../lib/symbols-view'
import { splitDirBase } from '../lib/paths'
import { CopyButton } from './Code'
import { LinkedOutput, PeekCtx } from './FilePeek'

const lineLabel = (a?: number, b?: number) => (!a ? '' : b && b > a ? `${a}–${b}` : String(a))

/** "… 12 more not shown — pass `query` …" (written for the model) → a short line in the UI language */
export function symbolsNote(n: string): string {
  const m = /^… (\d+) more\b/.exec(n)
  return m ? tr('{n} more not shown', { n: m[1]! }) : n
}

export function KindBadge({ kind }: { kind: string }) {
  const s = symbolKindStyle(kind)
  return (
    <span className={`sym-kind k-${s.group}`} title={kind} aria-label={kind}>
      {s.letter}
    </span>
  )
}

/** the name with the filter query marked */
function Name({ name, q }: { name: string; q?: string }) {
  if (!q || !nameHits(name, q)) return <>{name}</>
  const i = name.toLowerCase().indexOf(q.toLowerCase().trim())
  const n = q.trim().length
  return (
    <>
      {name.slice(0, i)}
      <mark>{name.slice(i, i + n)}</mark>
      {name.slice(i + n)}
    </>
  )
}

export function SymbolsCard({ v, raw, cwd }: { v: SymbolsView; raw: string; cwd?: string }) {
  const [asText, setAsText] = useState(false)
  const [folded, setFolded] = useState<ReadonlySet<number>>(() => new Set())
  const tree = v.mode === 'tree' ? v : undefined
  const canFold = tree ? foldable(tree) : []
  const allFolded = canFold.length > 0 && canFold.every((id) => folded.has(id))
  return (
    <div className={`sym-card ${v.mode}`} data-testid="symbols-card">
      <div className="sym-head">
        <span className="sym-meta">{v.mode === 'tree' ? <TreeMeta v={v} /> : <SearchMeta v={v} />}</span>
        <span className="grow" />
        {!asText && canFold.length > 0 && (
          <button type="button" className="sym-btn" data-testid="symbols-fold-all" onClick={() => setFolded(allFolded ? new Set() : new Set(canFold))}>
            {allFolded ? tr('Expand all') : tr('Collapse all')}
          </button>
        )}
        <button type="button" className="sym-btn" aria-pressed={asText} data-testid="symbols-as-text" onClick={() => setAsText(!asText)}>
          {asText ? (v.mode === 'tree' ? tr('Show as tree') : tr('Show as list')) : tr('Show as text')}
        </button>
        <CopyButton text={raw} />
      </div>
      {asText ? (
        <LinkedOutput className="out sym-text" text={raw} tool="Symbols" {...(tree ? { file: tree.file } : {})} {...(cwd ? { cwd } : {})} />
      ) : tree ? (
        <SymbolTree v={tree} folded={folded} onFold={(id) => setFolded((f) => toggle(f, id))} />
      ) : (
        <SymbolHits v={v as SymbolSearchView} />
      )}
      {!asText && v.notes.map((n, i) => <div key={i} className="sym-note">{symbolsNote(n)}</div>)}
    </div>
  )
}

const toggle = (s: ReadonlySet<number>, id: number) => {
  const n = new Set(s)
  if (n.has(id)) n.delete(id)
  else n.add(id)
  return n
}

function TreeMeta({ v }: { v: SymbolTreeView }) {
  const parts: ReactNode[] = [
    <b key="n">{v.matches ? (v.query ? tn(v.count, '{n} match for “{q}”', '{n} matches for “{q}”', { q: v.query }) : tn(v.count, '{n} match', '{n} matches')) : tn(v.count, '{n} symbol', '{n} symbols')}</b>,
    <span key="s" className="sym-server">{v.server}</span>,
  ]
  if (v.hiddenLocals) parts.push(<span key="h" title={tr('Locals inside functions are left out')}>{tn(v.hiddenLocals, '{n} local hidden', '{n} locals hidden')}</span>)
  return <>{join(parts)}</>
}

function SearchMeta({ v }: { v: SymbolSearchView }) {
  const parts: ReactNode[] = [<b key="n">{tn(v.count, '{n} result', '{n} results')}</b>, <span key="f">{tn(v.files.length, '{n} file', '{n} files')}</span>]
  if (v.index) parts.push(<span key="i" className="sym-index" title={v.why}><Database size={11} /> {tr('code index · no language server')}</span>)
  else if (v.server) parts.push(<span key="s" className="sym-server">{v.server}</span>)
  if (v.libraries) parts.push(<span key="l">{tr('+{n} in libraries', { n: v.libraries })}</span>)
  return <>{join(parts)}</>
}

const join = (parts: ReactNode[]) => parts.flatMap((p, i) => (i ? [<span key={`d${i}`} className="sym-dot">·</span>, p] : [p]))

/** Up/Down move between rows, Right unfolds (or steps in), Left folds (or steps to the parent) */
function treeKeys(e: KeyboardEvent<HTMLDivElement>, rows: SymbolNode[], folded: ReadonlySet<number>, onFold: (id: number) => void, parentOf: Map<number, SymbolNode | undefined>) {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-sym-id]')
  if (!el) return
  const id = Number(el.dataset.symId)
  const i = rows.findIndex((r) => r.id === id)
  const n = rows[i]
  if (!n) return
  const focus = (to?: SymbolNode) => to && e.currentTarget.querySelector<HTMLElement>(`[data-sym-id="${to.id}"] .sym-open`)?.focus()
  if (e.key === 'ArrowDown') focus(rows[i + 1])
  else if (e.key === 'ArrowUp') focus(rows[i - 1])
  else if (e.key === 'ArrowRight') {
    if (n.children.length && folded.has(n.id)) onFold(n.id)
    else if (n.children.length) focus(rows[i + 1])
    else return
  } else if (e.key === 'ArrowLeft') {
    if (n.children.length && !folded.has(n.id)) onFold(n.id)
    else focus(parentOf.get(n.id))
  } else return
  e.preventDefault()
}

export function SymbolTree({ v, folded, onFold }: { v: SymbolTreeView; folded: ReadonlySet<number>; onFold(id: number): void }) {
  const ctx = useContext(PeekCtx)
  const rows = useMemo(() => visibleNodes(v, folded), [v, folded])
  const marks = useMemo(() => treeMarks(v), [v])
  const parentOf = useMemo(() => {
    const m = new Map<number, SymbolNode | undefined>()
    const walk = (n: SymbolNode, p?: SymbolNode) => {
      m.set(n.id, p)
      for (const c of n.children) walk(c, n)
    }
    for (const r of v.roots) walk(r)
    return m
  }, [v])
  const path = v.file.replace(/\\/g, '/')
  return (
    <div className="sym-tree" role="tree" aria-label={tr('Symbols in {file}', { file: v.file })} onKeyDown={(e) => treeKeys(e, rows, folded, onFold, parentOf)}>
      {rows.map((n) => {
        const open = !folded.has(n.id)
        const hit = v.matches && nameHits(n.name, v.query)
        const lines = lineLabel(n.line, n.endLine)
        const body = (
          <>
            <KindBadge kind={n.kind} />
            <span className="sym-name">
              <Name name={n.name} {...(v.matches && v.query ? { q: v.query } : {})} />
            </span>
            {n.detail && <span className="sym-detail">{n.detail}</span>}
            <span className="grow" />
            <span className="sym-lines">{lines}</span>
          </>
        )
        return (
          <div
            key={n.id}
            className={`sym-row${hit ? ' hit' : ''}${v.matches && !hit ? ' context' : ''}`}
            role="treeitem"
            aria-level={n.depth + 1}
            aria-expanded={n.children.length ? open : undefined}
            data-sym-id={n.id}
            style={{ ['--d' as string]: n.depth }}
          >
            {n.children.length ? (
              <button type="button" className={`sym-twisty${open ? ' open' : ''}`} tabIndex={-1} aria-label={tr(open ? 'Collapse {name}' : 'Expand {name}', { name: n.name })} onClick={() => onFold(n.id)}>
                <ChevronRight size={12} />
              </button>
            ) : (
              <span className="sym-twisty none" />
            )}
            {ctx ? (
              <button
                type="button"
                className="sym-open"
                title={tr('Peek {ref}', { ref: `${path}:${lines}` })}
                onClick={() => ctx.open({ path, line: n.line, ...(n.endLine && n.endLine > n.line ? { endLine: n.endLine } : {}), marks, markLabel: 'declaration' })}
              >
                {body}
              </button>
            ) : (
              <span className="sym-open" tabIndex={0}>
                {body}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function SymbolHits({ v }: { v: SymbolSearchView }) {
  const ctx = useContext(PeekCtx)
  return (
    <div className="sym-hits">
      {v.files.map((f) => {
        const { dir, base } = splitDirBase(f.path)
        const marks = fileMarks(f.hits)
        return (
          <div key={f.path} className="sym-file" data-testid="symbols-file">
            <div className="sym-file-head" title={f.path}>
              <FileCode2 size={12} />
              <span className="sym-base">{base}</span>
              {dir && <span className="sym-dir">{dir}</span>}
              <span className="grow" />
              <span className="sym-count">{f.hits.length}</span>
            </div>
            {f.hits.map((h, i) => (
              <HitRow key={i} h={h} q={v.query} open={ctx ? () => ctx.open({ path: f.path.replace(/\\/g, '/'), ...(h.line ? { line: h.line } : {}), marks, markLabel: 'declaration' }) : undefined} />
            ))}
          </div>
        )
      })}
    </div>
  )
}

function HitRow({ h, q, open }: { h: SymbolHit; q: string; open?: () => void }) {
  const body = (
    <>
      <KindBadge kind={h.kind} />
      <span className="sym-name">
        <Name name={h.name} q={q} />
      </span>
      {h.container && <span className="sym-detail">{tr('in {name}', { name: h.container })}</span>}
      <span className="grow" />
      <span className="sym-lines">{h.line ?? ''}</span>
    </>
  )
  return open ? (
    <button type="button" className="sym-open sym-hit" title={tr('Peek {ref}', { ref: `${h.path}${h.line ? `:${h.line}` : ''}` })} onClick={open}>
      {body}
    </button>
  ) : (
    <div className="sym-open sym-hit">{body}</div>
  )
}
