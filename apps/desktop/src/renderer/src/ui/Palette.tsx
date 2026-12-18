import { CornerDownLeft, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fuzzy, rank } from '../lib/fuzzy'
import { Kbd } from './Menu'
import { isMac, modKey } from './hooks'
import { t } from '../i18n'

export type Command = {
  id: string
  label: string
  group: 'Actions' | 'Sessions' | 'Skills' | 'MCP tools' | 'Settings'
  icon?: ReactNode
  hint?: string
  shortcut?: string
  keywords?: string
  disabled?: boolean
  run(): void
}

const RECENT = 'agent.palette.recent'
const GROUP_ORDER: Command['group'][] = ['Actions', 'Sessions', 'Skills', 'MCP tools', 'Settings']

export function localizeCommand(c: Command): Command {
  const label = t(c.label)
  const hint = c.hint && t(c.hint)
  return label === c.label && hint === c.hint ? c : { ...c, label, hint, keywords: [c.keywords, label === c.label ? '' : c.label].filter(Boolean).join(' ') }
}

function Highlight({ text, q }: { text: string; q: string }) {
  const m = q ? fuzzy(q, text) : null
  if (!m?.hits.length) return <>{text}</>
  const set = new Set(m.hits)
  return (
    <>
      {[...text].map((c, i) =>
        set.has(i) ? (
          <b key={i} className="hit">
            {c}
          </b>
        ) : (
          c
        ),
      )}
    </>
  )
}

export function Palette({ commands, onClose, initial = '' }: { commands: Command[]; onClose(): void; initial?: string }) {
  const [q, setQ] = useState(initial)
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const byPointer = useRef(false)
  const recent = useMemo<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(RECENT) ?? '[]')
    } catch {
      return []
    }
  }, [])
  const results = useMemo(() => {
    // show labels in the UI language but keep the English label searchable
    const avail = commands.filter((c) => !c.disabled).map((c) => localizeCommand(c))
    if (q.trim()) return rank(avail, q, recent).slice(0, 60)
    // no query: recents first, then each group (sessions capped)
    const rec = recent.map((id) => avail.find((c) => c.id === id)).filter(Boolean).slice(0, 5) as Command[]
    const rest = GROUP_ORDER.flatMap((g) => avail.filter((c) => c.group === g && !rec.includes(c)).slice(0, g === 'Sessions' ? 6 : g === 'Actions' ? 20 : 8))
    return [...rec.map((c) => ({ ...c, _recent: true })), ...rest]
  }, [q, commands, recent])
  useEffect(() => {
    byPointer.current = false
    setActive(0)
  }, [q])
  useEffect(() => input.current?.focus(), [])
  useEffect(() => {
    if (byPointer.current) {
      byPointer.current = false
      return
    }
    list.current?.querySelector('.pal-item.active')?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const run = (c?: Command) => {
    if (!c) return
    const next = [c.id, ...recent.filter((x) => x !== c.id)].slice(0, 12)
    if (c.id !== 'chat-link.open') localStorage.setItem(RECENT, JSON.stringify(next))
    onClose()
    c.run()
  }
  let last = ''
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette pop-in" role="dialog" aria-label={t('Command palette')} aria-modal="true">
        <div className="pal-input">
          <Search size={16} className="faint" />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('Search actions, sessions, skills, tools…')}
            aria-label={t('Search commands')}
            role="combobox"
            aria-expanded="true"
            aria-controls="pal-list"
            aria-activedescendant={results[active] ? 'pal-option-' + active : undefined}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'ArrowDown') (e.preventDefault(), setActive((a) => Math.max(0, Math.min(results.length - 1, a + 1))))
              else if (e.key === 'ArrowUp') (e.preventDefault(), setActive((a) => Math.max(0, a - 1)))
              else if (e.key === 'Enter') (e.preventDefault(), run(results[active]))
              else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), onClose())
            }}
          />
          <Kbd>Esc</Kbd>
        </div>
        <div className="pal-list" id="pal-list" role="listbox" ref={list}>
          {results.map((c: Command & { _recent?: boolean }, i) => {
            const head = q.trim() ? undefined : c._recent ? t('Recent') : t(c.group)
            const show = head && head !== last
            if (head) last = head
            return (
              <div key={`${c._recent ? 'r' : ''}${c.id}`}>
                {show && <div className="pal-group">{head}</div>}
                <div
                  role="option"
                  id={'pal-option-' + i}
                  aria-selected={i === active}
                  className={`pal-item ${i === active ? 'active' : ''}`}
                  onPointerMove={() => {
                    if (i === active) return
                    byPointer.current = true
                    setActive(i)
                  }}
                  onClick={() => run(c)}
                >
                  <span className="pal-icon">{c.icon}</span>
                  <span className="pal-label">
                    <Highlight text={c.label} q={q} />
                  </span>
                  {c.hint && <span className="pal-hint">{c.hint}</span>}
                  <span className="grow" />
                  {q.trim() && <span className="pal-tag">{t(c.group)}</span>}
                  {c.shortcut && <Kbd>{c.shortcut}</Kbd>}
                  {i === active && <CornerDownLeft size={13} className="faint" />}
                </div>
              </div>
            )
          })}
          {!results.length && <div className="pal-empty">{t('Nothing matches “{q}”.', { q })}</div>}
        </div>
        <div className="pal-foot">
          <span>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> {t('navigate')}
          </span>
          <span>
            <Kbd>↵</Kbd> {t('run')}
          </span>
          <span className="grow" />
          <span>
            <Kbd>?</Kbd> {t('shortcuts')}
          </span>
        </div>
      </div>
    </div>
  )
}

