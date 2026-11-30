import { CornerDownLeft, File, FileCode, FileText, Folder, Sparkles, SquareSlash } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import type { PathEntry, Ranked, SlashCommand, SlashOption } from '../lib/picker'
import { Kbd } from './Menu'
import { t as tr } from '../i18n'

export type PickerRow =
  | { kind: 'command'; r: Ranked<SlashCommand> }
  | { kind: 'option'; command: string; r: Ranked<SlashOption>; current?: boolean; icon?: ReactNode }
  | { kind: 'path'; r: Ranked<PathEntry> }

function Hits({ text, hits, offset = 0 }: { text: string; hits: number[]; offset?: number }) {
  if (!hits.length) return <>{text}</>
  const set = new Set(hits.map((h) => h - offset))
  const out: ReactNode[] = []
  let run = ''
  let on = false
  const flush = (k: number) => {
    if (!run) return
    out.push(on ? <b key={k} className="hit">{run}</b> : run)
    run = ''
  }
  ;[...text].forEach((c, i) => {
    const h = set.has(i)
    if (h !== on) (flush(i), (on = h))
    run += c
  })
  flush(text.length)
  return <>{out}</>
}

const CODE = /\.(m?[jt]sx?|c[jt]s|py|rs|go|java|kt|rb|php|c|cc|cpp|h|hpp|cs|swift|vue|svelte|css|scss|html|json|ya?ml|toml|sh)$/i
const fileIcon = (p: string) => (CODE.test(p) ? <FileCode size={14} /> : /\.(md|mdx|txt|rst)$/i.test(p) ? <FileText size={14} /> : <File size={14} />)

function PathLabel({ e, hits }: { e: PathEntry; hits: number[] }) {
  const t = e.path.replace(/\/$/, '')
  const cut = t.lastIndexOf('/') + 1
  const name = t.slice(cut)
  const dir = t.slice(0, cut)
  return (
    <>
      <span className="cpick-name">
        <Hits text={name + (e.dir ? '/' : '')} hits={hits} offset={cut} />
      </span>
      {dir && (
        <span className="cpick-dir mono">
          <Hits text={dir} hits={hits.filter((h) => h < cut)} />
        </span>
      )}
    </>
  )
}

/** Inline picker docked above the composer for `/` commands, their options and `@` files. */
export function ComposerPicker(p: {
  title: string
  rows: PickerRow[]
  active: number
  setActive(i: number): void
  onPick(i: number, how: 'enter' | 'tab' | 'click'): void
  empty: string
  loading?: boolean
  footer?: string
}) {
  const list = useRef<HTMLDivElement>(null)
  const byPointer = useRef(false)
  useEffect(() => {
    if (byPointer.current) {
      byPointer.current = false
      return
    }
    list.current?.querySelector('.cpick-item.active')?.scrollIntoView({ block: 'nearest' })
  }, [p.active])
  return (
    <div className="cpick pop-up" role="dialog" aria-label={p.title} onMouseDown={(e) => e.preventDefault()}>
      <div className="cpick-head">
        <span>{p.title}</span>
        <span className="grow" />
        {p.footer && <span className="cpick-count">{p.footer}</span>}
      </div>
      <div className="cpick-list" role="listbox" id="cpick-list" ref={list}>
        {p.rows.map((row, i) => {
          const key = row.kind === 'command' ? `c:${row.r.item.name}` : row.kind === 'option' ? `o:${row.r.item.value}` : `p:${row.r.item.path}`
          return (
            <div
              key={key}
              id={`cpick-${i}`}
              role="option"
              aria-selected={i === p.active}
              className={`cpick-item ${i === p.active ? 'active' : ''}`}
              onPointerMove={() => {
                if (i === p.active) return
                byPointer.current = true
                p.setActive(i)
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => p.onPick(i, 'click')}
            >
              {row.kind === 'command' ? (
                <>
                  <span className={`cpick-icon ${row.r.item.kind}`}>{row.r.item.kind === 'skill' ? <Sparkles size={14} /> : <SquareSlash size={14} />}</span>
                  <span className="cpick-name mono">
                    /<Hits text={row.r.item.alias || row.r.item.name} hits={row.r.hits} />
                  </span>
                  {row.r.item.alias && <span className="cpick-args mono">/{row.r.item.name}</span>}
                  {row.r.item.args && <span className="cpick-args mono">{row.r.item.args}</span>}
                  <span className="cpick-desc">{row.r.item.description}</span>
                  {row.r.item.kind === 'skill' && <span className="cpick-tag">{tr('skill')}</span>}
                </>
              ) : row.kind === 'option' ? (
                <>
                  <span className="cpick-icon">{row.icon ?? <SquareSlash size={14} />}</span>
                  <span className="cpick-name">
                    <Hits text={row.r.item.label} hits={row.r.hits} />
                  </span>
                  {row.r.item.description && <span className="cpick-desc">{row.r.item.description}</span>}
                  {row.current && <span className="cpick-tag">{tr('current')}</span>}
                </>
              ) : (
                <>
                  <span className={`cpick-icon ${row.r.item.dir ? 'dir' : ''}`}>{row.r.item.dir ? <Folder size={14} /> : fileIcon(row.r.item.path)}</span>
                  <PathLabel e={row.r.item} hits={row.r.hits} />
                </>
              )}
              <span className="grow" />
              {i === p.active && <CornerDownLeft size={13} className="faint" />}
            </div>
          )
        })}
        {!p.rows.length && <div className="cpick-empty">{p.loading ? tr('Indexing files…') : p.empty}</div>}
      </div>
      <div className="cpick-foot">
        <span>
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> {tr('navigate')}
        </span>
        <span>
          <Kbd>Tab</Kbd> {tr('insert')}
        </span>
        <span>
          <Kbd>↵</Kbd> {p.rows[p.active]?.kind === 'path' ? tr('insert') : tr('run')}
        </span>
        <span>
          <Kbd>Esc</Kbd> {tr('close')}
        </span>
      </div>
    </div>
  )
}
