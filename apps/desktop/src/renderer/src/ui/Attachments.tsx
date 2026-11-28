import { useEffect, useState } from 'react'
import { Eye, EyeOff, FileCode2, FileSpreadsheet, FileText, ImagePlus, ScanText, X } from 'lucide-react'
import { t as tr } from '../i18n'
import { attachSummary, chipMeta, fitWithin, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, MAX_SIDE, pastedName, sizeLabel, type Attachment } from '../lib/attachments'
import type { DroppedFileChip } from '../lib/session-drafts'

let seq = 0

const toBase64 = (b: Blob) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, ''))
    r.onerror = () => rej(r.error ?? new Error('could not read the image'))
    r.readAsDataURL(b)
  })

const canvasBlob = (c: HTMLCanvasElement, type: string, q?: number) => new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('could not shrink the image'))), type, q))

/**
 * Read a picked / pasted / dropped image. Stills larger than MAX_SIDE or the byte limit are scaled down on a
 * canvas (PNG stays PNG when it fits, otherwise JPEG); GIFs are sent as they are (keeps animation).
 */
export async function readAttachment(file: File, n: number): Promise<Attachment> {
  const type = file.type.toLowerCase()
  let blob: Blob = file
  let width: number | undefined
  let height: number | undefined
  let resized: Attachment['resized']
  try {
    const bmp = await createImageBitmap(file)
    width = bmp.width
    height = bmp.height
    const fit = fitWithin(bmp.width, bmp.height, MAX_SIDE)
    if (type !== 'image/gif' && (fit.width !== bmp.width || file.size > MAX_ATTACHMENT_BYTES)) {
      const c = document.createElement('canvas')
      c.width = fit.width
      c.height = fit.height
      c.getContext('2d')!.drawImage(bmp, 0, 0, fit.width, fit.height)
      let out = await canvasBlob(c, type === 'image/png' ? 'image/png' : 'image/jpeg', 0.9)
      if (out.size > MAX_ATTACHMENT_BYTES) out = await canvasBlob(c, 'image/jpeg', 0.85)
      resized = { width: bmp.width, height: bmp.height, bytes: file.size }
      blob = out
      width = fit.width
      height = fit.height
    }
    bmp.close()
  } catch {
    throw new Error(tr("{name} couldn't be read as an image", { name: file.name || tr('That image') }))
  }
  const mediaType = blob.type || type
  const name = pastedName(mediaType, n, file.name)
  return {
    id: `att-${++seq}`,
    name: resized && !/\.jpe?g$/i.test(name) && mediaType === 'image/jpeg' ? name.replace(/\.\w+$/, '.jpg') : name,
    mediaType,
    bytes: blob.size,
    width,
    height,
    data: await toBase64(blob),
    url: URL.createObjectURL(blob),
    ...(resized ? { resized } : {}),
  }
}

/** Thumbnails of the images waiting to be sent, each removable and previewable. */
export function AttachmentChips({ list, vision, relay, relayName, onRemove, disabled }: { list: Attachment[]; vision?: boolean; relay?: string; relayName?: (id: string) => string; onRemove(id: string): void; /** BL-101a: open the image on the sketch board */ onAnnotate?(id: string): void; disabled?: boolean }) {
  const [big, setBig] = useState<Attachment>()
  useEffect(() => {
    if (!big) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setBig(undefined))
    document.addEventListener('keydown', k, true)
    return () => document.removeEventListener('keydown', k, true)
  }, [big])
  if (!list.length) return null
  return (
    <div className="att-tray" role="group" aria-label={tr('Attached images')}>
      <div className="att-row">
        {list.map((a) => (
          <span key={a.id} className="att-chip" title={`${a.name}\n${chipMeta(a)}${a.resized ? `\n${tr('Scaled down from {size}', { size: `${a.resized.width}×${a.resized.height}` })}` : ''}`}>
            <button className="att-thumb" onClick={() => setBig(a)} aria-label={tr('Preview {name}', { name: a.name })}>
              <img src={a.url} alt="" />
            </button>
            <span className="att-text">
              <span className="att-name">{a.name}</span>
              <span className="att-meta">
                {chipMeta(a)}
                {a.resized && <span className="att-resized"> · {tr('scaled')}</span>}
              </span>
            </span>
            <button className="att-x" onClick={() => onRemove(a.id)} disabled={disabled} aria-label={tr('Remove {name}', { name: a.name })} title={tr('Remove')}>
              <X size={12} />
            </button>
          </span>
        ))}
      </div>
      <span className={`att-summary ${vision === false ? (relay ? 'relay' : 'text') : vision ? 'seen' : ''}`}>
        {vision === undefined ? null : vision ? <Eye size={12} /> : relay ? <ScanText size={12} /> : <EyeOff size={12} />}
        {attachSummary(list, vision, relay, relayName)}
      </span>
      {big && (
        <div className="timg-lightbox" role="dialog" aria-label={tr('Image preview')} onClick={() => setBig(undefined)}>
          <img src={big.url} alt={big.name} onClick={(e) => e.stopPropagation()} />
          <button className="timg-close" onClick={() => setBig(undefined)} aria-label={tr('Close preview')}>
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  )
}

/** Removable chips for non-image files (PDF, CSV, Markdown, JSON, source code) waiting to be sent. */
export function FileAttachmentChips({ files, onRemove, disabled }: { files: DroppedFileChip[]; onRemove(id: string): void; disabled?: boolean }) {
  if (!files.length) return null
  return (
    <div className="att-tray att-files-tray" role="group" aria-label={tr('Attached files')}>
      <div className="att-row">
        {files.map((f) => {
          const Icon = f.kind === 'data' ? FileSpreadsheet : f.kind === 'code' ? FileCode2 : FileText
          const loc = f.relPath ? `@${f.relPath}` : f.path
          return (
            <span key={f.id} className="att-chip att-file-chip" data-testid="att-file-chip" title={[f.name, sizeLabel(f.bytes), loc].filter(Boolean).join('\n')}>
              <span className="att-file-icon" aria-hidden>
                <Icon size={15} />
              </span>
              <span className="att-text">
                <span className="att-name">{f.name}</span>
                <span className="att-meta">
                  {f.kind.toUpperCase()} · {sizeLabel(f.bytes)}
                </span>
              </span>
              <button className="att-x" onClick={() => onRemove(f.id)} disabled={disabled} aria-label={tr('Remove {name}', { name: f.name })} title={tr('Remove')}>
                <X size={12} />
              </button>
            </span>
          )
        })}
      </div>
    </div>
  )
}

/** Shown over the composer while files are dragged over it. */
export function DropOverlay() {
  return (
    <div className="att-drop" aria-hidden>
      <ImagePlus size={22} />
      <span>{tr('Drop files or images to attach')}</span>
      <span className="att-drop-sub">{tr('Images (up to {n}), PDF, CSV, Markdown, JSON or code', { n: MAX_ATTACHMENTS })}</span>
    </div>
  )
}
