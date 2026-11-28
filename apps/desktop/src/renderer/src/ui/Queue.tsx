import type { QueueItem } from '@ode/server'
import { Clock, CornerDownRight, ImageOff, Pencil, Play, Undo2, X, Zap } from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'
import { canRemoveQueuedImage, queueEditResult, queueRowLabel, queueView } from '../lib/queue'
import { ToolImageContext } from './ToolImages'
import { modKey } from './hooks'
import { t } from '../i18n'

/** Messages typed while the agent works: steering for the running turn, and a queue for after it. */
export function QueuePanel(p: {
  items: QueueItem[]
  busy: boolean
  onEdit(id: string, text: string): void
  /** BL-054c: take one attached image off a pending message */
  onRemoveImage?(id: string, path: string): void
  onRemove(id: string): void
  onKind(id: string, kind: 'queue' | 'steer'): void
  onSendNow(id: string): void
}) {
  const v = queueView(p.items, p.busy)
  if (!p.items.length) return null
  const ordered = [...v.steers, ...v.queued]
  return (
    <div className={`queue-panel ${v.paused ? 'paused' : ''}`} role="region" aria-label={t('Pending messages')}>
      <div className="queue-head">
        {v.paused ? <Clock size={13} /> : <span className="pulse" aria-hidden />}
        <span className="queue-title">{v.title}</span>
        <span className="queue-hint">{v.hint}</span>
      </div>
      <ol className="queue-list">
        {ordered.map((it, i) => (
          <Row key={it.id} it={it} first={i === 0} {...p} />
        ))}
      </ol>
    </div>
  )
}

function Row({ it, first, busy, onEdit, onRemoveImage, onRemove, onKind, onSendNow }: { it: QueueItem; first: boolean } & Parameters<typeof QueuePanel>[0]) {
  const [edit, setEdit] = useState<string | null>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (edit !== null) ta.current?.focus()
  }, [edit !== null]) // eslint-disable-line react-hooks/exhaustive-deps
  const steer = it.kind === 'steer'
  const label = queueRowLabel(it)
  const removable = canRemoveQueuedImage(it)
  const save = () => {
    const out = edit === null ? null : queueEditResult(edit, it)
    if (out !== null) onEdit(it.id, out)
    setEdit(null)
  }
  return (
    <li className={`queue-item ${it.kind}`}>
      <span className="queue-kind" title={steer ? t('Steering: joins the running turn before its next step') : t('Queued: runs after the turn')}>
        {steer ? <CornerDownRight size={13} /> : <Clock size={13} />}
        {steer ? t('Steer') : t('Queued')}
      </span>
      {edit !== null ? (
        <textarea
          ref={ta}
          className="queue-edit"
          rows={Math.min(5, Math.max(1, edit.split('\n').length))}
          value={edit}
          aria-label={t('Edit pending message')}
          onChange={(e) => setEdit(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), save())
            else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), setEdit(null))
          }}
        />
      ) : (
        <button className={`queue-text ${label.empty ? 'only-images' : ''}`} onClick={() => setEdit(it.text)} title={label.empty ? t('Click to add text') : t('Click to edit')}>
          {label.text}
        </button>
      )}
      {!!it.images?.length && (
        <span className="queue-imgs" role="list" aria-label={label.images}>
          {it.images.map((img) => (
            <QueueThumb key={img.path} img={img} onRemove={removable && onRemoveImage ? () => onRemoveImage(it.id, img.path) : undefined} />
          ))}
        </span>
      )}
      <span className="queue-actions">
        {edit === null && (
          <button className="icon-btn sm" onClick={() => setEdit(it.text)} aria-label={t('Edit')} title={t('Edit')}>
            <Pencil size={13} />
          </button>
        )}
        {busy && !steer && (
          <button className="queue-btn" onClick={() => onKind(it.id, 'steer')} title={t('Steer the running turn with this ({key}↵ in the composer)', { key: modKey() })}>
            <Zap size={12} /> {t('Steer now')}
          </button>
        )}
        {busy && steer && (
          <button className="queue-btn" onClick={() => onKind(it.id, 'queue')} title={t('Run it after the turn instead')}>
            <Undo2 size={12} /> {t('To queue')}
          </button>
        )}
        {!busy && (
          <button className={`queue-btn ${first ? 'primary' : ''}`} onClick={() => onSendNow(it.id)} title={t('Send this message now')}>
            <Play size={12} /> {t('Send now')}
          </button>
        )}
        <button className="icon-btn sm" onClick={() => onRemove(it.id)} aria-label={t('Remove')} title={t('Remove')}>
          <X size={14} />
        </button>
      </span>
    </li>
  )
}

/** BL-054c: a small thumbnail of an image waiting with a queued or steering message */
function QueueThumb({ img, onRemove }: { img: NonNullable<QueueItem['images']>[number]; onRemove?: () => void }) {
  const src = useContext(ToolImageContext)
  const [url, setUrl] = useState<string>()
  const [gone, setGone] = useState(false)
  useEffect(() => {
    let live = true
    setGone(false)
    src?.load(img.path).then((u) => live && setUrl(u), () => live && setGone(true))
    return () => {
      live = false
    }
  }, [src, img.path])
  const name = img.name ?? img.path.split(/[\\/]/).pop() ?? t('image')
  const dims = img.width && img.height ? ` · ${img.width}×${img.height}` : ''
  return (
    <span className="queue-img" role="listitem" title={`${name}${dims}`}>
      {url ? <img src={url} alt={name} /> : gone ? <ImageOff size={13} aria-label={t('{name} unavailable', { name })} /> : <span className="timg-load" />}
      {onRemove && (
        <button className="queue-img-x" onClick={onRemove} aria-label={t('Remove {name}', { name })} title={t('Remove {name}', { name })}>
          <X size={10} />
        </button>
      )}
    </span>
  )
}