export function ShortcutSheet({ onClose }: { onClose(): void }) {
  const m = modKey()
  const rows: [string, string[]][] = [
    [t('Command palette'), [m, 'K']],
    [t('New session in this folder'), [m, 'N']],
    [t('Open folder'), [m, 'O']],
    [t('Toggle side panel'), [m, '.']],
    [t('Go to file (read-only peek)'), [m, 'P']],
    [t('Search in files'), [m, 'Shift', 'F']],
    [t('Code peek: next / previous location'), ['F8', 'Shift', 'F8']],
    [t('Code peek: back / forward'), [isMac() ? '⌥' : 'Alt', '←', '→']],
    [t('Code peek: find in file (Enter / Shift+Enter)'), [m, 'F']],
    [t('Code peek: go to line'), [m, 'G']],
    [t('Collapse / expand sidebar'), [m, 'B']],
    [t('Toggle theme'), [m, 'Shift', 'L']],
    [t('Focus message box'), ['/']],
    [t('Send message'), ['↵']],
    [t('New line'), ['Shift', '↵']],
    [t('While working: queue a follow-up'), ['↵']],
    [t('While working: steer the running turn'), [m, '↵']],
    [t('Stop the agent'), ['Esc']],
    [t('Approve once'), ['↵']],
    [t('Approve for this session'), [m, '↵']],
    [t('Deny with a reason'), ['Esc']],
    [t('Show shortcuts'), ['?']],
    [t('Ask Open Ode Agent from anywhere'), [m, 'Shift', 'Space']],
    [t('Snapshot the screen into a sketch (from anywhere)'), [m, isMac() ? '⌥' : 'Alt', 'Shift', 'S']],
    [t('App snapshot: capture an external window into the chat (from anywhere)'), [m, 'Shift', 'A']],
    [t('Sketch board: pen · marker · arrow · box · oval · text · eraser'), ['P', 'H', 'A', 'R', 'O', 'T', 'E']],
    [t('Sketch board: attach'), [m, '↵']],
  ]
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), onClose())
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet pop-in" role="dialog" aria-label={t('Keyboard shortcuts')} aria-modal="true">
        <h2>{t('Keyboard shortcuts')}</h2>
        <div className="shortcut-grid">
          {rows.map(([label, keys]) => (
            <div className="shortcut" key={label}>
              <span>{label}</span>
              <span className="keys">
                {keys.map((k, i) => (
                  <Kbd key={i}>{k}</Kbd>
                ))}
              </span>
            </div>
          ))}
        </div>
        <button className="btn" onClick={onClose} autoFocus>
          {t('Close')}
        </button>
      </div>
    </div>
  )
}
