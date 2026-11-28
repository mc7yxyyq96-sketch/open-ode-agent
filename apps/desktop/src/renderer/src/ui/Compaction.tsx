import type { ChatItem, ChatState } from '@ode/client'
import { ChevronRight, CircleAlert, Layers } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { Md } from './Code'
import { Collapse } from './Collapse'
import { useOutside } from './hooks'
import { fmtUSD, ringBreakdown } from '../lib/usage'
import { t, tn } from '../i18n'

export const fmtTokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

type Item = Extract<ChatItem, { kind: 'compaction' }>

/** Transcript divider: everything above it was summarized for the model (the history stays visible). */
export function CompactionDivider({ item }: { item: Item }) {
  const [open, setOpen] = useState(false)
  const label =
    item.status === 'running'
      ? `${item.cause === 'slow' ? t('The model is not answering this long chat · compacting it') : item.reason === 'auto' ? t('Context is getting full · compacting') : t('Compacting conversation')}…`
      : item.status === 'failed'
        ? item.error ? t('Compaction failed: {error}', { error: item.error }) : t('Compaction failed')
        : item.reason === 'auto' ? t('Auto-compacted context') : t('Compacted context')
  const stats =
    item.status === 'done' && item.beforeTokens != null && item.afterTokens != null
      ? `${t('{before} → {after} tokens', { before: fmtTokens(item.beforeTokens), after: fmtTokens(item.afterTokens) })}${item.messagesCompacted ? ` · ${tn(item.messagesCompacted, '{n} message summarized', '{n} messages summarized')}` : ''}`
      : undefined
  return (
    <div className={`compaction ${item.status}`} role="status">
      <div className="compaction-line">
        <span className="rule" />
        {item.status === 'done' && item.summary ? (
          <button className="compaction-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)} title={t('Show the summary the agent now works from')}>
            <Layers size={13} />
            <span>{label}</span>
            {stats && <span className="faint">{stats}</span>}
            <ChevronRight size={13} className={`chev ${open ? 'open' : ''}`} />
          </button>
        ) : (
          <span className="compaction-label">
            {item.status === 'failed' ? <CircleAlert size={13} /> : <Layers size={13} />}
            <span className={item.status === 'running' ? 'shimmer' : ''}>{label}</span>
          </span>
        )}
        <span className="rule" />
      </div>
      <Collapse open={open && !!item.summary}>
        <div className="compaction-summary">
          <div className="eyebrow">{t('What the agent remembers')}</div>
          <Md text={item.summary ?? ''} />
        </div>
      </Collapse>
    </div>
  )
}

/** Small ring showing how full the model's context window is; click to compact, hover for the breakdown. */
export function ContextRing({
  context,
  busy,
  onCompact,
  usage,
  onUsage,
  bare,
}: {
  context: NonNullable<ChatState['context']>
  busy: boolean
  onCompact?: () => void
  usage?: ChatState['usage']
  onUsage?: () => void
  /** BL-composer-slim: icon-only ring; % stays in the hover card */
  bare?: boolean
}) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useOutside(wrapRef, open, close)
  const b = ringBreakdown(context, usage ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUSD: 0 })
  const fill = b.fill
  const r = 7
  const c = 2 * Math.PI * r
  const tone = b.over ? 'over' : b.near ? 'near' : ''
  const label = t('Context {used} of {window} tokens ({pct}%)', { used: fmtTokens(context.tokens), window: fmtTokens(context.window), pct: b.pct })
  return (
    <span
      ref={wrapRef}
      className={`ctx-wrap${open ? ' open' : ''}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault()
          e.stopPropagation()
          setOpen(false)
        }
      }}
    >
      <button
        type="button"
        className={`ctx-ring ${tone} ${bare ? 'bare' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={label}
        aria-describedby="ctx-card"
        title={label}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
          <circle cx="9" cy="9" r={r} className="track" />
          <circle cx="9" cy="9" r={r} className="fill" strokeDasharray={`${c * fill} ${c}`} transform="rotate(-90 9 9)" />
        </svg>
        {!bare && <span>{b.pct}%</span>}
      </button>
      <span className="ctx-card" id="ctx-card" role="tooltip">
        <span className="ctx-card-head">
          <span className="faint xsmall">{t('Context window')}</span>
          <span className="ctx-card-big">
            {fmtTokens(context.tokens)} <span className="faint">/ {fmtTokens(context.window)}</span>
            <span className={`ctx-card-pct ${tone}`}>{b.pct}%</span>
          </span>
        </span>
        <span className="ctx-bar" aria-hidden>
          <span className={`ctx-bar-fill ${tone}`} style={{ width: `${fill * 100}%` }} />
          <span className="ctx-bar-mark" style={{ left: `${b.threshold * 100}%` }} />
        </span>
        <span className={`ctx-card-note xsmall ${b.over ? 'over' : 'faint'}`}>
          {b.over
            ? t('Over context limit by {n} · compact before sending', { n: fmtTokens(b.overTokens) })
            : `${t('Auto-compacts at {pct}%', { pct: Math.round(b.threshold * 100) })} · ${b.left > 0 ? t('{n} to go', { n: fmtTokens(b.left) }) : t('at the threshold')}`}
        </span>
        {usage && (usage.inputTokens > 0 || usage.outputTokens > 0 || usage.costUSD > 0) && (
          <span className="ctx-rows">
            <span className="ctx-row-title faint xsmall">{t('This session')}</span>
            <span className="ctx-row">
              <span>{t('Input')}</span>
              <span className="num">{fmtTokens(usage.inputTokens)}</span>
            </span>
            <span className="ctx-row sub">
              <span>{t('cached')}</span>
              <span className="num">
                {fmtTokens(usage.cacheReadTokens)} · {b.cacheHit == null ? '—' : `${Math.round(b.cacheHit * 100)}%`}
              </span>
            </span>
            <span className="ctx-row">
              <span>{t('Output')}</span>
              <span className="num">{fmtTokens(usage.outputTokens)}</span>
            </span>
            {usage.costUSD > 0 && (
              <span className="ctx-row">
                <span>{t('Cost')}</span>
                <span className="num">{fmtUSD(usage.costUSD)}</span>
              </span>
            )}
          </span>
        )}
        <span className="ctx-actions">
          {onCompact && (
            <button type="button" className="btn sm" onClick={() => (setOpen(false), onCompact())} disabled={busy}>
              {t('Compact now')}
            </button>
          )}
          {onUsage && (
            <button type="button" className="btn sm ghost" onClick={() => (setOpen(false), onUsage())}>
              {t('Usage dashboard')}
            </button>
          )}
        </span>
      </span>
    </span>
  )
}
