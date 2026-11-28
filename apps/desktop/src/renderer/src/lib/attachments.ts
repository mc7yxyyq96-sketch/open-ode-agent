/**
 * BL-054: images attached in the composer (paste, drop, or the Add menu). Pure helpers; the DOM work
 * (reading files, decoding, shrinking on a canvas) lives in ui/Attachments.tsx.
 * Limits mirror core's `decodeAttachments` (a test keeps them equal).
 */
import { attachFate } from './vision-relay'
import { t as tr, tn } from '../i18n'

export const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const
export const MAX_ATTACHMENTS = 6
export const MAX_ATTACHMENT_BYTES = 4_500_000
/** larger pictures are scaled down before sending (vision APIs downscale anyway; this saves upload and tokens) */
export const MAX_SIDE = 2048

export interface Attachment {
  id: string
  name: string
  mediaType: string
  bytes: number
  width?: number
  height?: number
  /** base64 bytes, as sent to the server */
  data: string
  /** object URL for the chip thumbnail */
  url: string
  /** scaled down from the original size */
  resized?: { width: number; height: number; bytes: number }
}

export type FileLike = { name: string; type: string; size: number }

export type Admission = { file: number; shrink: boolean }

export function isAccepted(type: string): boolean {
  return (ACCEPTED_TYPES as readonly string[]).includes(type.toLowerCase())
}

/**
 * Which of these files can join `count` attachments already in the composer. Non-images and the files past
 * the limit are refused with a message each; big stills are shrunk, big GIFs (animations) are refused.
 */
export function admitFiles(count: number, files: FileLike[]): { take: Admission[]; errors: string[] } {
  const take: Admission[] = []
  const errors: string[] = []
  let room = Math.max(0, MAX_ATTACHMENTS - count)
  let over = 0
  files.forEach((f, i) => {
    const label = f.name || tr('That file')
    if (!isAccepted(f.type)) {
      errors.push(tr("{name} isn't a PNG, JPEG, GIF or WebP image", { name: label }))
      return
    }
    if (f.type.toLowerCase() === 'image/gif' && f.size > MAX_ATTACHMENT_BYTES) {
      errors.push(tr("{name} is larger than {size} (GIFs aren't shrunk)", { name: label, size: mb(MAX_ATTACHMENT_BYTES) }))
      return
    }
    if (room <= 0) {
      over++
      return
    }
    room--
    take.push({ file: i, shrink: f.size > MAX_ATTACHMENT_BYTES })
  })
  if (over) errors.push(tr('At most {max} images per message; {over} left out', { max: MAX_ATTACHMENTS, over }))
  return { take, errors }
}

/** width × height that fits in `max` on the longest side (unchanged when it already fits) */
export function fitWithin(width: number, height: number, max = MAX_SIDE): { width: number; height: number } {
  const side = Math.max(width, height)
  if (side <= max || side <= 0) return { width, height }
  const k = max / side
  return {
    width: Math.max(1, Math.round(width * k)),
    height: Math.max(1, Math.round(height * k)),
  }
}

/** clipboard images arrive as "image.png": give them a readable, numbered name */
export function pastedName(type: string, n: number, original?: string): string {
  if (original && original !== 'image.png' && original !== 'image.jpeg' && original.trim()) return original
  const ext = type.toLowerCase() === 'image/jpeg' ? 'jpg' : (type.split('/')[1] ?? 'png')
  return `${tr('Pasted image {n}', { n })}.${ext}`
}

export function mb(n: number): string {
  return `${Math.round((n / 1e6) * 10) / 10} MB`
}

export function sizeLabel(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

/** "PNG · 1280×800 · 220 KB" for a chip */
export function chipMeta(a: Pick<Attachment, 'mediaType' | 'width' | 'height' | 'bytes'>): string {
  return [a.mediaType.replace('image/', '').toUpperCase(), a.width && a.height ? `${a.width}×${a.height}` : '', sizeLabel(a.bytes)].filter(Boolean).join(' · ')
}

/** the line under the chips: count, total size, and whether the model will see them */
export function attachSummary(list: Pick<Attachment, 'bytes'>[], vision: boolean | undefined, relay?: string, label?: (id: string) => string): string {
  if (!list.length) return ''
  const total = list.reduce((s, a) => s + a.bytes, 0)
  const head = `${tn(list.length, '{n} image', '{n} images')} · ${sizeLabel(total)}`
  const fate = attachFate(vision, relay, label)
  return fate ? `${head} · ${fate}` : head
}

/** what the server gets */
export function toWire(list: Attachment[]): Array<{ name: string; mediaType: string; data: string }> {
  return list.map((a) => ({
    name: a.name,
    mediaType: a.mediaType,
    data: a.data,
  }))
}

/** a drag carries files (not text or a link) */
export function dragHasFiles(types: readonly string[] | undefined): boolean {
  return !!types && [...types].includes('Files')
}

/** send is possible with text, or with images alone */
export function canSend(draft: string, attachments: number, disabled: boolean): boolean {
  return !disabled && (!!draft.trim() || attachments > 0)
}
