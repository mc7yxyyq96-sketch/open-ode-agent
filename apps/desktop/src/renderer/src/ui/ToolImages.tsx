import { createContext, useContext, useEffect, useState } from 'react'
import { Eye, EyeOff, ImageOff, ScanText, X } from 'lucide-react'
import type { ToolImageInfo, ToolItem } from '@ode/client'
import { imageChip, type ImageTone } from '../lib/vision-relay'
import { t as tr } from '../i18n'

/** How tool images are fetched (through the authed server route) and whether the session's model sees them. */
export type ToolImageSource = {
  load: (path: string) => Promise<string>
  vision?: boolean
  /** BL-054b: relay model for a text-only session (images are described by it) */
  relay?: string
  /** readable model name for chips */
  label?: (id: string) => string
}
export const ToolImageContext = createContext<ToolImageSource | undefined>(undefined)

const cache = new Map<string, Promise<string>>()
/** wrap a blob loader so each image is fetched once and kept as an object URL */
export function cachedLoader(key: string, get: (path: string) => Promise<Blob>): (path: string) => Promise<string> {
  return (path) => {
    const k = `${key}\0${path}`
    let p = cache.get(k)
    if (!p) {
      p = get(path).then((b) => URL.createObjectURL(b))
      p.catch(() => cache.delete(k))
      cache.set(k, p)
    }
    return p
  }
}

const name = (p: string) => p.split(/[\\/]/).pop() ?? p
const kb = (n?: number) => (n === undefined ? '' : n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
const dims = (i: ToolImageInfo) => (i.width && i.height ? `${i.width}×${i.height}` : '')

function Thumb({ img, onOpen }: { img: ToolImageInfo; onOpen: (url: string) => void }) {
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
  const meta = [img.mediaType.replace('image/', '').toUpperCase(), dims(img), kb(img.bytes)].filter(Boolean).join(' · ')
  if (gone || !src)
    return (
      <div className="timg gone" title={img.path}>
        <ImageOff size={16} />
        <span>{src ? tr('Image no longer on disk') : tr('Image')}</span>
        <span className="timg-meta">{meta}</span>
      </div>
    )
  return (
    <button className="timg" onClick={() => url && onOpen(url)} title={`${img.path}\n${tr('Click to enlarge')}`} aria-label={tr('Open {name}', { name: img.name ?? name(img.path) })}>
      {url ? <img src={url} alt={img.name ?? name(img.path)} style={img.width && img.height ? { aspectRatio: `${img.width} / ${img.height}` } : undefined} /> : <span className="timg-load" />}
      <span className="timg-meta">{meta}</span>
    </button>
  )
}

/** Thumbnails with a lightbox, plus whether the model actually saw them. */
function ImageStrip({ images, className, chip }: { images: ToolImageInfo[]; className: string; chip?: { tone: ImageTone; text: string } }) {
  const [big, setBig] = useState<string>()
  useEffect(() => {
    if (!big) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setBig(undefined)
    document.addEventListener('keydown', k)
    return () => document.removeEventListener('keydown', k)
  }, [big])
  return (
    <div className={className}>
      <div className="timg-row">
        {images.map((i) => (
          <Thumb key={i.path} img={i} onOpen={setBig} />
        ))}
      </div>
      {chip && (
        <span className={`timg-chip ${chip.tone}`}>
          {chip.tone === 'seen' ? <Eye size={12} /> : chip.tone === 'relay' ? <ScanText size={12} /> : <EyeOff size={12} />}
          {chip.text}
        </span>
      )}
      {big && (
        <div className="timg-lightbox" role="dialog" aria-label={tr('Image preview')} onClick={() => setBig(undefined)}>
          <img src={big} alt="" onClick={(e) => e.stopPropagation()} />
          <button className="timg-close" onClick={() => setBig(undefined)} aria-label={tr('Close preview')}>
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  )
}

/** Thumbnails for the images a tool returned. */
export function ToolImages({ t }: { t: ToolItem }) {
  const src = useContext(ToolImageContext)
  const images = t.images ?? []
  const chip = t.name === 'generate_image' ? undefined : imageChip({ toModel: t.imagesToModel ?? src?.vision, describedBy: images.find((i) => i.describedBy)?.describedBy, relay: src?.relay, tool: true, label: src?.label })
  return <ImageStrip className={t.name === 'generate_image' ? 'timgs gen' : 'timgs'} images={images} chip={chip} />
}

/** BL-054: the images a user message carried. */
export function UserImages({ images }: { images: ToolImageInfo[] }) {
  const src = useContext(ToolImageContext)
  const many = images.length > 1
  const chip = imageChip({ toModel: src?.vision, describedBy: images.find((i) => i.describedBy)?.describedBy, relay: src?.relay, many, label: src?.label })
  return <ImageStrip className="timgs uimgs" images={images} chip={chip} />
}

/** INV-1b: before / after screenshots of an acceptance card (no "model saw it" chip). */
export function FrameStrip({ images }: { images: ToolImageInfo[] }) {
  return <ImageStrip className="timgs proof-shots" images={images} />
}
